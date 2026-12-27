"""Extract visible auction lots for the desktop calculator, without reading game state."""
from pathlib import Path
import sys

import numpy as np
from PIL import Image

from vision import analyze_frame


ICONS = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parents[1])) / "icons"
SIZE = (1200, 1000)


def board_crop(frame):
    w, h = frame.size
    if min(w, h) < 330:
        return None
    if abs(w/h - 1.2) <= .024:  # tightly cropped 12-by-10 board
        box = (0, 0, w, h)
    elif w/h >= 1.32:
        # Sample at fractional pixels, so the sparse first-round grid cannot
        # slide sideways to a spurious minimum on the unoccupied columns.
        scale = min(w/3840, h/2160)
        x, y = (w - 3840*scale)/2, (h - 2160*scale)/2
        box = (x + 533*scale, y + 472*scale, x + 2159*scale, y + 1828*scale)
    else:
        return None
    return frame.resize(SIZE, Image.Resampling.BILINEAR, box=box)


def _empty_cells(crop):
    # A failed detection alone says nothing about a remembered dashed marker.
    # Require the dark, neutral, unlit tile and its empty rim. In particular a
    # black capture mask, dim blue fill, or a fragment of artwork is not empty.
    rgb = np.asarray(crop).reshape(10, 100, 12, 100, 3)[:, 6:95:4, :, 6:95:4]
    value = rgb.max(axis=4)
    neutral = (value - rgb.min(axis=4)) < 12
    blank = ((value >= 12) & (value <= 39) & neutral).mean(axis=(1, 3)) > .96
    blank &= (value > 53).mean(axis=(1, 3)) < .006
    return set(map(int, np.flatnonzero(blank)))


def _scan(frame, record_open=False):
    crop = board_crop(frame)
    if crop is None:
        return None
    with crop:
        # Check both borders. The journal overlaps the last two columns.
        pixels = np.asarray(crop.convert("L"))
        if np.mean(pixels[:, :3] < 65) < .65:
            return None
        covered = record_open or np.mean(pixels[:, -3:] < 65) < .82 or (
            np.mean(pixels[:, 1097:1103].min(axis=1) < 60) < .04 and
            np.mean(pixels[:, 1080:1100] > 80) > .85)
        scene = analyze_frame(crop, (0, 0, *SIZE), icons_dir=ICONS)
        empty = set() if covered else _empty_cells(crop)
    return bool(covered), scene["items"], empty


def _auction_visible(frame):
    """Reject result dialogs and dimmed boards behind other game menus."""
    w, h = frame.size
    if abs(w / h - 1.2) <= .024:
        return True  # explicitly cropped 12 x 10 grid
    scale = min(w / 3840, h / 2160)
    x, y = (w - 3840*scale)/2, (h - 2160*scale)/2
    def sample(left, top, right, bottom):
        return frame.crop(tuple(round(v) for v in (x+left*scale, y+top*scale,
                                                    x+right*scale, y+bottom*scale)))
    # The metal panel above the board and the bright range label remain
    # visible when the journal opens. They both darken at settlement.
    panel = np.asarray(sample(520, 280, 880, 448).convert("L"))
    values = np.asarray(sample(930, 265, 1750, 410).convert("L"))
    return (panel.size > 0 and values.size > 0 and
            np.median(panel) >= 90 and np.mean(values > 185) > .055)


def _round_status(frame):
    """Read the first three round digits and the unpurchased 0/1 counter.

    A new batch can identify an ability reveal only before buying any card.
    An unrecognised banner, cropped board or final auction gives no evidence.
    """
    w, h = frame.size
    if h < 450 or abs(w/h - 16/9) > .035:
        return {}

    def white(x, y, width, height):
        box = tuple(round(z*h/1080) for z in (x, y, x+width, y+height))
        image = frame.crop(box).convert('L').resize((width, height), Image.Resampling.BILINEAR)
        return np.asarray(image) > 175

    # The narrow numeral between 第 and 回 is white on a dark background.
    # 1 has a short foot; 2 and 3 differ at the lower right of the glyph.
    header = white(740, 48, 106, 28)
    digit = header[:, 29:47]
    if (header[:, :26].mean() < .32 or header[:, 50:].mean() < .32 or
            header[:, 47:50].mean() > .16 or not .26 < digit.mean() < .68):
        return {}
    foot = digit[20:25, :6].mean()
    right = digit[16:21, -6:].mean()
    if foot < .18 and .2 < right < .75:
        number = 1
    elif foot > .55 and right < .26:
        number = 2
    elif foot > .55 and right > .68 and digit[14:20, :7].mean() < .38:
        number = 3
    else:
        return {}
    status = {"round": number}
    counter = white(1395, 910, 173, 34)
    if (counter[:, :117].mean() > .32 and counter[:, 118:125].mean() > .20 and
            counter[11:22, 126:132].mean() < .24 and counter[:, 136:].mean() > .13):
        status["beforePurchase"] = True
    return status


def read_board(frame, record_open=False, *, check_screen=True):
    """One observation, without assuming any agent-specific reveal powers."""
    if check_screen and not _auction_visible(frame):
        return None
    scanned = _scan(frame, record_open)
    if not scanned:
        return None
    covered, detections, empty = scanned
    items = []
    for item in detections:
        # A clue panel masks part of column eleven and all of column twelve.
        # For dashed cells keep the position and attributes, never infer size.
        if item["col"] + (item["w"] or 1) > (10 if covered else 12):
            continue
        if item["partial"] and item["kind"] is None and item["rarity"] is None:
            continue
        entry = {key: item[key] for key in
                 ("row", "col", "w", "h", "kind", "rarity", "item_id", "partial")}
        entry["partial"] = bool(entry["partial"])
        if entry["partial"]:
            entry["w"] = entry["h"] = entry["item_id"] = None
        items.append(entry)
        for y in range(entry["row"], entry["row"] + (entry["h"] or 1)):
            for x in range(entry["col"], entry["col"] + (entry["w"] or 1)):
                empty.discard(y * 12 + x)
    if not items:
        return None
    status = {} if covered else _round_status(frame)
    if empty:
        status["emptyCells"] = sorted(empty)
    return {"covered": covered, "items": items, **status}


def read_opening(frame, record_open=False):
    """Compatibility projection for callers using only Nangong's collections."""
    board = read_board(frame, record_open, check_screen=False)
    if board:
        items = [dict(i) for i in board["items"] if not i["partial"] and i["kind"] == 1]
        if items:
            return {"covered": board["covered"], "items": items}
    return None
