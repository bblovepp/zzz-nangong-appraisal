"""Read whole-group, per-item price clues for the manual rich-room calculator."""
import re
import unicodedata
from collections import defaultdict
from decimal import Decimal
from statistics import median

import cv2
import numpy as np
from PIL import Image, ImageOps

from clues import recognize_frames


_QUALITY = {**dict(zip("ZSABC", "01234")), **dict(zip("红金紫蓝绿", "01234"))}
_CATEGORY = {
    "文书音像": "0", "音像文件": "0", "收藏纪念": "1", "战术装备": "2",
    "工业材料与空洞物资": "3", "工业物资": "3", "珠宝饰品": "4",
    "服饰日用": "5", "日用服饰": "5",
}
_AREA = {"1": "1x1", "2": "a2", "4": "2x2", "6": "a6", "9": "3x3", "12": "a12"}
_DIMENSIONS = {"1x1","2x1","1x2","2x2","3x2","2x3","3x3","4x3","3x4"}
_GROUP = re.compile(
    r"(?:所有)?(?:(?P<q>[ZSABC])级|(?P<color>[红金紫蓝绿])色)?"
    r"(?:(?P<category>" + "|".join(_CATEGORY) + r")类?)?"
    r"(?:藏品|物品)(?:的|,其)?"
)
_AREA_GROUP = re.compile(r"(?:所有)?占格(?:恰好)?为(?P<n>\d{1,2})格的(?:藏品|物品)(?:,?其|的)?")
_DIM_GROUP = re.compile(r"(?:所有)?(?:轮廓|尺寸)为(\d)[×xX*](\d)的(?:藏品|物品)(?:,?其|的)?")
_RECORD_LABEL = re.compile(r"(?:公共|个人|私密|竞拍|抢拍)线索:")
_OPTIONAL_LABEL = rf"(?:[○●0]?{_RECORD_LABEL.pattern})?"
_CLUE = re.compile(
    _OPTIONAL_LABEL + r"(?P<subject>.+?)"
    r"(?:平均单件价值|单件均价)"
    r"(?:的?(?P<tail>小数部分|小数最后一位|小数末位))?"
    r"(?:为|是|:)(?P<value>[\d,.]+?)(?P<unit>万?)(?:原币)?[。.]?$"
)
_NUMBER = re.compile(r"(?:[0-9]{1,3}(?:,[0-9]{3})+|[0-9]+)(?:\.[0-9]+)?")
_TOTAL = re.compile(
    _OPTIONAL_LABEL + r"(?P<subject>.+?)总价值(?:为|是|:)"
    r"(?P<value>[\d,.]+?)(?P<unit>万?)(?:原币)?[。！!]$"
)
_TILE_METRIC = re.compile(r"[总恙]占[格相]数")
_TILE_QUALITY = re.compile(
    # At 720p the grade letter may survive even when the adjacent 级
    # is lost. Still require the letter (or colour) and an exact tile unit.
    _OPTIONAL_LABEL + r"[所斯][有朽](?:(?P<grade>[ZSABC])级?|(?P<color>[红金紫蓝绿])色)"
    r"[藏臧癥藩譴]?品的[总恙]占[格相]数(?:为|是|:)(?P<value>.*)"
)
_TILE_VALUE = re.compile(r"(0|[1-9]\d{0,2})[格相][。！!]")
_QUANTITY = re.compile(
    _OPTIONAL_LABEL + r"(?P<subject>.+?)(?P<metric>[总恙](?:数[量童]|件数|占[格相]数))"
    r"(?:为|是|:)(?P<n>0|[1-9]\d{0,2})(?P<unit>件|格|相)[。!]"
)
_VARIANTS = str.maketrans("紀類寶飾業資總數為級佔價值單藍紅綠萬選擇戰術裝備書", "纪类宝饰业资总数为级占价值单蓝红绿万选择战术装备书")
_VARIANTS.update(str.maketrans({"﹐": ",", "、": ","}))


def _clean(text):
    text = "".join(unicodedata.normalize("NFKC", text).translate(_VARIANTS).split())
    text = re.sub(r"[zsabc](?=级)", lambda m: m[0].upper(), text)
    # Windows OCR can drop the initial 公 next to the journal icon.
    # Only repair the anchored label; scope, metric and amount must still agree.
    text = re.sub(r"^[○●0]?共线索(?=[:·.])", "公共线索", text)
    text = text.replace("单亻牛价值", "单件价值")
    text = text.replace("平均单恽价值", "平均单件价值")
    text = re.sub(r"((?:公共|个人|私密|竞拍|抢拍|枪拍)线索)[·.]", r"\1:", text)
    text = text.replace("枪拍线索:", "抢拍线索:")
    text = re.sub(r"斯有(?=[ZSABC]级)", "所有", text)
    if text.startswith(("○", "●", "0")) and _RECORD_LABEL.match(text, 1):
        text = text[1:]
    return re.sub(r"(?<=\d)[·•](?=\d)", ".", text)


