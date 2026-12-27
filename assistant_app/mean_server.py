"""Local HTTP bridge between the desktop calculator and Windows screenshot OCR."""
from base64 import b64encode
from contextlib import closing
from decimal import Decimal, InvalidOperation
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from hashlib import blake2s
from io import BytesIO
import json
import os
from pathlib import Path
import secrets
import sqlite3
from threading import BoundedSemaphore, Event, Lock
import time

from PIL import Image, ImageOps, UnidentifiedImageError
from settlement_store import Settlements


MAX_IMAGE_BYTES = 32 * 1024 * 1024
MAX_PIXELS = 40_000_000


def recent_messages(*groups):
    recent = {}
    for group in groups:
        for clue in group:
            if "mode" in clue:
                value = Decimal(clue["value"])
                if clue["unit"] == "wan":
                    value *= 10000
                key = (clue["mode"], value, clue["precision"], clue["quality"], clue["category"], clue["shape"])
            else:
                key = clue["text"]
            recent.setdefault(key, clue)
            if len(recent) == 3:
                return list(recent.values())
    return list(recent.values())


class MeanHistory:
    def __init__(self):
        directory = Path(os.environ.get("LOCALAPPDATA", Path.home())) / "富豪场通用估价计算器"
        self.path = directory / "ocr-history.sqlite3"
        self.lock = Lock()
        self.cached = []
        self.pending = []

    def read(self, additions=()):
        with self.lock:
            self.pending = recent_messages(additions, self.pending)
            try:
                if not self.pending and not self.path.is_file():
                    return []
                self.path.parent.mkdir(parents=True, exist_ok=True)
                with closing(sqlite3.connect(self.path, timeout=2)) as db, db:
                    if self.pending:
                        # Serialize the read/merge/write even across separately launched calculators.
                        db.execute("BEGIN IMMEDIATE")
                        db.execute("CREATE TABLE IF NOT EXISTS history (id INTEGER PRIMARY KEY, entries TEXT NOT NULL)")
                    row = db.execute("SELECT entries FROM history WHERE id = 1").fetchone()
                    try:
                        saved = recent_messages(json.loads(row[0])) if row else []
                    except (ValueError, KeyError, TypeError, InvalidOperation):
                        saved = []
                    merged = recent_messages(self.pending, saved)
                    if self.pending:
                        db.execute("INSERT OR REPLACE INTO history VALUES (1, ?)",
                                   (json.dumps(merged, ensure_ascii=False),))
                self.cached = merged
                self.pending = []
            except (OSError, sqlite3.Error, ValueError):
                self.cached = recent_messages(self.pending, self.cached)
            return self.cached

    def record(self, result):
        additions = list(result["candidates"])
        latest = result.get("latestIndex")
        if isinstance(latest, int) and 0 < latest < len(additions):
            additions.insert(0, additions.pop(latest))
        if not additions and result.get("recognizedInfo") and result.get("message"):
            additions.append({"text": result["message"]})
        return self.read(additions)

    def clear(self):
        with self.lock:
            if self.path.is_file():
                with closing(sqlite3.connect(self.path, timeout=2)) as db, db:
                    db.execute("DELETE FROM history WHERE id=1")
            self.cached = []
            self.pending = []


def record_signature(frame):
    """Match the active yellow 记录 tab and dark list. Ignore the timer, board and portraits."""
    w, h = frame.size
    def crop(l, t, r, b):
        return frame.crop((round(l*w), round(t*h), round(r*w), round(b*h)))

    tab = crop(.54, .04, .66, .08).resize((30, 8))
    if sum(r > 135 and g > 140 and b < 95 for r,g,b in
           (tab.getpixel((x, y)) for y in range(tab.height) for x in range(tab.width))) < 100:
        return None
    body = crop(.582, .15, .945, .91).convert("L")
    small = body.resize((75, 90))
    if sum(small.histogram()[:100]) < 75*90*.65:
        return None
    letters = body.point(lambda p: 255 if p > 135 else 0)
    return blake2s(letters.resize((360, 420)).tobytes(), digest_size=12).hexdigest()


