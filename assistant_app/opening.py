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


def read_opening(frame, record_open=False):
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
    items = []
    for item in scene["items"]:
        # Only complete collections contribute to the opening subtotal.
        if item["partial"] or item["kind"] != 1:
            continue
        if covered and item["col"] + item["w"] > 10:
            continue
        items.append({key: item[key] for key in
                      ("row", "col", "w", "h", "kind", "rarity", "item_id")})
    if not items:
        return None
    return {"covered": bool(covered), "items": items}