def _normalize_subject(subject):
    # Correct known OCR substitutions inside a category name only.
    subject = re.sub(r"工[业韭]?物资(类?)[藏臧癥藩譴]?品(?=的$)", r"工业物资\1藏品", subject)
    subject = re.sub(r"收[臧癥]?纪念(?=类?[藏臧癥藩譴]?品)", "收藏纪念", subject)
    subject = re.sub(r"战术(?:装[0岱]?|裴备)(?=类[藏臧癥藩譴]?品)", "战术装备", subject)
    subject = subject.replace("音像件类", "音像文件类")
    subject = re.sub(r"服饰日[帛帑](?=类)", "服饰日用", subject)
    subject = re.sub(r"[珠洙侏床]?宝饰品类", "珠宝饰品类", subject)
    subject = re.sub(r"占[格相](恰好)?为(\d{1,2})[格相]的[藏臧癥藩譴]?品(?:,具)?",
                     lambda match: f"占格{match[1] or ''}为{match[2]}格的藏品" +
                     (",其" if match[0].endswith(",具") else ""), subject)
    return re.sub(r"([类级色])[臧癥藩譴]?品(?=的$)", r"\1藏品", subject)


def _scope(subject):
    quality = category = shape = ""
    if group := _GROUP.fullmatch(subject):
        # A visible scope is necessary: a wrap or crop of "随机选择3件藏品"
        # must not turn the remaining "藏品的平均单件价值" into a whole-board clue.
        if not (subject.startswith("所有") or group["q"] or group["color"] or group["category"]):
            return None
        quality = _QUALITY.get(group["q"] or group["color"], "")
        category = _CATEGORY.get(group["category"], "")
    elif group := _AREA_GROUP.fullmatch(subject):
        shape = _AREA.get(group["n"])
        if not shape:
            return None
    elif group := _DIM_GROUP.fullmatch(subject):
        shape = "x".join(group.groups())
        if shape not in _DIMENSIONS:
            return None
    else:
        return None
    return quality, category, shape


def _candidate(sentence):
    match = _CLUE.fullmatch(sentence)
    if not match:
        return None
    subject, tail, value, unit = match.group("subject", "tail", "value", "unit")
    normalized = _normalize_subject(subject)
    scope = _scope(normalized)
    if scope is None:
        return None
    quality, category, shape = scope
    sentence = sentence[:match.start("subject")] + normalized + sentence[match.end("subject"):]
    mode = "full"
    if tail:
        if unit:
            return None
        if tail == "小数部分" and re.fullmatch(r"\.?[0-9]{1,2}", value):
            mode, value = "fraction", "." + value.lstrip(".")
            precision = len(value) - 1
        elif tail in ("小数最后一位", "小数末位") and re.fullmatch("[0-9]", value):
            mode, precision = "lastDigit", 2
        else:
            return None
    else:
        if not _NUMBER.fullmatch(value):
            return None
        value = value.replace(",", "")
        precision = max(0, len(value.partition(".")[2]) - (4 if unit else 0))
        if precision > 2 or not 0 < float(value) * (10000 if unit else 1) <= 4_000_000:
            return None
    return dict(text=sentence, value=value, unit="wan" if unit else "coin", mode=mode,
                precision=precision, quality=quality, category=category, shape=shape)


def _total(sentence):
    match = _TOTAL.fullmatch(sentence)
    if not match or not _NUMBER.fullmatch(match["value"]):
        return None
    subject = _normalize_subject(match["subject"])
    if _scope(subject) is None:
        return None
    value = Decimal(match["value"].replace(",", "")) * (10_000 if match["unit"] else 1)
    if len(match["value"]) > 24 or not 0 <= value <= 480_000_000 or value != value.to_integral_value():
        return None
    return subject.removesuffix("的").removesuffix(",其"), int(value)


def _tile_scope(match):
    return match["grade"] or "ZSABC"[int(_QUALITY[match["color"]])]


def _tiles(sentence):
    # A lost colored Z/S etc. must never turn this line into a whole-board total.
    match = _TILE_QUALITY.fullmatch(sentence)
    if match and (amount := _TILE_VALUE.fullmatch(match["value"])) and int(amount[1]) <= 120:
        return _tile_scope(match), int(amount[1])