def open_screenshot(body):
    with Image.open(BytesIO(body), formats=("PNG", "JPEG", "WEBP", "BMP")) as source:
        if source.width * source.height > MAX_PIXELS:
            raise ValueError("截图尺寸过大，请截取线索区域。")
        return ImageOps.exif_transpose(source).convert("RGB")


def capture_for_mean():
    from game_capture import GameNotVisibleError, capture_game
    try:
        return capture_game()
    except GameNotVisibleError:
        # Leave time to switch back when the calculator covers the game on one monitor.
        time.sleep(3)
        return capture_game()


def capture_preview(frame):
    preview = frame.copy()
    preview.thumbnail((1600, 900), Image.Resampling.LANCZOS)
    with BytesIO() as buf:
        preview.convert("RGB").save(buf, format="JPEG", quality=82)
        return "data:image/jpeg;base64," + b64encode(buf.getvalue()).decode("ascii")


class MeanServer(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, page):
        super().__init__(("127.0.0.1", 0), MeanHandler)
        self.page = page
        self.prefix = "/" + secrets.token_urlsafe(24) + "/"
        self.origin = "http://127.0.0.1:" + str(self.server_port)
        self.url = self.origin + self.prefix
        self.ocr_slot = BoundedSemaphore(1)
        self.history = MeanHistory()
        self.settlements = Settlements()
        self.closed = Event()
        self.last_seen = time.monotonic()
        self.had_window = False
        self.last_failed_capture = None
        self.watch_signature = None
        self.watch_board = None
        self.timeout = 1

    def keep_failed_capture(self, frame):
        route = "ocr/frame/" + secrets.token_urlsafe(12) + ".png"
        self.last_failed_capture = (route, frame.copy())
        return route

    def serve_windows(self):
        while time.monotonic() - self.last_seen < (30 if self.had_window else 90):
            self.handle_request()

    def server_close(self):
        self.closed.set()
        super().server_close()


