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
    return bool(covered), scene["items"]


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


def read_board(frame, record_open=False, *, check_screen=True):
    """One observation, without assuming any agent-specific reveal powers."""
    if check_screen and not _auction_visible(frame):
        return None
    scanned = _scan(frame, record_open)
    if not scanned:
        return None
    covered, detections = scanned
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
    return {"covered": covered, "items": items} if items else None


def read_opening(frame, record_open=False):
    """Compatibility projection for callers using only Nangong's collections."""
    board = read_board(frame, record_open, check_screen=False)
    if board:
        items = [dict(i) for i in board["items"] if not i["partial"] and i["kind"] == 1]
        if items:
            return {"covered": board["covered"], "items": items}
    return None