def _fact(sentence):
    """A distinct vote for each metric, using the same scope keys as a mean."""
    if total := _total(sentence):
        subject, value = total
        scope = _scope(subject)
        if scope:
            return ("total", *scope, value)
    if tiles := _tiles(sentence):
        return ("tiles", _QUALITY[tiles[0]], "", "", tiles[1])
    match = _QUANTITY.fullmatch(sentence)
    if not match or int(match["n"]) > 120:
        return None
    tiles = "占" in match["metric"]
    if tiles != (match["unit"] != "件"):
        return None
    subject = _normalize_subject(match["subject"])
    scope = _scope(subject)
    # A dropped glyph can make "所有Z级藏品" read "所有藏品". Never turn
    # a quality's quantity into a whole-board count or full-board area.
    if scope and any(scope):
        return ("tiles" if tiles else "count", *scope, int(match["n"]))


# Only complete category outlines can exclude a class from a new estimate.
# These substitutions apply to the fixed reveal sentences, never to prices.
_REVEAL_NAMES = {
    **_CATEGORY, "音像件": "0", "音像恽": "0", "收纪念": "1", "收癥纪念": "1",
    "收臧纪念": "1", "战术装": "2", "战术裴": "2", "工韭物资": "3", "工物资": "3",
    "洙宝饰品": "4", "侏宝饰品": "4", "宝饰品": "4",
    "日服饰": "5", "日帛服饰": "5", "服饰日帛": "5",
}
_REVEAL_TYPE = "|".join(map(re.escape, sorted(_REVEAL_NAMES, key=len, reverse=True)))
_OUTLINE_INFO = (
    r"(?:(?:品质|品类)[与和,])?[轮鸵驼]廓(?:[与和,](?:品类|品质)){0,2}(?:信息)?"
)
_REVEAL = re.compile(
    r"(?:[^\d:。]{0,2}(?:公共|个人|私密|[竞竟]拍|抢拍|共|竞|拍)线索[:·.,])?"
    r"(?:[^\d:。]{0,3}已[揭褐隔]?[示烁]?"
    rf"(?P<all>{_REVEAL_TYPE})品类[下不]全部"
    rf"[藏臧癥藩譴菰繾总撼潼]?品的(?:完整信[息恩]|{_OUTLINE_INFO}|"
    r"(?P<labels>(?:品质[与和,]品类|品类(?:[与和,]品质)?)(?:信[息恩])?))"
    # The industrial card omits 类. A leading 显示 and a recognised
    # category are still required; a random sample is never a full reveal.
    rf"|显[示烁](?:所有|全部)?(?P<outline>{_REVEAL_TYPE})(?:品?类)?(?:全部|所有)?"
    rf"[藏臧癥藩譴繾纖疝]?品的{_OUTLINE_INFO})[。.]?$"
)


def _reveal(sentence):
    if "随机" in sentence or "抽取" in sentence:
        return None
    match = _REVEAL.fullmatch(sentence)
    if match:
        category = _REVEAL_NAMES.get(match["all"] or match["outline"])
        if category is not None:
            # Labels alone can rule out a type for another anonymous lot.
            # Dashed items of this type may still need a price.
            return ("identified" if match["labels"] else "revealed"), category


# These journal events constrain existing lots. A sampled price must never
# become a group total or an additional item in the monetary ledger.
def _board_event(sentence):
    label = r"(?:公共|个人|私密|[竞竟]拍|抢拍)线索:"
    subject = r"[藏臧癥藩譴繾]?品"
    random_one = r"[随髓]机"
    price = re.fullmatch(label + random_one + r"1[件恽]占[格相]最多" + subject +
                         r"的价值为([1-9]\d{0,2}(?:,\d{3})+|[1-9]\d{2,6})[。.]?", sentence)
    if price:
        return ("largestPrice", int(price[1].replace(",", "")))
    grade = re.fullmatch(label + r"显[示烁燎]?(?:所有|全部)([ZSABC])级" +
                         subject + r"的" + _OUTLINE_INFO + r"[。.]?", sentence)
    if grade:
        return ("gradeOutlines", _QUALITY[grade[1]])
    if re.fullmatch(label + random_one + r"显[示烁燎]1[件恽]最高品质(?:的?" +
                    subject + r")?的(?:[轮鸵驼]廓|完整信息)[。.]?", sentence):
        return ("highestOutline", 1)


def _completed_reveal(sentence):
    # A round-one journal can contain a single entry. Only past-tense
    # confirmations are safe without the surrounding record layout.
    if "已揭示" in sentence:
        return _reveal(sentence)


