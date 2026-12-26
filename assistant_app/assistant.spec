from pathlib import Path
import os
import sys
from PyInstaller.utils.hooks import copy_metadata

source = Path(SPECPATH)
catalog = source.parent
sys.path.insert(0, str(catalog / "manual_calc"))
from build_manual import HTML_NAME, write_html
manual_page = Path(workpath) / HTML_NAME
write_html(manual_page)
# The Windows venv launcher sometimes leaves Tcl looking next to the venv
# instead of the base interpreter. Point the build hook at the installed data.
tcl_root = Path(sys.base_prefix) / "tcl"
for env_name, directory in (("TCL_LIBRARY", "tcl8.6"), ("TK_LIBRARY", "tk8.6")):
    if (tcl_root / directory).is_dir():
        os.environ[env_name] = str(tcl_root / directory)
data = [(str(catalog / "catalog.json"), "."), (str(catalog / "UPSTREAM-LICENSE"), "."),
        (str(manual_page), "."), (str(catalog / "icons"), "icons"),
        (str(source / "type-icons.npy"), ".")]
for dist in ("numpy", "opencv-python-headless", "pillow"):
    data.extend(copy_metadata(dist))
a = Analysis([str(source / "run.py")], pathex=[str(source)], binaries=[], datas=data,
             hiddenimports=["art_match"], hookspath=[], runtime_hooks=[], excludes=["matplotlib", "scipy", "IPython"])
pyz = PYZ(a.pure)
exe = EXE(pyz, a.scripts, a.binaries, a.datas, [], name="富豪场通用估价计算器",
          icon=str(source / "assistant.ico"), console=False, upx=False, disable_windowed_traceback=False)
