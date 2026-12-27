"""Identify fully revealed board artwork against all same-rarity, same-size items.

Adapted from js/itemart.js in traveling-entropy/bidding-guestimate
(Copyright (c) 2026 defa4lt, MIT; see UPSTREAM-LICENSE).
"""
import json
import sys
from functools import lru_cache
from pathlib import Path

import cv2
import numpy as np
from PIL import Image


def _foreground(rgb, valid):
    """Estimate the card gradient on the rim, then extract the illustrated object."""
    h, w = rgb.shape[:2]
    lab = cv2.cvtColor(rgb, cv2.COLOR_RGB2LAB).astype(np.float32)
    y, x = np.mgrid[:h, :w].astype(np.float32)
    design = np.stack((np.ones_like(x), x / w, y / h), axis=-1)
    rim = max(2, min(h, w) // 16)
    edge = ((x < rim) | (y < rim) | (x >= w-rim) | (y >= h-rim)) & valid
    basis, colors = design[edge], lab[edge]
    use = np.ones(len(basis), dtype=bool)
    if len(basis) < 6:
        return None
    for _ in range(3):
        if np.count_nonzero(use) < 5:
            break
        coeff = np.linalg.lstsq(basis[use], colors[use], rcond=None)[0]
        error = np.linalg.norm(colors - basis @ coeff, axis=1)
        use = error <= max(8, np.quantile(error, .7))
    mask = ((np.linalg.norm(lab - design @ coeff, axis=-1) > 28) & valid).astype("uint8")
    kernel = np.ones((3, 3), np.uint8)
    mask = cv2.morphologyEx(mask, cv2.MORPH_OPEN, kernel)
    count, labels, stats, _ = cv2.connectedComponentsWithStats(mask)
    keep = np.zeros(count, dtype=bool)
    keep[1:] = stats[1:, cv2.CC_STAT_AREA] >= max(10, .009 * w * h)
    mask = keep[labels].astype("uint8")
    if not mask.any():
        return None
    mask = cv2.morphologyEx(mask, cv2.MORPH_CLOSE, kernel)
    x0, y0, fw, fh = cv2.boundingRect(mask)
    b = 2
    piece = rgb[max(y0-b,0):min(y0+fh+b,h), max(x0-b,0):min(x0+fw+b,w)].copy()
    return piece, mask


def _catalog_art(path):
    with Image.open(path) as im:
        rgb = np.asarray(im.convert("RGB"))
    h, w = rgb.shape[:2]
    # Trim the thin outline and ignore the circular rarity badge at bottom right.
    rgb = rgb[round(.05*h):round(.95*h), round(.023*w):round(.977*w)].copy()
    h, w = rgb.shape[:2]
    y, x = np.ogrid[:h, :w]
    valid = ((x-.865*w) / w) ** 2 + ((y-.89*h) / w) ** 2 > .27 ** 2
    # Fill the masked corner with the card's local background, so it cannot win a match.
    bg = np.median(rgb[-2:, :max(2, w//7)], axis=(0,1))
    rgb[~valid] = bg
    extracted = _foreground(rgb, valid)
    if extracted is None:
        return None
    return extracted[0]


@lru_cache(maxsize=3)
def _index(folder):
    entries = json.loads((folder.parent / "catalog.json").read_text(encoding="utf-8"))
    groups = {}
    for row in entries:
        key = row["width"], row["height"], row["rarity"]
        groups.setdefault(key, []).append((row["id"], row["type"]))
    return groups


@lru_cache(maxsize=512)
def _template(folder, item_id):
    path = folder / (item_id + ".webp")
    return _catalog_art(path) if path.is_file() else None


def _similarity(template, board):
    th, tw = template.shape[:2]
    h, w = board.shape[:2]
    scale = min(w / tw, h / th)
    pad = max(2, round(.07 * min(w,h)))
    roomy = cv2.copyMakeBorder(board, pad, pad, pad, pad, cv2.BORDER_REPLICATE)
    best = -1.
    for factor in (.70, .78, .86, .94, 1.02):
        size = round(tw*scale*factor), round(th*scale*factor)
        if min(size) < 7:
            continue
        scaled = cv2.resize(template, size, interpolation=cv2.INTER_AREA)
        if np.std(scaled, axis=(0,1)).max() < 8:
            continue
        corr = cv2.matchTemplate(roomy, scaled, cv2.TM_CCOEFF_NORMED)
        best = max(best, float(corr.max()))
    return best


# A complete card can be wide while its actual illustration stays small.
# Compare the centre separately, without the frame or the badge at lower
# right. Require the whole-card match and this detail to agree on the ID.
_DETAIL_SIZE = 64


@lru_cache(maxsize=512)
def _details(folder, item_id):
    path = folder / (item_id + ".webp")
    if not path.is_file():
        return ()
    with Image.open(path) as im:
        rgb = np.asarray(im.convert("RGB"))
    h, w = rgb.shape[:2]
    x, y = round(.20*w), round(.20*h)
    core = rgb[y:round(.65*h), x:w-x]
    if not core.size or np.std(core, axis=(0, 1)).max() < 12:
        return ()
    patches = []
    for scale in (.78, .84, .90, .96, 1.02, 1.08, 1.14, 1.20):
        factor = scale*_DETAIL_SIZE/h
        size = round(core.shape[1]*factor), round(core.shape[0]*factor)
        patch = cv2.resize(core, size, interpolation=cv2.INTER_AREA)
        # A light low-pass filter matches the softness of scaled game frames.
        patch = cv2.GaussianBlur(patch, (5, 5), .6)
        patches.append((round((x-w/2)*factor), round((y-h/2)*factor), patch))
    return patches


def _detail_score(board, patches):
    h, w = board.shape[:2]
    best = -1.
    pad = round(.075*_DETAIL_SIZE)
    for dx, dy, patch in patches:
        x, y = w//2+dx, h//2+dy
        ph, pw = patch.shape[:2]
        roi = board[max(0,y-pad):y+ph+pad, max(0,x-pad):x+pw+pad]
        if roi.shape[0] < ph or roi.shape[1] < pw:
            continue
        corr = cv2.matchTemplate(roi, patch, cv2.TM_CCOEFF_NORMED)
        best = max(best, float(corr.max()))
    return best


def _confirm_detail(rgb, folder, candidates, scores):
    if not scores or len(candidates) < 2:
        return None
    score, item_id, kind = max(scores)
    if score < .50:
        return None
    h, w = rgb.shape[:2]
    factor = _DETAIL_SIZE / min(w, h)
    rgb = np.ascontiguousarray(rgb[:, :, :3], dtype=np.uint8)
    board = cv2.resize(rgb, (round(w*factor), round(h*factor)), interpolation=cv2.INTER_AREA)
    best = _detail_score(board, _details(folder, item_id))
    if best < .82:
        return None
    for other, _ in candidates:
        if other != item_id and best - _detail_score(board, _details(folder, other)) < .10:
            return None
    return item_id, kind, best


def match_art(rgb, dims, rarity, icons_dir=None):
    """Return (catalog ID, category, match score) or None for uncertain art.

    A close tie within a single category keeps the category but leaves ID unset.
    rgb contains one complete item rectangle, in RGB order, including its rim.
    dims is (width in cells, height in cells); rarity is 0=Z through 4=C.
    """
    if rarity not in range(5) or len(dims) != 2 or min(dims) < 1:
        return None
    if not isinstance(rgb, np.ndarray) or rgb.ndim != 3 or rgb.shape[2] < 3 or min(rgb.shape[:2]) < 14:
        return None
    base = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parents[1]))
    folder = Path(icons_dir) if icons_dir is not None else base / "icons"
    dims = tuple(dims)
    candidates = _index(folder).get((*dims, rarity), ())
    if not candidates:
        return None
    w, h = dims
    board = cv2.resize(np.ascontiguousarray(rgb[:,:,:3], dtype=np.uint8), (w*44,h*44), interpolation=cv2.INTER_AREA)[3:-3,3:-3]
    extracted = _foreground(board, np.ones(board.shape[:2], dtype=bool))
    if extracted is None:
        return None
    _, mask = extracted
    if np.mean(mask) < .035:
        return None
    pixels = board[mask.astype(bool)].astype('int32')
    brightest = pixels.max(axis=1)
    saturation = (brightest - pixels.min(axis=1)) * 255 / np.maximum(1, brightest)
    if np.mean((saturation >= 60) | (brightest <= 145)) < .40:
        return None  # Plain monochrome class glyph on the type-only card.
    scores = []
    for item_id, kind in candidates:
        template = _template(folder, item_id)
        if template is not None:
            scores.append((_similarity(template, board), item_id, kind))
    match = _resolve_art(scores)
    if match and match[0] is not None:
        return match
    return _confirm_detail(rgb, folder, candidates, scores) or match


def _resolve_art(scores):
    if not scores:
        return None
    score, item_id, kind = max(scores)
    if score < .64:
        return None
    # Similar models of the same equipment can share most of the artwork.
    # Apply the separation threshold to every contender, not just the runner-up.
    close = [(other, category) for s, other, category in scores if score - s < .10]
    if any(category != kind for _, category in close):
        return None
    return item_id if len(close) == 1 else None, kind, score