def _won_label(frame, offset=0):
    """Crop the awarded card only if its green check is already visible."""
    w, h = frame.size
    if w < 800 or h < 450 or abs(w/h - 16/9) > .035:
        return None

    def crop(box):
        x1, y1, x2, y2 = box
        return frame.crop(tuple(round(n*h/1080) for n in (x1, y1+offset, x2, y2+offset))).convert("RGB")

    stamp = np.asarray(crop((1670, 300, 1815, 424)).resize((15, 12)), dtype=float)
    red, green, blue = stamp.transpose(2, 0, 1)
    ink = (green > 96) & (green > 1.45*red) & (green > 1.32*blue)
    # Rim, check stroke and dark centre. A green bid button is insufficient.
    if not (ink[2:4, 4:13].sum() >= 5 and ink[4:9, 2:5].sum() >= 4 and
            ink[5:9, 7:12].sum() >= 5 and ink[4:6, 5:9].sum() <= 2):
        return None
    return crop((1349, 248, 1800, 317) if h < 850 else (1349, 246, 1800, 319))


def won_reveals(frame):
    """An unpurchased offer must not become round evidence."""
    views = []
    # One row for a bid, up to three for the clue shop. Match each title
    # only to the check mark on its own row.
    for offset in (0, 218, 436):
        label = _won_label(frame, offset)
        if label is None:
            continue
        inverse = ImageOps.invert(label.getchannel("R"))
        for im, width in ((label, 1330), (inverse, 1400), (inverse, 900),
                          (label, 1200) if frame.height < 850 else (inverse, 1170)):
            views.append(im.resize((width, round(width*im.height/im.width)), Image.Resampling.LANCZOS))
    if not views:
        return []
    texts, error = recognize_frames(views)
    if error:
        return []
    confirmed = set()
    for start in range(0, len(texts), 4):
        matches = [m[1] for text in texts[start:start+4]
                   if (m := _reveal(_clean(text))) and m[0] == "revealed"]
        if len(matches) >= 2 and len(set(matches)) == 1:
            confirmed.add(matches[0])
    return sorted(confirmed)


def _round_facts(texts, ordered):
    _, confirmed = _confirmed_rows(texts, _fact)
    result = []
    seen = set()
    for row, fact in confirmed:
        kind, quality, category, shape, value = fact
        if fact[:-1] in seen:
            continue
        seen.add(fact[:-1])
        if not ordered and any(other[:-1] == fact[:-1] and other != fact for _, other in confirmed):
            continue
        if ordered and kind == "total" and _newer_unread(texts, row, re.compile("总价值")):
            # Only suppress the older reading when the higher total was not
            # confirmed. Two separate categories may both carry valid totals.
            if any(l["y"] < row["y"] and "总价值" in _clean(l["text"])
                   and not any(f[0] == "total" and _same_band(l, pos) for pos, f in confirmed)
                   for lines in texts for l in lines):
                continue
        if ordered and kind == "tiles" and quality and not category and not shape:
            if _newer_grade_tiles(texts, row, "ZSABC"[int(quality)]):
                continue
        result.append(dict(kind=kind, quality=quality, category=category, shape=shape, value=value))
    return result


def _adjacent(first, second):
    if "bottom" not in first:
        return True
    height = max(1, first["bottom"] - first["y"])
    return (-.4 * height <= second["y"] - first["bottom"] <= 1.15 * height
            and abs(first["x"] - second["x"]) <= 3 * height)


def _begins_inside_sample(lines, start):
    # A sample can wrap just before a valid-looking group ("随机选择3件 / A级藏品…").
    for i in range(start, max(0, start - 4), -1):
        if not _adjacent(lines[i-1], lines[i]):
            break
        current = _clean(lines[i]["text"])
        if _RECORD_LABEL.match(current):
            break
        prefix = _clean(lines[i-1]["text"])
        if any(c in prefix for c in "。?？!！;；"):
            break
        if "随机" in prefix or "抽取" in prefix:
            return True
    return False


def _located_clues(lines, parse):
    """Join wrapped text only while adjacent lines still belong to one clue card."""
    for start, first in enumerate(lines):
        if _begins_inside_sample(lines, start):
            continue
        sentence = _clean(first["text"])
        found = None
        for i in range(start, min(start + 5, len(lines))):
            if i > start:
                last, current = lines[i-1], lines[i]
                if not _adjacent(last, current):
                    break
                more = _clean(current["text"])
                if not more or len(sentence + more) > 100 or (found and not re.match(r"^[,.\d万]", more)):
                    break
                found = None  # A visible continuation is part of the amount.
                sentence += more
            if clue := parse(sentence):
                found = clue
            if any(c in sentence for c in "。?？!！;；"):
                break
        if found:
            yield first, found


def _from_lines(lines, parse=_candidate):
    return [clue for _, clue in _located_clues(lines, parse)]


def parse_mean_text(text):
    """Parse clue text with or without OCR line breaks (also useful for verification)."""
    return _from_lines([{"text": s} for s in text.splitlines() if s.strip()])


