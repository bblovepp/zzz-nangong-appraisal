"""Read explicit auction clues with the Windows Chinese OCR engine."""

import base64
import io
import json
import os
import re
import struct
import subprocess
import unicodedata
from dataclasses import dataclass, field
from decimal import Decimal
from functools import lru_cache
from pathlib import Path

import numpy as np
import cv2
from PIL import Image, ImageOps

from label_glyphs import LOBBY_GLYPHS, PRICE_DIGITS, PRICE_TITLES


@dataclass
class OcrResult:
    text: str
    counts: dict[str, int]
    warning: str = ""
    round_number: int | None = None
    venue: str | None = None
    venue_source: str | None = None
    game_range: tuple[int, int] | None = None
    amounts: dict = field(default_factory=dict)


# The explicit quantity and tile clue templates in the Chinese game text.
# The item-quality clues cover the whole board; a clue mentioning a single piece
# or a count of the pieces to reveal does not follow these sentences.
_SUBJECTS = {
    "收藏纪念": "coll", "珠宝饰品": "jewel", "工业物资": "indN",
    "Z": "red", "S": "goldN", "A": "purpleN", "B": "blueN", "C": "greenN",
}
_COUNT = re.compile(
    r"(?:(?P<category>收藏纪念|珠宝饰品|工业物资)类?藏品|所有(?P<quality>[ZSABC])级藏品)"
    r"的(?:总数量|数量)为(?P<number>[0-9]{1,3})件[。.!！]?$"
)
_TILES = re.compile(r"所有(?P<gold>S级|金色)?藏品的总占格数为(?P<number>[0-9]{1,3})格[。.!！]?$")
_TEXT_VARIANTS = str.maketrans("紀類寶飾業資總數為級佔", "纪类宝饰业资总数为级占")


def parse_clues(text):
    """Parse affirmative, exact in-game clues, skipping previews, prices and conflicting readings."""
    normalized = unicodedata.normalize("NFKC", text).translate(_TEXT_VARIANTS)
    # A card may wrap after the coloured phrase or just before its numeric value.
    lines = [re.sub(r"\s+", "", line) for line in normalized.splitlines() if line.strip()]
    values = {}
    for i in range(len(lines)):
        for n in range(1, min(3, len(lines) - i) + 1):
            part = "".join(lines[i:i+n])
            for sentence in re.split(r"[。!！；;]", part):
                sentence = re.sub(r"^(?:公共线索|个人线索):", "", sentence)
                match = _COUNT.fullmatch(sentence)
                if match:
                    key = _SUBJECTS[match["category"] or match["quality"]]
                else:
                    match = _TILES.fullmatch(sentence)
                    if not match:
                        continue
                    key = "goldT" if match["gold"] else "occupied"
                value = int(match["number"])
                if value <= 120:
                    values.setdefault(key, set()).add(value)
    return {key: next(iter(nums)) for key, nums in values.items() if len(nums) == 1}


_PRICE_SUBJECT = {
    "收藏纪念类藏品":"coll", "珠宝饰品类藏品":"jewel", "工业物资藏品":"industry",
    "工业物资类藏品":"industry", "工业材料与空洞物资类藏品":"industry",
    **{f"所有{q}级藏品": key for q,key in zip("ZSABC", ("red","gold","purple","blue","green"))},
    **{f"所有{q}色藏品": key for q,key in zip("红金紫蓝绿", ("red","gold","purple","blue","green"))},
    "所有占格恰好为1格的藏品,其":"one", "所有占格恰好为2格的藏品,其":"two",
}
_PRICE = re.compile(
    "("+"|".join(re.escape(s) for s in _PRICE_SUBJECT)+")"
    r"的?(平均单件价值|总价值)为((?:[1-9][0-9]{0,2}(?:,[0-9]{3})+|[0-9]{1,9})(?:\.[0-9]{1,4})?)(万?)"
)
_GRID_PRICE = re.compile(r"所有藏品占格每格的均价为((?:[1-9][0-9]{0,2}(?:,[0-9]{3})+|[0-9]{1,9})(?:\.[0-9]{1,4})?)(万?)")


