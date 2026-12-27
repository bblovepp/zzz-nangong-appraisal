"""Read the visible 12-by-10 auction board from an RGB frame.

Grid, colour and glyph conventions adapted from traveling-entropy/bidding-guestimate
(ca714237, MIT, see UPSTREAM-LICENSE). Coordinates in results are original pixels.
"""
from functools import lru_cache
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

if __package__:
    from .art_match import match_art
else:
    from art_match import match_art


COLS, ROWS, CELL = 12, 10, 100
SHAPES = {(1, 1), (1, 2), (2, 1), (2, 2), (2, 3), (3, 2), (3, 3), (3, 4), (4, 3)}


@lru_cache(maxsize=1)
def glyphs():
    return np.load(Path(__file__).with_name("type-icons.npy"), allow_pickle=False).astype(np.float32)


def _candidates(rgb):
    h, w = rgb.shape[:2]
    # The normal landscape board remains centred within the 16:9 game area.
    # This pose is only a proposal; the actual pixels must confirm the lattice.
    game_w, game_h = min(w, h * 16 / 9), min(h, w * 9 / 16)
    base = ((w - game_w) / 2 + game_w * .1387, (h - game_h) / 2 + game_h * .218,
            game_h * .0628)
    yield base
    if abs(w / h - 1.2) < .06:
        yield (0, 0, w / COLS)
    scale = max(1, w // 880)
    small = rgb[::scale, ::scale].max(axis=2)
    seen = set()
    for level in (14, 23, 48, 63):
        dark = np.uint8(small < level)
        contours, _ = cv2.findContours(dark, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)
        for contour in contours:
            x, y, bw, bh = cv2.boundingRect(contour)
            if not (1.12 < bw / bh < 1.29 and .27 * small.shape[0] < bh):
                continue
            key = tuple(round(t / 5) for t in (x, y, bw))
            if key not in seen:
                seen.add(key)
                yield (x * scale, y * scale, bw * scale / COLS)


def _snap(profile, shift, step, n):
    starts = np.arange(shift - .11 * step, shift + .37 * step + .25, .5)
    steps = np.arange(.945 * step, step * 1.024, .10)
    if not starts.size or not steps.size:
        return shift, step
    positions = starts[:, None, None] + steps[None, :, None] * np.arange(1, n)[None, None, :]
    good = (starts[:, None] >= -1) & ((starts[:, None] + n * steps[None, :]) <= len(profile) + 1)
    indices = np.clip(np.rint(positions).astype(int), 0, len(profile) - 1)
    scores = np.where(good, profile[indices].mean(axis=2), np.inf)
    if not np.isfinite(scores).any():
        return shift, step
    si, ci = np.unravel_index(np.argmin(scores), scores.shape)
    return starts[si], steps[ci]


def _snap_board(gray, proposal):
    h, w = gray.shape
    x, y, pitch = proposal
    if pitch < 10 or x < -2 or y < -2:
        return None
    y1, y2 = max(0, round(y + pitch)), min(h, round(y + (ROWS - 1) * pitch))
    x1, x2 = max(0, round(x + pitch)), min(w, round(x + (COLS - 1) * pitch))
    if y2 <= y1 or x2 <= x1:
        return None
    left, sx = _snap(gray[y1:y2].mean(axis=0), x, pitch, COLS)
    top, sy = _snap(gray[:, x1:x2].mean(axis=1), y, pitch, ROWS)
    if abs(sx - sy) > .05 * pitch:
        return None
    return (max(0, round(left)), max(0, round(top)),
            min(w, round(left + sx * COLS)), min(h, round(top + sy * ROWS)))


def _sample_board(rgb, box):
    x, y, ex, ey = box
    return cv2.resize(rgb[y:ey, x:ex], (COLS * CELL, ROWS * CELL), interpolation=cv2.INTER_LINEAR)


def _axis_evidence(gray, n):
    # A dark seam at the same pixel column across many successive cells is much
    # more discriminating than a lone dark rectangle anywhere in a desktop frame.
    seams, steps = [], []
    for i in range(1, n):
        x = i * CELL
        z = gray[:, x - 3:x + 4].min(axis=1)
        left = gray[:, x - 20:x - 13].mean(axis=1)
        right = gray[:, x + 14:x + 21].mean(axis=1)
        seams.append(np.mean(z < 49))
        steps.append(np.mean(np.minimum(left, right) - z > 3))
    return float(np.mean(seams)), float(np.mean(steps))


def _grid_score(rgb, box):
    x, y, ex, ey = box
    norm = cv2.resize(rgb[y:ey, x:ex], (COLS * CELL, ROWS * CELL), interpolation=cv2.INTER_NEAREST)
    gray = cv2.cvtColor(norm, cv2.COLOR_RGB2GRAY).astype(np.float32)
    dark_x, depth_x = _axis_evidence(gray, COLS)
    dark_y, depth_y = _axis_evidence(gray.T, ROWS)
    return min(dark_x, dark_y), min(depth_x, depth_y)


def _find_board(rgb):
    g = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    best, best_score = None, 0
    for candidate in _candidates(rgb):
        box = _snap_board(g, candidate)
        if box is None:
            continue
        dark, depth = _grid_score(rgb, box)
        if dark < .50 or depth < .25:
            continue
        score = .55 * dark + .45 * depth
        if score > best_score:
            best, best_score = box, score
    return best


def _gap(value, row, col):
    """Fraction of a shared border containing a dark dividing line."""
    a = (col + 1) * CELL
    lines = value[row * CELL + 15:row * CELL + 85].astype(np.float32)
    darkest = lines[:, a - 4:a + 5].min(axis=1)
    left = lines[:, a - 12:a - 9].mean(axis=1)
    right = lines[:, a + 10:a + 13].mean(axis=1)
    # A reveal can dim the entire fill below 60. A real separator stays
    # darker than the fill on both sides, even on a dimmed blue/green lot.
    fill = np.minimum(left, right)
    return np.mean((darkest < np.clip(.7 * fill, 26, 60)) | (darkest < fill - 25))


def _groups(hsv):
    value = hsv[:, :, 2]
    cells = hsv.reshape(ROWS, CELL, COLS, CELL, 3)[:, 12:88:3, :, 12:88:3]
    coloured = (cells[..., 1] > 70) & (cells[..., 2] > 32)
    occupied = (np.mean(coloured, axis=(1, 3)) > .25) | (np.median(cells[..., 2], axis=(1, 3)) > 47)
    nodes = {tuple(p) for p in np.argwhere(occupied)}
    edges = {p: [] for p in nodes}
    for r, c in nodes:
        for dest, plane, row, col in (((r, c + 1), value, r, c), ((r + 1, c), value.T, c, r)):
            if dest in nodes and _gap(plane, row, col) < .85:
                edges[r, c].append(dest)
                edges[dest].append((r, c))
    while nodes:
        part, todo = [], [nodes.pop()]
        while todo:
            point = todo.pop()
            part.append(point)
            for neighbour in edges[point]:
                if neighbour in nodes:
                    nodes.remove(neighbour)
                    todo.append(neighbour)
        yield part


def _classify_icon(zone):
    cy, cx = (k // 2 for k in zone.shape[:2])
    patch = zone[cy - 39:cy + 39, cx - 39:cx + 39]
    kind, score = _glyph(patch, 145)
    if kind is not None:
        return kind, score
    # Keep the fallback stricter than the primary pass. Do not convert
    # uncertain line art into a category on the basis of its colour.
    votes = [_glyph(patch, t) for t in (155, 150, 135)]
    kind, score = max(votes, key=lambda pair: pair[1])
    if score >= .88 and all(v in (None, kind) for v, _ in votes):
        return kind, score
    # A gradient or shadow can shift the binary mask's bounding box, especially
    # on the folded-page icon. Check the full, unthresholded shape in place.
    kind, score = _soft_glyph(patch)
    if kind is not None and all(v in (None, kind) for v, _ in votes):
        return kind, score
    return None, 0.0


def _soft_glyph(hsv):
    # min(R,G,B) suppresses saturated fills but preserves the grey glyph.
    # Its size is fixed across lots. Allow small shifts around the centre
    # without fitting the template to arbitrary product art or blank rims.
    ink = hsv[..., 2].astype(np.float32) * (1 - hsv[..., 1].astype(np.float32) / 255)
    if ink.std() < 8:
        return None, 0.0
    # The 24 px templates correspond to marks spanning about 62 px (page)
    # or 69 px (wide triangle) in the 78 px crop of the normalised board.
    for side in (30, 27):
        patch = cv2.resize(ink, (side, side), interpolation=cv2.INTER_AREA)
        scores = [float(cv2.matchTemplate(patch, g, cv2.TM_CCOEFF_NORMED).max())
                  for g in glyphs()]
        best, second = sorted(range(len(scores)), key=scores.__getitem__, reverse=True)[:2]
        if scores[best] >= .86 and scores[best] - scores[second] >= .18:
            return best, round(scores[best], 3)
    return None, 0.0


def _glyph(hsv, threshold):
    mask = np.uint8((hsv[..., 1] < 60) & (hsv[..., 2] > threshold))
    _, labels, stat, _ = cv2.connectedComponentsWithStats(mask, connectivity=4)
    h, w = mask.shape
    inner = [(i, a) for i, (x, y, bw, bh, a) in enumerate(stat[1:], start=1)
             if x > 0 and y > 0 and x + bw < w and y + bh < h]
    if not inner:
        return None, 0.0
    biggest = max(a for _, a in inner)
    mark = np.uint8(np.isin(labels, [i for i, a in inner if a >= .02 * biggest]))
    if mark.mean() < .05:
        return None, 0.0
    x, y, bw, bh = cv2.boundingRect(mark)
    side = max(bw, bh)
    square = np.zeros((side, side), np.float32)
    dx, dy = (side - bw + 1) // 2, (side - bh + 1) // 2
    square[dy:dy + bh, dx:dx + bw] = mark[y:y + bh, x:x + bw]
    feat = cv2.resize(square, (24, 24), interpolation=cv2.INTER_AREA)
    distances = np.mean(np.abs(glyphs() - feat), axis=(1, 2))
    a, b = np.argsort(distances)[:2]
    distance, margin = float(distances[a]), float(distances[b] - distances[a])
    if distance >= .218 or margin < .06:
        return None, 0.0
    return int(a), round(1.0 - distance, 3)


def _rarity(zone):
    # The foreground art can be very colourful, even when its background is grey.
    # Vote exclusively along the inner rim and require a dominant fill colour.
    edges = np.concatenate((zone[11:15, 12:-12].reshape(-1, 3), zone[-15:-11, 12:-12].reshape(-1, 3),
                            zone[12:-12, 11:15].reshape(-1, 3), zone[12:-12, -15:-11].reshape(-1, 3)))
    saturated = (edges[:, 1] > 65) & (edges[:, 2] > 32)
    if saturated.mean() < .38:
        return None
    hues = edges[saturated, 0]
    bins = np.select([(hues < 12) | (hues > 170), hues < 40, hues < 96, hues < 126], [0, 1, 4, 3], default=2)
    counts = np.bincount(bins, minlength=5)
    return int(np.argmax(counts)) if counts.max() >= .7 * len(bins) else None


def _edge_contrasts(zone):
    v = zone[..., 2].astype(np.float32)
    for edge in (v, v[::-1], v.T, v.T[::-1]):
        band = edge[2:10, 12:-12].max(axis=0)
        fill = np.median(edge[13:18, 12:-12], axis=0)
        contrast = band - fill
        cutoff = max(16, .55 * float(np.percentile(contrast, 80)))
        yield contrast, cutoff, band


def _solid(zone):
    coverage = []
    continuous = []
    bands = []
    for contrast, cutoff, band in _edge_contrasts(zone):
        bands.append(band)
        coverage.append(float(np.mean(contrast > cutoff)))
        continuous.append(float(np.mean(contrast > 16)))
    # A bright glyph close to one edge can raise the fill sample there.
    # Require a continuous rim even on that side, and three strong sides.
    if min(coverage) >= .84:
        return True
    if sorted(coverage)[1] < .92:
        return False
    if min(continuous) >= .94:
        return True
    # A bright glyph can obscure the inner sample of a dimmed outline.
    # The rim itself must still be unbroken and as bright as its other sides.
    rim = np.concatenate(bands)
    return min(coverage) > .35 and np.percentile(rim, 2) > .82 * np.median(rim)


def _dashed(zone):
    # A dimmed large outline may split into single cells during a reveal.
    # Its corners have continuous or missing edges. A genuine hint has
    # repeated strokes and gaps on at least three sides of a single cell.
    if zone.shape[:2] != (CELL, CELL):
        return False
    sides = 0
    for contrast, cutoff, _ in _edge_contrasts(zone):
        stroke = contrast > cutoff
        if .28 <= stroke.mean() <= .88 and np.count_nonzero(stroke[1:] != stroke[:-1]) >= 4:
            sides += 1
    return sides >= 3


def analyze_frame(image: Image.Image, board_rect=None, *, icons_dir=None):
    """Read outlines without guessing hidden rarity or the size of a dashed clue.

    board_rect is (left, top, right, bottom), in physical image pixels. Empty cells
    have no entries. col/row are zero-based, w/h are in cells, box is in pixels.
    """
    rgb = np.asarray(image.convert("RGB"))
    h, w = rgb.shape[:2]
    empty = {"board": None, "items": [], "message": "未识别到 12×10 棋盘，请切到拍卖盘面或框选棋盘。"}
    if min(w, h) < 100:
        return empty
    if board_rect is None:
        box = _find_board(rgb)
    else:
        x, y, ex, ey = (round(float(v)) for v in board_rect)
        if not (0 <= x < ex <= w and 0 <= y < ey <= h and ex - x >= 12 * 8 and ey - y >= 10 * 8):
            return {**empty, "message": "棋盘框超出截图或尺寸太小，请重新框选完整的 12×10 格。"}
        if not 1.08 < (ex - x) / (ey - y) < 1.32:
            return {**empty, "message": "棋盘比例与 12×10 格不符，请沿外框重新框选。"}
        box = (x, y, ex, ey)
        dark, depth = _grid_score(rgb, box)
        if dark < .4 or depth < .16:
            return {**empty, "message": "校准区域内未看到清晰的棋盘格线。"}
    if box is None:
        return empty
    x, y, ex, ey = box
    sx, sy = (ex - x) / COLS, (ey - y) / ROWS
    norm = _sample_board(rgb, box)
    hsv = cv2.cvtColor(norm, cv2.COLOR_RGB2HSV)
    entries = []
    groups = list(_groups(hsv))
    occupied = {cell for group in groups for cell in group}
    for component in groups:
        cells = np.asarray(component)
        r, c = map(int, cells.min(axis=0))
        rows, cols = map(int, cells.max(axis=0) - (r, c) + 1)
        if (cols, rows) not in SHAPES:
            continue
        hollow = rows * cols != len(component)
        if hollow:
            # Dark artwork (e.g. the inside of 松烟釜) can look like empty
            # cells. Only retry a complete perimeter with unclaimed holes.
            missing = {(y, x) for y in range(r, r + rows)
                       for x in range(c, c + cols)}.difference(component)
            if (icons_dir is None or missing & occupied or
                    any(y in (r, r + rows - 1) or x in (c, c + cols - 1) for y, x in missing)):
                continue
        zone = hsv[r * CELL:(r + rows) * CELL, c * CELL:(c + cols) * CELL]
        rarity = _rarity(zone)
        kind, confidence = _classify_icon(zone)
        solid = _solid(zone)
        item_id = None
        if icons_dir is not None and kind is None and rarity is not None:
            crop = norm[r * CELL:(r + rows) * CELL, c * CELL:(c + cols) * CELL]
            art = match_art(crop, (cols, rows), rarity, Path(icons_dir))
            if art:
                item_id, kind, confidence = art
                solid = True
        # A rim, category glyph or ambiguous art is insufficient to fill gaps.
        if hollow and item_id is None:
            continue
        partial = not solid
        if partial and ((kind is None and rarity is None) or not _dashed(zone)):
            continue
        entries.append({"col": c, "row": r, "w": cols if solid else None, "h": rows if solid else None,
                        "kind": kind, "rarity": rarity, "item_id": item_id, "confidence": confidence,
                        "partial": partial, "box": (round(x + c * sx), round(y + r * sy),
                        round(x + (c + cols) * sx), round(y + (r + rows) * sy))})
    entries.sort(key=lambda item: (item["row"], item["col"]))
    if board_rect is None and not any(it["kind"] is not None or it["item_id"] is not None for it in entries):
        return {**empty, "message": "未找到可确认的类别图标或物品，等待轮廓显示。"}
    return {"board": box, "items": entries, "message": "已识别棋盘。" if entries else "当前棋盘暂无可辨认的轮廓。"}