def _readings(image):
    rgb = image.convert("RGB")
    rgb.thumbnail((3300, 3300), Image.Resampling.LANCZOS)
    # A full screenshot includes small clue cards on the right. Read that
    # panel again at higher resolution, without buttons from the opposite pane.
    w, h = image.size
    full_box = (0, 0, w, h)
    regions = [(rgb, full_box)]
    if 1.4 <= rgb.width / rgb.height <= 3.5 and rgb.width >= 800 and rgb.height >= 400:
        box = (int(.52*rgb.width), int(.08*rgb.height), rgb.width, int(.92*rgb.height))
        regions.append((rgb.crop(box), (box[0]*w/rgb.width, box[1]*h/rgb.height,
                                         w, box[3]*h/rgb.height)))
    frames = []
    for region, box in regions:
        frames.append((region, box))
        scale = min(2.3, 3700 / max(region.size))
        gray = ImageOps.autocontrast(region.convert("L"), cutoff=.2)
        enlarged = gray.resize((max(1, round(gray.width*scale)), max(1, round(gray.height*scale))),
                               Image.Resampling.LANCZOS)
        frames.append((enlarged, box))
    if len(regions) == 1:
        scale = min(1.35, 3300 / max(rgb.size))
        inverse = ImageOps.invert(gray.resize((max(1, round(rgb.width*scale)), max(1, round(rgb.height*scale))),
                                              Image.Resampling.LANCZOS))
        frames.append((inverse, full_box))
        if w >= 3.5*h and h <= 160:
            # A snipped record can be just two short lines of yellow and white text.
            red = image.convert("RGB").getchannel("R")
            for factor in (1.6, 2.3):
                scale = min(factor, 3700 / w)
                size = (max(1, int(w*scale)), max(1, int(h*scale)))
                frames.append((ImageOps.invert(red.resize(size, Image.Resampling.LANCZOS)), full_box))
    # The PC purchase screen alternates saturated yellow and white within
    # a sentence. Windows OCR can otherwise interpret them as separate columns
    # and read the wrapped digits before the price label.
    panel = image
    panel_box = full_box
    if len(regions) > 1:
        panel_box = (round(.535*w), round(.10*h), round(.985*w), round(.88*h))
        panel = image.crop(panel_box)
    gray_panel = panel.convert("L")
    gray_panel.thumbnail((2600, 2600), Image.Resampling.LANCZOS)
    gray_pixels = np.asarray(gray_panel)
    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2, 2))
    for threshold, scale in ((140, 1), (130, 1.5)):
        ink = cv2.inRange(gray_pixels, threshold, 255)
        # Thin bold strokes on high-resolution cards; preserve small digits.
        if image.height >= 1500 or (len(regions) == 1 and gray_panel.width >= 800):
            ink = cv2.erode(ink, kernel)
        view = Image.fromarray(255 - ink)
        scale = min(scale, 3700 / max(view.size))
        if scale != 1:
            view = view.resize((max(1, round(view.width*scale)), max(1, round(view.height*scale))),
                               Image.Resampling.LANCZOS)
        frames.append((view, panel_box))
    return frames


# Find even a damaged header for re-reading and recency checks. Only _CLUE
# accepts a price, and it still requires the complete per-item metric.
_MEAN_METRIC = re.compile(r"平均单件?价值|单件均价")
_CATALOG_AVERAGE = re.compile(r"[所斯]有[藏臧癥藩繾]?品平均价值:(.*)")


def _project_lines(lines, view, box):
    """Map the OCR line boxes from each crop back onto the original screenshot."""
    left, top, right, bottom = box
    return [dict(line, x=left+line["x"]*(right-left)/view.width,
                 y=top+line["y"]*(bottom-top)/view.height,
                 bottom=top+line["bottom"]*(bottom-top)/view.height)
            if "bottom" in line else line for line in lines]


def _mid(line):
    return (line["y"] + line["bottom"]) / 2


def _same_band(a, b):
    height = max(1, min(a["bottom"]-a["y"], b["bottom"]-b["y"]))
    return abs(_mid(a)-_mid(b)) <= .65 * height


def _catalog_average(texts):
    # The item guide averages all *possible* items in its filtered catalogue.
    # Its coin icon can be recognized as a leading zero on the amount.
    matches = 0
    amounts = defaultdict(set)
    for index, lines in enumerate(texts):
        for label in lines:
            match = _CATALOG_AVERAGE.fullmatch(_clean(label["text"]))
            if not match:
                continue
            matches += 1
            numbers = [match[1]] if match[1] else [
                _clean(line["text"]) for line in lines if "bottom" in line and "bottom" in label
                and _same_band(label, line) and line["x"] > label["x"]]
            if len(numbers) == 1 and _NUMBER.fullmatch(numbers[0]):
                value = Decimal(numbers[0].replace(",", ""))
                if 0 < value <= 4_000_000:
                    amounts[value].add(index)
            break
    if matches < 2:
        return None
    if len(amounts) == 1:
        value, passes = next(iter(amounts.items()))
        if len(passes) >= 2:
            return f" {value:,f} 原币"
    return ""


