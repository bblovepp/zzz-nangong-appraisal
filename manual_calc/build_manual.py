"""Build the calculator page with embedded prices and item art."""
import argparse
import json
import os
from pathlib import Path
import sys
from tempfile import NamedTemporaryFile

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(ROOT))
from build import assemble, read_json

HTML_NAME = "富豪场通用估价计算器.html"


def render(*, desktop_ocr=True):
    catalog = read_json(ROOT / "catalog.json")
    packed, _ = assemble(read_json(ROOT / "neon-matches.json"))
    icons = {}
    for item, named in zip(catalog, packed, strict=True):
        item["name"] = named[6].replace("\u200b", "").strip()
        icons[item["id"]] = named[7]
    payload = dict(catalog=catalog, config=read_json(HERE / "rich-data.json"), icons=icons)
    slots = {"__DATA__": json.dumps(payload, ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c"),
             "__LICENSE__": (ROOT / "UPSTREAM-LICENSE").read_text(encoding="utf-8")}
    for key, filename in (("CSS", "style.css"), ("ENGINE", "engine.js"),
                          ("MEAN_OCR", "mean_ocr.js"), ("OPENING", "opening.js"),
                          ("ROUND", "round.js"), ("COMBINATIONS", "combinations.js"),
                          ("MEANS", "means.js"), ("SETTLEMENTS", "settlements.js"),
                          ("CATALOG", "catalog.js"), ("SHELL", "shell.js")):
        slots["__" + key + "__"] = ((HERE / filename).read_text(encoding="utf-8")
                                     if desktop_ocr or key not in ("MEAN_OCR", "ROUND", "OPENING") else "")
    html = (HERE / "index.html").read_text(encoding="utf-8")
    if not desktop_ocr:
        slots["__CSS__"] += "\n" + (ROOT / "android" / "mobile.css").read_text(encoding="utf-8")
        # Android offers manual calculations only. Keep the tab readable on narrow screens.
        html = html.replace("实时估价与反推", "均价反推")
        # The Android host routes taps on source links to the system browser.
        html = html.replace(' target="_blank"', '')
    for marker, value in slots.items():
        if html.count(marker) != 1:
            raise ValueError(f"找不到唯一的模板位置 {marker}")
        html = html.replace(marker, value)
    return html.encode("utf-8")


def write_html(destination, *, desktop_ocr=True):
    data = render(desktop_ocr=desktop_ocr)
    destination.parent.mkdir(parents=True, exist_ok=True)
    if destination.is_file() and destination.read_bytes() == data:
        return
    with NamedTemporaryFile(dir=destination.parent, delete=False) as stream:
        temp = Path(stream.name)
        try:
            stream.write(data)
        except BaseException:
            stream.close()
            temp.unlink(missing_ok=True)
            raise
    try:
        os.replace(temp, destination)
    finally:
        temp.unlink(missing_ok=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--android", action="store_true", help="生成安卓应用内的手算页面")
    parser.add_argument("output", nargs="?", type=Path)
    args = parser.parse_args()
    if args.android and args.output is None:
        parser.error("请指定安卓 index.html 的输出路径")
    write_html(args.output or ROOT / "dist" / HTML_NAME, desktop_ocr=not args.android)