def parse_amounts(text):
    """Read only complete, affirmative clues covering every item in a group."""
    text = unicodedata.normalize("NFKC", text).translate(_TEXT_VARIANTS)
    lines = [re.sub(r"\s+", "", line) for line in text.splitlines() if line.strip()]
    values = {}
    for i in range(len(lines)):
        for n in range(1, min(3, len(lines)-i)+1):
            for sentence in re.split(r"[。!！;]", "".join(lines[i:i+n])):
                sentence = re.sub(r"^(?:公共线索|个人线索):", "", sentence)
                match = _PRICE.fullmatch(sentence)
                if match:
                    subject, metric, number, unit = match.groups()
                    key = (_PRICE_SUBJECT[subject], "average" if metric=="平均单件价值" else "total")
                else:
                    match = _GRID_PRICE.fullmatch(sentence)
                    if not match:continue
                    number,unit=match.groups()
                    key=("grid","average")
                raw = float(Decimal(number.replace(",", "")) * (10000 if unit else 1))
                if 0 <= raw <= 480000000:
                    values.setdefault(key, set()).add(raw)
    return {key: next(iter(amounts)) for key, amounts in values.items() if len(amounts)==1}


# A dedicated PowerShell 5 process uses the OS WinRT projection. Input frames are
# byte-length-prefixed PNGs on stdin; stdout carries only UTF-8 JSON. Screenshots
# are held in RAM and never written into the vault or uploaded.
_WORKER = r"""
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
try {
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    $null = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
    $null = [Windows.Globalization.Language, Windows.Globalization, ContentType=WindowsRuntime]
    $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
    $null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType=WindowsRuntime]
    $null = [Windows.Media.Ocr.OcrResult, Windows.Foundation, ContentType=WindowsRuntime]
    $generic = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
        $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and
        $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
    } | Select-Object -First 1
    function AwaitResult($operation, [Type] $resultType) {
        $task = $generic.MakeGenericMethod($resultType).Invoke($null, @($operation))
        $task.GetAwaiter().GetResult()
    }
    $language = [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages |
        Where-Object { $_.LanguageTag -like 'zh-Hans*' -or $_.LanguageTag -eq 'zh-CN' } |
        Select-Object -First 1
    if (-not $language) { throw '未安装简体中文 OCR，请在 Windows 简体中文语言选项中安装光学字符识别。' }
    $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($language)
    if (-not $engine) { throw 'Windows 未能创建简体中文 OCR。' }
    $reader = [IO.BinaryReader]::new([Console]::OpenStandardInput())
    $nImages = $reader.ReadInt32()
    $includeLayout = $nImages -lt 0
    $nImages = [Math]::Abs($nImages)
    $results = @()
    for ($i=0; $i -lt $nImages; $i++) {
        $bytes = $reader.ReadBytes($reader.ReadInt32())
        $memory = [IO.MemoryStream]::new($bytes)
        $stream = [System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($memory)
        $decoder = AwaitResult ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
        $bitmap = AwaitResult ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
        $read = AwaitResult ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
        if ($includeLayout) {
            $lines = @(foreach ($line in $read.Lines) {
                $rects = @($line.Words | ForEach-Object { $_.BoundingRect })
                if ($rects.Count -gt 0) {
                    $left = ($rects | Measure-Object -Property X -Minimum).Minimum
                    $top = ($rects | Measure-Object -Property Y -Minimum).Minimum
                    $bottom = ($rects | ForEach-Object { $_.Y + $_.Height } | Measure-Object -Maximum).Maximum
                    @{text=$line.Text; x=$left; y=$top; bottom=$bottom}
                }
            })
            $results += ,$lines
        } else {
            $results += [string] (($read.Lines | ForEach-Object { $_.Text }) -join [Environment]::NewLine)
        }
        $bitmap.Dispose()
        $stream.Dispose()
        $memory.Dispose()
    }
    [Console]::Write((@{texts=@($results)} | ConvertTo-Json -Compress -Depth 5))
} catch {
    [Console]::Write((@{error=$_.Exception.Message} | ConvertTo-Json -Compress))
    exit 1
}
"""
_ENCODED = base64.b64encode(_WORKER.encode("utf-16-le")).decode("ascii")