def _record_lines(lines, left):
    # Windows OCR often returns the entire label/number column before any clue text.
    # Reassemble the document in reading order, including hanging numeric lines.
    bands = []
    for line in sorted((l for l in lines if "bottom" in l and
                        l["x"] >= left - 1.5*(l["bottom"]-l["y"])), key=_mid):
        if not bands or not _same_band(bands[-1][0], line):
            bands.append([])
        bands[-1].append(line)
    result = []
    for band in bands:
        parts = [_clean(l["text"]) for l in sorted(band, key=lambda l: l["x"])]
        text = "".join(parts)
        if label := _RECORD_LABEL.search(text):
            text = text[label.start():]
        result.append(dict(text=text, x=left, y=min(l["y"] for l in band),
                           bottom=max(l["bottom"] for l in band)))
    return result


def _record_layout(texts):
    """A repeated label locates the text column; multiple labeled rows establish record order."""
    label_columns = []
    ordered_columns = []
    for lines in texts:
        page_text = "".join(_clean(l["text"]) for l in lines)
        if "本局投入" in page_text and ("已购" in page_text or "线索购" in page_text):
            return None, False
        markers = [l for l in lines if "bottom" in l and _RECORD_LABEL.search(_clean(l["text"]))]
        if markers:
            left = median(l["x"] for l in markers)
            label_columns.append(left)
            if any(not _same_band(a, b) for i, a in enumerate(markers) for b in markers[i+1:]):
                ordered_columns.append(left)
    if len(ordered_columns) >= 2:
        return median(ordered_columns), True
    return (median(label_columns) if len(label_columns) >= 2 else None), False


def _clue_key(clue):
    if isinstance(clue, tuple):
        return clue
    return tuple(clue[k] for k in ("quality", "category", "shape", "mode", "value", "precision", "unit"))


def _confirmed_rows(texts, parse):
    rows = []
    for pass_index, lines in enumerate(texts):
        for line, clue in _located_clues(lines, parse):
            key = _clue_key(clue)
            scope = key[:-1] if isinstance(clue, tuple) else key[:4]
            row = None
            for entry in rows:
                anchor = entry["line"]
                if "bottom" in line and "bottom" in anchor:
                    height = max(1, line["bottom"]-line["y"], anchor["bottom"]-anchor["y"])
                    if _same_band(anchor, line) and abs(anchor["x"]-line["x"]) < 7*height:
                        row = entry
                        break
                elif "bottom" not in line and "bottom" not in anchor and scope == entry["scope"]:
                    row = entry
                    break
            if row is None:
                row = dict(line=line, scope=scope, votes=defaultdict(set), clues={})
                rows.append(row)
            row["votes"][key].add(pass_index)
            row["clues"][key] = clue
    rows.sort(key=lambda row: row["line"].get("y", 0))
    confirmed = []
    seen = set()
    for row in rows:
        if len(row["votes"]) == 1:
            key, votes = next(iter(row["votes"].items()))
            if len(votes) >= 2 and key not in seen:
                confirmed.append((row["line"], row["clues"][key]))
                seen.add(key)
    return rows, confirmed


def _newer_unread(texts, first, metric):
    return any("bottom" in l and l["y"] < first["y"] and not _same_band(l, first)
               and metric.search(_clean(l["text"])) and not _begins_inside_sample(lines, i)
               and "随机" not in l["text"] and "抽取" not in l["text"]
               for lines in texts for i, l in enumerate(lines))


def _newer_grade_tiles(texts, row, grade):
    return any(l["y"] < row["y"] and not _same_band(l, row)
               and (m := _TILE_QUALITY.fullmatch(_clean(l["text"]))) and _tile_scope(m) == grade
               for lines in texts for l in lines)


def _tile_summary(texts, record):
    _, confirmed = _confirmed_rows(texts, _tiles)
    summary = []
    grades = set()
    for row, (grade, count) in confirmed:
        if grade in grades:
            continue
        grades.add(grade)
        if record:
            # An unreadable or conflicting newer value for the same grade supersedes this one.
            if _newer_grade_tiles(texts, row, grade):
                continue
        elif any(other_grade == grade and other_count != count for _, (other_grade, other_count) in confirmed):
            continue
        summary.append(f"{grade} 级藏品共占 {count} 格")
    return "，".join(summary)


