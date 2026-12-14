"""Capture the visible ZZZ client area, without changing window focus."""

import ctypes
import ntpath
import os
from ctypes import wintypes

from PIL import ImageGrab


class CaptureError(RuntimeError):
    pass


class GameNotVisibleError(CaptureError):
    """The user can restore the current game view before the next capture."""


user32 = ctypes.WinDLL("user32", use_last_error=True)
kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
dwmapi = ctypes.WinDLL("dwmapi", use_last_error=True)
HWND = wintypes.HWND
RECT = wintypes.RECT
POINT = wintypes.POINT
_callback = ctypes.WINFUNCTYPE(wintypes.BOOL, HWND, wintypes.LPARAM)


def _api(lib, name, result, *args):
    fn = getattr(lib, name)
    fn.restype, fn.argtypes = result, args
    return fn


_enum = _api(user32, "EnumWindows", wintypes.BOOL, _callback, wintypes.LPARAM)
_visible = _api(user32, "IsWindowVisible", wintypes.BOOL, HWND)
_iconic = _api(user32, "IsIconic", wintypes.BOOL, HWND)
_owner_pid = _api(user32, "GetWindowThreadProcessId", wintypes.DWORD, HWND, ctypes.POINTER(wintypes.DWORD))
_ancestor = _api(user32, "GetAncestor", HWND, HWND, wintypes.UINT)
_client = _api(user32, "GetClientRect", wintypes.BOOL, HWND, ctypes.POINTER(RECT))
_to_screen = _api(user32, "ClientToScreen", wintypes.BOOL, HWND, ctypes.POINTER(POINT))
_window_rect = _api(user32, "GetWindowRect", wintypes.BOOL, HWND, ctypes.POINTER(RECT))
_title = _api(user32, "GetWindowTextW", ctypes.c_int, HWND, wintypes.LPWSTR, ctypes.c_int)
_attribute = _api(dwmapi, "DwmGetWindowAttribute", ctypes.c_long, HWND, wintypes.DWORD, ctypes.c_void_p, wintypes.DWORD)
_metrics = _api(user32, "GetSystemMetrics", ctypes.c_int, ctypes.c_int)
_open = _api(kernel32, "OpenProcess", wintypes.HANDLE, wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
_close = _api(kernel32, "CloseHandle", wintypes.BOOL, wintypes.HANDLE)
_image_name = _api(kernel32, "QueryFullProcessImageNameW", wintypes.BOOL, wintypes.HANDLE, wintypes.DWORD,
                   wintypes.LPWSTR, ctypes.POINTER(wintypes.DWORD))
GAME_EXES = {"zenlesszonezero.exe", "juequling.exe"}
_overlay_hwnd = None


def _owned_by_app(hwnd):
    pid = wintypes.DWORD()
    return bool(_owner_pid(hwnd, ctypes.byref(pid))) and pid.value == os.getpid()


def register_overlay(hwnd_or_none):
    """Register only the caller process's overlay. Tk's client handle maps to its outer HWND."""
    global _overlay_hwnd
    if hwnd_or_none is None:
        _overlay_hwnd = None
        return
    hwnd = int(hwnd_or_none)
    outer = _ancestor(hwnd, 2) if hwnd else None  # GA_ROOT
    if not outer or not _owned_by_app(hwnd) or not _owned_by_app(outer):
        raise ValueError("只能登记本助手自己的有效小窗句柄。")
    _overlay_hwnd = outer


def enable_dpi_awareness():
    """Call before creating Tk windows. Capture also sets physical pixels per worker thread."""
    try:
        fn = _api(user32, "SetProcessDpiAwarenessContext", wintypes.BOOL, ctypes.c_void_p)
        if fn(ctypes.c_void_p(-4)):
            return
    except AttributeError:
        pass
    user32.SetProcessDPIAware()


def _process_name(pid):
    # Only the executable name is queried, for identifying the game window.
    handle = _open(0x1000, False, pid)
    if not handle:
        return ""
    try:
        buf = ctypes.create_unicode_buffer(32768)
        size = wintypes.DWORD(len(buf))
        if _image_name(handle, 0, buf, ctypes.byref(size)):
            return ntpath.basename(buf.value).lower()
        return ""
    finally:
        _close(handle)


def _desktop_windows():
    ordered = []

    @_callback
    def collect(hwnd, _):
        if _visible(hwnd):
            ordered.append(hwnd)
        return True

    if not _enum(collect, 0):
        raise CaptureError("无法读取当前桌面的窗口。")
    return ordered


def _caption(hwnd):
    buf = ctypes.create_unicode_buffer(256)
    _title(hwnd, buf, len(buf))
    return buf.value


def _find_game(windows):
    names = {}
    minimized = False
    for i, hwnd in enumerate(windows):
        title = _caption(hwnd)
        if not title or not any(word in title.casefold() for word in ("绝区零", "絕區零", "zenless zone zero", "zenlesszonezero")):
            continue
        pid = wintypes.DWORD()
        _owner_pid(hwnd, ctypes.byref(pid))
        if pid.value not in names:
            names[pid.value] = _process_name(pid.value)
        if names[pid.value] not in GAME_EXES:
            continue
        if _iconic(hwnd):
            minimized = True
            continue
        return i, hwnd
    if minimized:
        raise GameNotVisibleError("游戏窗口已最小化，请恢复游戏窗口。")
    raise CaptureError("等待绝区零客户端。也可以导入完整游戏截图。")


def _client_box(hwnd):
    r = RECT()
    if not _client(hwnd, ctypes.byref(r)):
        raise CaptureError("游戏窗口暂时无法读取。")
    origin = POINT(0, 0)
    if not _to_screen(hwnd, ctypes.byref(origin)):
        raise CaptureError("游戏窗口位置暂时无法读取。")
    w, h = r.right - r.left, r.bottom - r.top
    if w < 320 or h < 180:
        raise CaptureError("游戏画面过小，请恢复窗口尺寸。")
    x, y = _metrics(76), _metrics(77)
    box = (origin.x, origin.y, origin.x + w, origin.y + h)
    if box[0] < x or box[1] < y or box[2] > x + _metrics(78) or box[3] > y + _metrics(79):
        raise CaptureError("请把整个游戏画面移到屏幕内。")
    return box


def _check_uncovered(windows, box, overlay):
    overlay_mask = None
    for hwnd in windows:
        if _iconic(hwnd):
            continue
        cloaked = wintypes.DWORD()
        if not _attribute(hwnd, 14, ctypes.byref(cloaked), ctypes.sizeof(cloaked)) and cloaked.value:
            continue
        r = RECT()
        if _attribute(hwnd, 9, ctypes.byref(r), ctypes.sizeof(r)) and not _window_rect(hwnd, ctypes.byref(r)):
            continue
        if hwnd == overlay and _owned_by_app(hwnd):
            # Include both DWM's visible outer bounds and Win32's wider window frame.
            outer = RECT()
            if _window_rect(hwnd, ctypes.byref(outer)):
                r = RECT(min(outer.left, r.left), min(outer.top, r.top),
                         max(outer.right, r.right), max(outer.bottom, r.bottom))
            left, top = max(r.left, box[0]), max(r.top, box[1])
            right, bottom = min(r.right, box[2]), min(r.bottom, box[3])
            if right > left and bottom > top:
                overlay_mask = left-box[0], top-box[1], right-box[0], bottom-box[1]
            continue
        w = min(r.right, box[2]) - max(r.left, box[0])
        h = min(r.bottom, box[3]) - max(r.top, box[1])
        if min(w, h) > 3:
            raise GameNotVisibleError("游戏画面被窗口遮挡，请切回游戏或把助手移到另一块屏幕。")
    return overlay_mask


def _capture():
    overlay = _overlay_hwnd
    windows = _desktop_windows()
    index, hwnd = _find_game(windows)
    box = _client_box(hwnd)
    before_mask = _check_uncovered(windows[:index], box, overlay)
    try:
        image = ImageGrab.grab(bbox=box, all_screens=True, include_layered_windows=True).convert("RGB")
    except OSError as exc:
        raise CaptureError("当前画面无法截取，可尝试无边框窗口模式。") from exc
    # Discard a frame if the user switches windows or moves the client while grabbing.
    after = _desktop_windows()
    if hwnd not in after or _iconic(hwnd) or box != _client_box(hwnd):
        raise GameNotVisibleError("游戏窗口正在切换，等待下一帧。")
    if overlay != _overlay_hwnd:
        raise GameNotVisibleError("助手小窗正在切换，等待下一帧。")
    after_mask = _check_uncovered(after[:after.index(hwnd)], box, overlay)
    for mask in (before_mask, after_mask):
        if mask:
            image.paste((0, 0, 0), mask)
    if image.resize((32, 18)).convert("L").getextrema()[1] < 8:
        raise CaptureError("截取到黑屏，等待游戏加载；全屏模式下可切换为无边框窗口。")
    image.info["screen_box"] = box
    return image


def capture_game():
    """Read ordinary screen pixels from the visible game client. Returns a PIL RGB image."""
    try:
        dpi = _api(user32, "SetThreadDpiAwarenessContext", ctypes.c_void_p, ctypes.c_void_p)
    except AttributeError:
        return _capture()
    previous = dpi(ctypes.c_void_p(-4))
    try:
        return _capture()
    finally:
        if previous:
            dpi(previous)