def _variants(image):
    rgb = image.convert("RGB")
    # Windows OCR accepts at most 4096 pixels per dimension. Keep detail on 4K,
    # and enlarge compressed video/screenshots for the independent second read.
    rgb.thumbnail((3900, 3900), Image.Resampling.LANCZOS)
    w, h = rgb.size
    scale = min(1.7 if w < 1600 else 1.25, 3900 / max(w, h))
    second = ImageOps.autocontrast(ImageOps.grayscale(rgb), cutoff=0.3)
    second = second.resize((max(1, round(w*scale)), max(1, round(h*scale))), Image.Resampling.LANCZOS)
    return rgb, second


def _active_box(image):
    # The UI proportions refer to the game picture, excluding black bars.
    w, h = image.size
    small = image.convert("L").resize((min(w, 320), min(h, 180)))
    box = small.point(lambda p: 255 if p > 22 else 0).getbbox()
    if box:
        sx, sy = w / small.width, h / small.height
        left, top, right, bottom = (round(box[0]*sx), round(box[1]*sy), round(box[2]*sx), round(box[3]*sy))
        if right-left < .55*w or bottom-top < .55*h:
            left, top, right, bottom = 0, 0, w, h
        else:
            # A dark strip in the game's top HUD alone is not a letterbox.
            # Normal capture/encoder bars pad both opposing edges equally.
            pad_x, pad_y = min(left,w-right), min(top,h-bottom)
            left,top,right,bottom = pad_x,pad_y,w-pad_x,h-pad_y
    else:
        left, top, right, bottom = 0, 0, w, h
    return left, top, right, bottom


def _label_roi(image, box, limits):
    left, top, right, bottom = box
    fw, fh = right-left, bottom-top
    x0, y0, x1, y1 = limits
    x, y = round(x0*fw), round(y0*fh)
    return image.crop((left+x, top+y, left+max(x+1,round(x1*fw)), top+max(y+1,round(y1*fh))))


def _round_variants(image, box):
    roi = _label_roi(image, box, (.35, .014, .477, .086))
    # Render the compact UI label at a size suitable for the system recognizer.
    target = 590
    roi = roi.resize((target, max(1, min(512,round(roi.height * target / roi.width)))), Image.Resampling.LANCZOS)
    gray = ImageOps.grayscale(roi)
    # The white glyphs sit on a dark gradient. Test two different foreground
    # cutoffs rather than treating the dark ribbon as part of a Chinese glyph.
    return (gray, *(ImageOps.invert(gray.point(lambda px, limit=t: 255 if px >= limit else 0))
                    for t in (145, 185)))


def _parse_round(text):
    value = unicodedata.normalize("NFKC", text)
    value = re.sub(r"\s+", "", value)
    found = re.fullmatch(r"(?:第)?([1-5一二三四五])回合", value)
    if not found:
        return None
    number = found[1]
    return int(number) if number.isdigit() else "一二三四五".index(number)+1


def _venue_variants(image, box):
    # Some recordings label the venue next to Back. Ordinary battle frames can
    # have no label here at all. Do not search the rest of the image for a name.
    roi = ImageOps.grayscale(_label_roi(image, box, (.092, .003, .265, .102)))
    width = 480
    roi = roi.resize((width, max(1, min(256,round(roi.height*width/roi.width)))), Image.Resampling.LANCZOS)
    return (roi, ImageOps.invert(roi.point(lambda p: 255 if p >= 145 else 0)),
            ImageOps.invert(roi.point(lambda p: 255 if p >= 185 else 0)))


def _parse_venue(text):
    text = unicodedata.normalize("NFKC", text).translate(str.maketrans("場眾貴", "场众贵"))
    match = re.fullmatch(r"(大众场|新贵场|富豪场)(?:[0-9]{1,2})?", re.sub(r"\s+", "", text))
    return match[1] if match else None


