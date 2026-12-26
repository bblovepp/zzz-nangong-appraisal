"""Start the desktop rich-room calculator."""
import os
from pathlib import Path
import subprocess
import sys
from tempfile import NamedTemporaryFile
import webbrowser


HTML_NAME = "富豪场通用估价计算器.html"


def calculator_page():
    if not getattr(sys, "frozen", False):
        folder = Path(__file__).resolve().parents[1]
        sys.path.insert(0, str(folder / "manual_calc"))
        from build_manual import write_html
        page = folder / "dist" / HTML_NAME
        write_html(page)
        return page
    portable = Path(sys.executable).resolve().with_name(HTML_NAME)
    bundled = Path(sys._MEIPASS) / HTML_NAME
    data = bundled.read_bytes()
    if portable.is_file() and portable.read_bytes() == data:
        return portable
    cache = Path(os.environ.get("LOCALAPPDATA", Path.home())) / "富豪场通用估价计算器"
    cache.mkdir(parents=True, exist_ok=True)
    page = cache / HTML_NAME
    if not page.is_file() or page.read_bytes() != data:
        with NamedTemporaryFile(dir=cache, delete=False) as stream:
            tmp = Path(stream.name)
            try:
                stream.write(data)
            except BaseException:
                stream.close()
                tmp.unlink(missing_ok=True)
                raise
        try:
            os.replace(tmp, page)
        finally:
            tmp.unlink(missing_ok=True)
    return page


def open_window(url):
    locations = [os.environ.get(key) for key in ("ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA")]
    for browser in ("Microsoft/Edge/Application/msedge.exe", "Google/Chrome/Application/chrome.exe"):
        path = next((Path(root) / browser for root in locations if root and (Path(root) / browser).is_file()), None)
        if path:
            try:
                subprocess.Popen([str(path), "--app=" + url], close_fds=True)
                return
            except OSError:
                continue
    if not webbrowser.open(url):
        raise OSError("无法打开默认浏览器。可以直接双击同目录的「" + HTML_NAME + "」。")


def open_calculator():
    from mean_server import MeanServer
    with MeanServer(calculator_page().read_bytes()) as server:
        open_window(server.url)
        server.serve_windows()


def main():
    try:
        open_calculator()
    except (OSError, ValueError) as error:
        from tkinter import messagebox
        messagebox.showerror("估价计算器", str(error))


if __name__ == "__main__":
    main()