class MeanHandler(BaseHTTPRequestHandler):
    def log_message(self, format, *args):
        pass

    def route(self):
        server = self.server
        if self.headers.get("Host") == server.origin.removeprefix("http://") and self.path.startswith(server.prefix):
            return self.path[len(server.prefix):]
        return None

    def reply(self, status, data, content_type):
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.end_headers()
        try:
            self.wfile.write(data)
        except ConnectionError:
            pass

    def json_reply(self, status, result):
        self.reply(status, json.dumps(result, ensure_ascii=False).encode(), "application/json; charset=utf-8")

    def problem(self, status, message):
        self.json_reply(status, {"candidates": [], "message": message})

    def do_GET(self):
        route = self.route()
        if route == "":
            self.server.last_seen = time.monotonic()
            self.reply(200, self.server.page, "text/html; charset=utf-8")
        elif route == "ocr/history":
            self.json_reply(200, {"history": self.server.history.read()})
        elif route == "results" or (route and route.startswith("results/photo/")):
            try:
                if route == "results":
                    self.json_reply(200, self.server.settlements.records())
                else:
                    data = self.server.settlements.image(route.split("/")[-1])
                    if data:
                        self.reply(200,data,"image/jpeg")
                    else:
                        self.problem(404,"未找到这盘的截图。")
            except (OSError,sqlite3.Error):
                self.problem(500,"本机结算记录暂时无法读取。")
        elif route and route.startswith("ocr/frame/"):
            capture = self.server.last_failed_capture
            if capture and capture[0] == route:
                with BytesIO() as buf:
                    capture[1].save(buf, format="PNG")
                    self.reply(200, buf.getvalue(), "image/png")
            else:
                self.problem(404, "这张截图已被替换，请打开最近一次识别的截图。")
        elif route == "session":
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.server.had_window = True
            try:
                while not self.server.closed.is_set():
                    self.wfile.write(b": open\n\n")
                    self.wfile.flush()
                    self.server.last_seen = time.monotonic()
                    self.server.closed.wait(5)
            except ConnectionError:
                pass
        else:
            self.problem(404, "页面不存在。")

    def do_POST(self):
        route = self.route()
        if route not in ("ocr/image", "ocr/capture", "ocr/watch", "ocr/clear", "results", "results/read"):
            self.problem(404, "识别入口不存在。")
            return
        if self.headers.get("Origin") != self.server.origin:
            self.problem(403, "请在桌面计算器中识别。")
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
        except ValueError:
            length = -1
        if not 0 <= length <= MAX_IMAGE_BYTES:
            self.problem(413, "请选择小于 32 MB 的截图，或截取线索区域。")
            return
        if route == "results":
            try:
                self.connection.settimeout(15)
                self.server.settlements.change(json.loads(self.rfile.read(length)))
                self.json_reply(200,{"saved":True})
            except ValueError as exc:
                self.problem(400,str(exc))
            except (OSError,sqlite3.Error):
                self.problem(500,"保存失败，请检查磁盘空间或稍后重试。")
            return
        if (route in ("ocr/image","results/read")) != bool(length):
            self.problem(400, "截图数据有误，请重新选择图片。")
            return
        if not self.server.ocr_slot.acquire(blocking=False):
            self.problem(429, "上一张截图正在识别，请稍后再试。")
            return
        self.server.last_seen = time.monotonic()
        try:
            if route == "ocr/clear":
                # A new round may start with the same shape and record text.
                self.server.watch_board = self.server.watch_signature = None
                self.server.last_failed_capture = None
                try:
                    self.server.history.clear()
                    self.json_reply(200, {"history": []})
                except sqlite3.Error:
                    self.problem(500, "本机最近三条记录清除失败，请重试。")
                return
            from mean_ocr import read_mean_clues, won_reveals
            watching = route == "ocr/watch"
            if route in ("ocr/capture", "ocr/watch"):
                from game_capture import CaptureError, capture_game
                try:
                    frame = capture_game() if watching else capture_for_mean()
                except CaptureError as exc:
                    self.problem(422, str(exc))
                    return
            else:
                self.connection.settimeout(15)
                try:
                    frame = open_screenshot(self.rfile.read(length))
                except (UnidentifiedImageError, OSError, Image.DecompressionBombError):
                    self.problem(422, "图片读取失败，请选择 PNG、JPEG、WebP 或 BMP 截图。")
                    return
            with frame:
                if route == "results/read":
                    from settlement import read_settlement
                    self.json_reply(200,read_settlement(frame))
                    return
                signature = record_signature(frame)
                from opening import read_board
                board = read_board(frame, signature is not None)
                # An awarded reveal can leave the board pixels unchanged.
                # Include it in watch deduplication even with the journal shut.
                if board and signature is None and (reveals := won_reveals(frame)):
                    board["revealed"] = reveals
                if watching and (signature is None or signature == self.server.watch_signature):
                    self.server.watch_signature = signature
                    if board and board != self.server.watch_board:
                        self.server.watch_board = board
                        self.json_reply(200, {"board":board, "candidates":[]})
                    else:
                        self.json_reply(200, {"skip": "same" if signature or board else "waiting"})
                    return
                result = read_mean_clues(frame)
                if board:
                    result["board"] = board
                if watching or route == "ocr/capture":
                    self.server.watch_signature = signature
                    if board:
                        self.server.watch_board = board
                result["history"] = self.server.history.record(result)
                latest_unread = "latestIndex" in result and result["latestIndex"] is None
                if not watching:
                    self.server.last_failed_capture = None
                if route in ("ocr/watch","ocr/capture") and (
                        (not result["candidates"] and not board and not result.get("facts")
                         and not result.get("revealed") and not result.get("identified")) or latest_unread):
                    result["message"] = f"已截取《绝区零》{frame.width}×{frame.height}。{result['message']}"
                    result["preview"] = capture_preview(frame)
                    result["original"] = self.server.keep_failed_capture(frame)
                self.json_reply(200, result)
        except ValueError as exc:
            self.problem(422, str(exc))
        except Exception:
            self.problem(500, "本机识别失败，请重试或改用裁切后的线索截图。")
        finally:
            self.server.ocr_slot.release()
