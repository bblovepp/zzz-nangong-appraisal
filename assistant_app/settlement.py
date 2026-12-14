"""Read the revealed settlement grid. No game process or input automation."""
import re
import unicodedata

import cv2
import numpy as np
from PIL import Image, ImageOps

from clues import recognize_frames
from vision import SHAPES, _grid_score, _rarity, _sample_board, _snap_board


def _board(rgb):
    h, w = rgb.shape[:2]
    if min(h, w) < 180:
        return None
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    scale = min(w / 1280, h / 720)
    # The 12x10 grid on the results dialog is right of centre, smaller than
    # the live auction grid. Don't mistake the dimmed grid behind it for a result.
    candidates = [(w/2 - 50*scale, h/2 - 167*scale, 34.34*scale)]
    if abs(w/h - 1.2) < .05:
        candidates.append((0, 0, w/12))
    for box in candidates:
        rect = _snap_board(gray, box)
        if rect:
            dark, contrast = _grid_score(rgb,rect)
            if dark >= .32 and contrast >= .28:
                return rect
    return None


def _seam(gray, r, c):
    """Check continuity along the dark seam, including thin compressed borders."""
    x = 100 * (c+1)
    band = gray[100*r+10:100*r+90,x-18:x+19]
    lines = band[:,11:26]
    middle = lines[:,np.argmin(lines.mean(axis=0))]
    sides = np.maximum(band[:,:7].mean(axis=1), band[:,-7:].mean(axis=1))
    return middle.mean() < 120 and middle.std() < 17 and (sides - middle).mean() > 10


def _quality(zone):
    grade = _rarity(zone)
    if grade is not None:
        return grade
    # A large foreground graphic can cover the middle of the rim. The four
    # corners generally retain more of the background colour.
    corners = np.concatenate([view[7:19,7:19].reshape(-1,3)
                              for view in (zone,zone[::-1],zone[:,::-1],zone[::-1,::-1])])
    hue = corners[(corners[:,1] > 60) & (corners[:,2] > 45),0]
    if len(hue) < 150:
        return None
    votes = np.bincount(np.select([(hue<12)|(hue>170),hue<40,hue<96,hue<126],
                                  [0,1,4,3],default=2),minlength=5)
    return int(votes.argmax()) if votes.max() > .60 * len(hue) else None


def _rectangle(cells):
    r,c = map(int,np.min(cells,axis=0))
    h,w = map(int,np.max(cells,axis=0) - (r,c) + 1)
    return c,r,w,h


def _pieces(norm):
    gray = cv2.cvtColor(norm, cv2.COLOR_RGB2GRAY)
    hsv = cv2.cvtColor(norm, cv2.COLOR_RGB2HSV)
    cells = hsv.reshape(10,100,12,100,3)[:,10:90:3,:,10:90:3,:]
    filled = (cells[...,2] > 55) & (cells[...,1] > 50)
    nodes = {tuple(map(int,p)) for p in np.argwhere(filled.mean(axis=(1,3)) > .12)}
    edges = {p:[] for p in nodes}
    for r,c in nodes:
        for point,plane,row,col in [((r,c+1),gray,r,c), ((r+1,c),gray.T,c,r)]:
            if point in nodes and not _seam(plane,row,col):
                edges[r,c].append(point)
                edges[point].append((r,c))
    while nodes:
        todo, part = [nodes.pop()], []
        while todo:
            p = todo.pop()
            part.append(p)
            for other in edges[p]:
                if other in nodes:
                    nodes.remove(other)
                    todo.append(other)
        c,r,w,h = _rectangle(part)
        grade = None
        if (w,h) in SHAPES and w*h == len(part):
            grade = _quality(hsv[100*r:100*(r+h),100*c:100*(c+w)])
        elif w*h != len(part):
            # A price tooltip can hide one seam. Split off a neighbouring
            # one-cell item only when the remaining rectangle is unambiguous.
            splits = []
            for i,(y,x) in enumerate(part):
                a,b,u,v = _rectangle(part[:i]+part[i+1:])
                if (u,v) in SHAPES and u*v == len(part)-1:
                    big = _quality(hsv[100*b:100*(b+v),100*a:100*(a+u)])
                    small = _quality(hsv[100*y:100*(y+1),100*x:100*(x+1)])
                    if big is not None and small is not None:
                        splits.append(([a,b,u,v,big],[x,y,1,1,small]))
            if len(splits) == 1:
                yield from splits[0]
                continue
        yield [c,r,w,h,grade]


def _read_totals(image, rect):
    x,y,right,bottom = rect
    step = (right-x)/12
    if x < step*9.25:
        return {}
    views = []
    for start in (-9.12,-4.92):
        box = tuple(round(t) for t in (x+start*step,y+3.76*step,
                                       x+(start+3.98)*step,y+4.42*step))
        part = image.crop(box).resize((548,92), Image.Resampling.LANCZOS)
        views.extend([part, ImageOps.autocontrast(part.convert('L')).convert('RGB')])
    texts, _ = recognize_frames(views)
    result = {}
    for key,pair in zip(('value','cost'),[texts[:2],texts[2:]]):
        values = set()
        for text in pair:
            raw = re.sub(r'[\s,.]', '', unicodedata.normalize('NFKC',text))
            if re.fullmatch(r'\d{6,8}',raw) and int(raw) % 50 == 0:
                values.add(int(raw))
        if len(values) == 1:
            result[key] = values.pop()
    return result


def read_settlement(image):
    rgb = np.asarray(image.convert('RGB'))
    rect = _board(rgb)
    if not rect:
        raise ValueError('未找到结算页右侧的 12×10 棋盘。请导入完整结算截图，或对照图片手填。')
    pieces = sorted(_pieces(_sample_board(rgb,rect)), key=lambda p:(p[1],p[0]))
    counts = [[0,0] for _ in range(5)]
    unknown = 0
    for _,_,w,h,grade in pieces:
        if grade is None:
            unknown += 1
        else:
            counts[grade][0] += 1
            counts[grade][1] += w*h
    if sum(n for n,_ in counts) < 4 or unknown > len(pieces)/4:
        raise ValueError('没有读到已揭晓的藏品，请对照图片手填。')
    return dict(counts=counts, unknown=unknown, pieces=pieces,
                rect=[c/image.size[i%2] for i,c in enumerate(rect)], **_read_totals(image,rect))