def _reread_purchase_cards(image, joined):
    w, h = image.size
    if (h > 1600 or not 1.55 <= w/h <= 2 or "本局投入" not in joined
            or not ("已购" in joined or "线索购" in joined)
            or not re.search(r"价[值直][为是:]\d", joined)):
        return []
    # In the purchase panel, price digits can wrap to the left edge of the
    # description below the first line. The red channel unifies white/yellow ink.
    box = (round(.68*w), round(.17*h), round(.946*w), round(.837*h))
    red = image.crop(box).convert("RGB").getchannel("R")
    views = []
    for height in (2160, 3240):
        size = (max(1, round(red.width*height/h)), max(1, round(red.height*height/h)))
        views.append(ImageOps.invert(red.resize(size, Image.Resampling.LANCZOS)))
    # Recover a wrapped thousands group when the dark card texture joins
    # adjacent digits. Keep the normal two-pass agreement requirement.
    if h <= 1080:
        for height in (2600, 3240):
            size = (round(red.width*height/h), round(red.height*height/h))
            ink = red.resize(size, Image.Resampling.LANCZOS)
            views.append(ink.point(lambda p: max(0, min(255, 135 - (p-205)*4))))
    readings, error = recognize_frames(views, with_layout=True)
    if error:
        return []
    return [_project_lines(lines, view, box) for lines, view in zip(readings, views)]


def _reread_small_record(image, left):
    # At 720p the quantity label can look like 总数0 and adjacent zeros in
    # a total can fuse. Enlarge just the journal text, without guessing digits.
    w, h = image.size
    if not (450 <= h < 1080 and abs(w/h - 16/9) < .035 and .54*w < left < .65*w):
        return []
    box = (round(left - .012*w), round(.142*h), round(.947*w), round(.916*h))
    column = image.crop(box).convert("RGB")
    size = (round(column.width * 3040/h), round(column.height * 3040/h))
    views = [ImageOps.invert(ch.resize(size, Image.Resampling.LANCZOS))
             for ch in (column.getchannel("R"), column.convert("L"))]
    readings, error = recognize_frames(views, with_layout=True)
    if error:
        return []
    return [_project_lines(lines, view, box) for lines, view in zip(readings, views)]


def _reread_record_amounts(image, texts, left, confirmed):
    # A bold decimal point next to 0 can look like ℃ in Chinese Windows OCR.
    # Re-read the line as a whole so each vote confirms both scope and price.
    anchors = [line for line, _ in confirmed]
    views = []
    for lines in texts:
        for i, line in enumerate(lines):
            text = _clean(line["text"])
            if (not _MEAN_METRIC.search(text)
                    or "?" in text or "随机" in text or "抽取" in text or _begins_inside_sample(lines, i)
                    or any(_same_band(line, other) for other in anchors)):
                continue
            # A long subject can push the entire price below the label. Include
            # only adjacent numeric continuations, stopping at the end of this card.
            last = line
            for next_line in lines[i+1:i+4]:
                if (_clean(last["text"]).endswith(("。", "!", "?")) or not _adjacent(last, next_line)
                        or not re.fullmatch(r"[\d,.℃·•]+(?:万)?(?:原币)?[。.]?", _clean(next_line["text"]))):
                    break
                last = next_line
            if last is line and not re.search(r"\d", re.split(r"价值|均价", text)[-1]):
                continue
            anchors.append(line)
            height = line["bottom"] - line["y"]
            box = (max(0, round(left-1.1*height)), max(0, round(line["y"]-.5*height)),
                   image.width, min(image.height, round(last["bottom"]+.45*height)))
            red = image.crop(box).convert("RGB").getchannel("R")
            scale = min(1.5, max(.5, round(50 / max(height, 1), 1)))
            inverted = ImageOps.invert(red)
            # Stretch the space between the bold decimal point and the next
            # digit, while keeping the original letter height for scope recognition.
            passes = [(inverted, aspect, 1) for aspect in (1, 1.2, 1.3, 1.7)]
            passes.extend(((inverted, 1, .8), (red.point(lambda p: 0 if p > 140 else 255), 1.3/.7, .85/.7)))
            for mask, x_factor, y_factor in passes:
                limited = min(scale, 3900 / max(red.width*x_factor, red.height*y_factor))
                sx, sy = limited*x_factor, limited*y_factor
                size = (max(1, round(red.width*sx)), max(1, round(red.height*sy)))
                views.append((mask.resize(size, Image.Resampling.LANCZOS), box))
    if not views:
        return []
    readings, error = recognize_frames([view for view, _ in views], with_layout=True)
    if error:
        return []
    return [_record_lines(_project_lines(lines, view, box), left)
            for lines, (view, box) in zip(readings, views)]