def _lobby_title(image, box):
    """Return a title crop only for one card with a yellow outline on all four sides."""
    actual = image.crop(box)
    w = round(540 * actual.width / actual.height)
    if not 540 <= w <= 1728:
        return None
    view = actual.resize((w, 540), Image.Resampling.BILINEAR).convert("RGB")
    rgb = np.asarray(view).astype(np.int16)
    r,g,b = rgb[:,:,0],rgb[:,:,1],rgb[:,:,2]
    yellow = (r>130) & (g>105) & (abs(r-g)<100) & (np.minimum(r,g)-b>60)
    selected = []
    for center in (w//2-234, w//2, w//2+234):
        if center-112 < 0 or center+112 >= w:
            continue
        sides = [yellow[165:423, x-7:x+8].any(axis=1).mean() for x in (center-106,center+106)]
        sides += [yellow[y-7:y+8, center-73:center+74].any(axis=0).mean() for y in (147,443)]
        if min(sides) >= .72:
            selected.append(center)
    if len(selected) != 1:
        return None
    center = selected[0]
    scale = actual.height / 540
    return actual.crop(tuple(round(x*scale) for x in (center-39,285,center+39,310)))


def _lobby_variants(roi):
    gray = ImageOps.grayscale(roi.resize((320,100),Image.Resampling.LANCZOS))
    return (gray, *(ImageOps.invert(gray.point(lambda p, limit=t:255 if p>=limit else 0)) for t in (105,155)))


def _lobby_glyph(roi):
    # The gold title lettering uses a compact display font. Compare its actual
    # letters with all three titles, irrespective of the selected card's position.
    pixels = np.asarray(roi.convert("L"))
    pixels = pixels[round(len(pixels)*.18):round(len(pixels)*.82)]
    votes = []
    margins = []
    for level, threshold in enumerate((105,155)):
        mask = pixels >= threshold
        ys, xs = np.nonzero(mask)
        if len(ys) < 20:
            return None
        text = mask[ys.min():ys.max()+1, xs.min():xs.max()+1]
        if not 2.1 <= text.shape[1]/text.shape[0] <= 4.7:
            return None
        resized = Image.fromarray(text.astype(np.uint8)*255).resize((48,14),Image.Resampling.BILINEAR)
        seen = np.asarray(resized).ravel() > 127
        scores = []
        for venue, refs in LOBBY_GLYPHS.items():
            ref = _unpack(refs[level])
            score = np.count_nonzero(seen & ref) / np.count_nonzero(seen | ref)
            scores.append((score,venue))
        scores.sort(reverse=True)
        if scores[0][0] < (.75 if level == 0 else .62):
            return None
        votes.append(scores[0][1])
        margins.append(scores[0][0]-scores[1][0])
    return votes[0] if votes[0] == votes[1] and sum(margins)/2 >= .09 else None


def _range_crops(image, box):
    left, top, right, bottom = box
    h = bottom-top
    cx = (left+right)/2 - .267*h
    numeric = image.crop((round(cx-.21*h), round(top+.154*h),round(cx+.21*h),round(top+.198*h))).convert("RGB")
    if numeric.width < 60 or numeric.height < 8:
        return None
    # Detect the blue auction currency icon so that its circular silhouette can
    # never become a spurious leading digit in the lower bound.
    color = np.asarray(numeric).astype(np.int16)
    r,g,b = color[:,:,0],color[:,:,1],color[:,:,2]
    blue = (b-r>28) & (g-r>13) & (b>95)
    blue_cols = np.flatnonzero(blue.sum(axis=0) >= max(2,round(numeric.height*.105)))
    if not len(blue_cols):
        return None
    splits = np.split(blue_cols, np.flatnonzero(np.diff(blue_cols)>2)+1)
    icons = [group for group in splits if numeric.height*.25 <= group[-1]-group[0]+1 <= numeric.height*.95]
    if len(icons)!=1 or icons[0][-1] >= numeric.width*.52:
        return None
    start = int(icons[0][-1])+max(2,round(numeric.height*.065))
    nums = numeric.crop((start,0,numeric.width,numeric.height))
    label = image.crop((round(cx-.063*h),round(top+.121*h),round(cx+.063*h),round(top+.153*h))).convert("L")
    return label,nums


def _range_variants(crops):
    if not crops:
        return ()
    label, nums = crops
    nums = nums.convert("L")
    factor = 60 / nums.height
    def enlarge(im):
        return im.resize((max(1,round(im.width*factor)),max(1,round(im.height*factor))),Image.Resampling.LANCZOS)
    nums,label=enlarge(nums),enlarge(label)
    panel=Image.new("L",(max(nums.width,label.width)+20,label.height+nums.height+30),0)
    panel.paste(label,((panel.width-label.width)//2,5))
    panel.paste(nums,(10,label.height+18))
    return (panel, *(ImageOps.invert(panel.point(lambda p, limit=t:255 if p>=limit else 0)) for t in (140,185)))


def _signature(mask, size):
    pixels = (mask.astype(np.uint8)*255)
    return np.asarray(Image.fromarray(pixels).resize(size,Image.Resampling.BILINEAR)).ravel() > 127


@lru_cache(maxsize=128)
def _unpack(encoded):
    return np.unpackbits(np.frombuffer(base64.b85decode(encoded), dtype=np.uint8)).astype(bool)


def _iou(signature, encoded):
    ref = _unpack(encoded)
    return np.count_nonzero(signature & ref) / max(1,np.count_nonzero(signature | ref))


def _amount_boxes(image, threshold):
    rgb=np.asarray(image).astype(np.int16)
    binary=((rgb.max(axis=2)-rgb.min(axis=2)<48) & (rgb.min(axis=2)>=threshold)).astype(np.uint8)
    _,_,stats,_=cv2.connectedComponentsWithStats(binary)
    boxes=sorted((x,y,w,h) for x,y,w,h,area in stats[1:].tolist() if area>=max(3,round(binary.shape[0]**2*.002)))
    heights=[h for x,y,w,h in boxes if binary.shape[0]*.36<=h<=binary.shape[0]*.85 and w>=h*.30]
    if not heights:
        return []
    height=float(np.median(heights))
    if boxes[0][0] > .65*height:
        return []
    result=[]
    last_right=None
    for x,y,w,h in boxes:
        crop=binary[y:y+h,x:x+w]
        is_separator=h<height*.63 and w>=h*1.45
        if last_right is not None and not is_separator and x-last_right>.48*height:
            return []
        last_right=None if is_separator else x+w
        if h<height*.63:
            if w<h*.87 and y>binary.shape[0]*.46:
                result.append(",")
            elif w>=h*1.45 and w>=height*.48 and .28*binary.shape[0] <= y <= .6*binary.shape[0]:
                result.append("~")
            else:
                return []
            continue
        if not .73*height<=h<=1.3*height:
            return []
        # Adjacent zeroes can touch after video compression. Split only at a
        # narrow inter-glyph valley, never at the middle of a solid stroke.
        count=round(w/(.76*height)) if w>1.12*height else 1
        if count<1 or count>9:
            return []
        splits=[0]
        density=crop.sum(axis=0)
        for i in range(1,count):
            pos=i*w/count
            lo=max(splits[-1]+1,round(pos-.16*height));hi=min(w,round(pos+.16*height)+1)
            if hi<=lo: return []
            col=min(range(lo,hi),key=lambda j:(density[j],abs(j-pos)))
            if density[col]>.38*height: return []
            splits.append(col)
        splits.append(w)
        for a,b in zip(splits,splits[1:]):
            seg=crop[:,a:b]
            yy,xx=np.nonzero(seg)
            if not len(yy): return []
            result.append(seg[yy.min():yy.max()+1,xx.min():xx.max()+1].astype(bool))
    return result


_MONEY = r"(?:0|[1-9][0-9]{0,2}(?:,[0-9]{3})*)"


def _parse_game_range(text):
    lines = [re.sub(r"\s+", "", unicodedata.normalize("NFKC",line)) for line in text.splitlines() if line.strip()]
    if len(lines)!=2 or lines[0] not in ("参考估值", "參考估值"):
        return None
    parts = re.fullmatch(f"({_MONEY})[~∼〜—－-]({_MONEY})",lines[1])
    if not parts:
        return None
    lo, hi = (int(val.replace(",","")) for val in parts.groups())
    return (lo,hi) if lo <= hi else None


def _read_hud_range(crops, threshold):
    label, numeric = crops
    label_mask = np.asarray(label)>=threshold
    ys,xs=np.nonzero(label_mask)
    if len(ys)<20:
        return None
    glyphs=label_mask[ys.min():ys.max()+1,xs.min():xs.max()+1]
    if not 3.35<=glyphs.shape[1]/glyphs.shape[0]<=5.2:
        return None
    sig=_signature(glyphs,(48,14))
    if max(_iou(sig,ref) for ref in PRICE_TITLES)<.77:
        return None
    value=[]
    for glyph in _amount_boxes(numeric,threshold):
        if isinstance(glyph,str):
            value.append(glyph)
            continue
        sig=_signature(glyph,(16,20))
        aspect=glyph.shape[1]/glyph.shape[0]
        scores=[]
        for digit, refs in PRICE_DIGITS.items():
            best=max(_iou(sig,ref)-.16*abs(aspect-ratio) for ratio,ref in refs)
            scores.append((best,digit))
        scores.sort(reverse=True)
        if scores[0][0]<.67 or scores[0][0]-scores[1][0]<.035:
            return None
        value.append(scores[0][1])
    return _parse_game_range("参考估值\n"+"".join(value))


def _agreeing_label(texts, parse):
    readings = [value for text in texts if (value := parse(text)) is not None]
    return readings[0] if len(readings) >= 2 and len(set(readings)) == 1 else None


def recognize_frames(frames, *, with_layout=False):
    """Read a batch in one Windows OCR process. Optionally include line positions."""
    payload = io.BytesIO()
    payload.write(struct.pack("<i", -len(frames) if with_layout else len(frames)))
    for frame in frames:
        encoded = io.BytesIO()
        frame.save(encoded, format="PNG", compress_level=1)
        blob = encoded.getvalue()
        payload.write(struct.pack("<i", len(blob)))
        payload.write(blob)

    shell = Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32/WindowsPowerShell/v1.0/powershell.exe"
    try:
        proc = subprocess.run(
            [str(shell), "-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", _ENCODED],
            input=payload.getvalue(), capture_output=True, timeout=20,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        response = json.loads(proc.stdout.decode("utf-8-sig"))
        if "error" in response:
            return [], "中文 OCR 暂不可用：" + str(response["error"])
        if len(response["texts"]) != len(frames):
            raise ValueError("识别结果数量不符")
        return response["texts"], ""
    except subprocess.TimeoutExpired:
        return [], "本次文字识别超时。"
    except (OSError, ValueError, KeyError, TypeError) as exc:
        return [], "无法读取 Windows 中文 OCR 结果：" + str(exc)


def scan_clues(image):
    """Run both offline OCR passes synchronously. Call from a worker to keep the UI responsive."""
    box = _active_box(image)
    title = _lobby_title(image, box)
    venue_images = _lobby_variants(title) if title is not None else _venue_variants(image, box)
    price_crops = _range_crops(image, box)
    frames = (*_variants(image), *_round_variants(image, box), *venue_images, *_range_variants(price_crops))
    texts, error = recognize_frames(frames)
    if error:
        return OcrResult("", {}, error)
    first, second, *labels = texts
    a, b = parse_clues(first), parse_clues(second)
    counts = {key: count for key, count in a.items() if b.get(key) == count}
    if a != b:
        warning = "两次识字未一致的线索已留空。"
    else:
        warning = ""
    round_number = _agreeing_label(labels[:3], _parse_round)
    venue = _agreeing_label(labels[3:6], _parse_venue)
    if title is not None:
        visual = _lobby_glyph(title)
        if venue and visual and venue!=visual:
            venue = None
        else:
            venue = visual or venue
    source = "lobby" if title is not None else ("hud" if venue else None)
    game_range = _agreeing_label(labels[6:], _parse_game_range)
    if price_crops:
        decoded = [_read_hud_range(price_crops,t) for t in (165,195)]
        if None not in decoded and decoded[0] == decoded[1]:
            game_range = decoded[0] if game_range in (None,decoded[0]) else None
        elif game_range and any(value not in (None,game_range) for value in decoded):
            game_range = None
    first_amounts, second_amounts = parse_amounts(first), parse_amounts(second)
    amounts = {k: v for k,v in first_amounts.items() if second_amounts.get(k)==v}
    return OcrResult(first, counts, warning, round_number, venue, source, game_range, amounts)