def read_mean_clues(image: Image.Image) -> dict:
    views = _readings(image)
    texts, error = recognize_frames([v for v, _ in views], with_layout=True)
    if error:
        return {"candidates": [], "message": error}
    texts = [_project_lines(lines, view, box) for lines, (view, box) in zip(texts, views)]
    joined = "".join(_clean(line["text"]) for lines in texts for line in lines)
    text_left, ordered = _record_layout(texts)
    if ordered:
        texts.extend(_reread_small_record(image, text_left))
    if text_left is not None:
        texts = [_record_lines(lines, text_left) for lines in texts]
    rows, means = _confirmed_rows(texts, _candidate)
    if text_left is None and not means:
        extra = _reread_purchase_cards(image, joined)
        if extra:
            texts += extra
            rows, means = _confirmed_rows(texts, _candidate)
    extra = []
    if text_left is not None:
        extra = _reread_record_amounts(image, texts, text_left, means)
    elif not means and image.width >= 5*image.height and image.height <= 160:
        # A pasted single-line snip may start at the subject, omitting the record label.
        bands = [_record_lines(lines, 0) for lines in texts]
        extra = _reread_record_amounts(image, bands, 0, [])
    if extra:
        texts.extend(extra)
        rows, means = _confirmed_rows(texts, _candidate)
    candidates = [clue for line, clue in means]
    result = {"candidates": candidates}
    facts = _round_facts(texts, ordered)
    if facts:
        result["facts"] = facts
    if ordered:
        _, events = _confirmed_rows(texts, _board_event)
        seen = dict.fromkeys(event for _, event in events)
        if seen:
            result["boardEvents"] = [dict(kind=k, value=v) for k, v in seen]
    _, reveals = _confirmed_rows(texts, _reveal if ordered else _completed_reveal)
    for key in ("revealed", "identified"):
        types = sorted({category for _, (kind, category) in reveals if kind == key})
        if types:
            result[key] = types
    if candidates:
        message = ""
        if ordered:
            if _newer_unread(texts, means[0][0], _MEAN_METRIC):
                result["latestIndex"] = None
                message = "上方还有一条均价尚未读全。下方已确认的线索可手动选用。"
            else:
                result["latestIndex"] = 0
    elif rows:
        message = "两次识别的范围或金额未能互相确认，请截取一条完整线索再试。"
    elif "总价值" in joined:
        _, totals = _confirmed_rows(texts, _total)
        if totals and ((ordered and
                        not _newer_unread(texts, totals[0][0], re.compile("总价值")))
                       or (not ordered and len(totals) == 1)):
            subject, amount = totals[0][1]
            result["recognizedInfo"] = True
            message = f"{subject}合计 {amount:,} 原币。还需要这组藏品的件数，才能算出单件均价。"
        else:
            message = "画面里有藏品总价线索。要换算单件均价，需要同一组藏品的总价和件数。"
    elif re.search(r"(?:平均单件价值|单件均价)(?:为|是|:)?[?？]", joined):
        message = "均价显示为问号。等游戏揭晓金额后，再识别这条线索。"
    elif _TILE_METRIC.search(joined):
        if tiles := _tile_summary(texts, ordered):
            result["recognizedInfo"] = True
            message = f"{tiles}。这些数字表示占用的格数。要反推件数，请选择含「平均单件价值」的线索。"
        else:
            message = "画面里有总占格数线索。要反推件数，请选择含「平均单件价值」的线索。"
    elif facts:
        message = "已读到数量或占格，详见本局汇总。"
    elif result.get("boardEvents"):
        result["recognizedInfo"] = True
        message = "已读到轮廓线索，详见本局汇总。"
    elif result.get("revealed") or result.get("identified"):
        result["recognizedInfo"] = True
        message = "已读到整类揭示线索，详见六类小计。"
    elif any(s in joined for s in ("每格", "平均占格", "随机选择")):
        message = "当前截图含每格、占格或随机抽样线索。请选择整组藏品的平均单件价值。"
    elif ("本局投入" in joined and "随机显示" in joined and "已购0/" in joined
          and ("品质" in joined or "轮廓" in joined)):
        message = "当前是线索购买页，卡片上的价格是购买费用。请点「已有线索 → 记录」，显示一条已揭晓的单件均价后再识别。"
    elif (price := _catalog_average(texts)) is not None:
        if price:
            result["recognizedInfo"] = True
        message = f"图鉴显示的是当前候选藏品的均价{price}。要反推本局件数，请在「已有线索 → 记录」显示整组藏品的单件均价。"
    else:
        message = "未读到完整的单件均价。请让物品范围、「平均单件价值」和金额同时出现在截图中。"
    result["message"] = message
    return result
