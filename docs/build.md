# 从源码运行和打包

在仓库根目录执行以下命令。离线网页只用 Python 标准库。Windows 版使用 Python 3.13 x64，打包和运行依赖列在 [requirements.txt](../requirements.txt)。测试使用 Node.js 24。

## 生成离线网页

```powershell
py -3.13 manual_calc/build_manual.py
```

双击生成的 `dist/富豪场通用估价计算器.html` 即可手动查价。页面内嵌图标、物品目录和权重，无需启动服务器。

## Windows 版

```powershell
py -3.13 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe assistant_app/run.py
```

需要识别中文线索时，请安装 Windows 简体中文 OCR 组件。启动后，浏览器连接本机 `127.0.0.1` 的临时端口。可在程序内选择手动识别、自动识别或导入截图。

```powershell
.\.venv\Scripts\python.exe -m PyInstaller --noconfirm assistant_app/assistant.spec
```

生成的 `dist/富豪场通用估价计算器.exe` 已内嵌页面。运行时会在当前用户的本地应用数据目录保存页面缓存、最近三条识别记录和确认保存的结算。

## 安卓版

在 Windows 上准备 JDK 17 或更新版本、Android SDK Platform 35 和 Build Tools 35.0.0。通过 `JAVA_HOME` 和 `ANDROID_HOME` 指定目录，也可以给脚本传入 `--jdk` 与 `--sdk`。

```powershell
py -3.13 android/build_android.py
```

输出为 `dist/富豪场通用估价计算器-安卓.apk`。脚本首次运行会在本机 `%LOCALAPPDATA%\NangongAppraisalSigning` 创建签名文件。请妥善保管，避免提交到仓库。自行构建的签名与发布版不同，不能直接覆盖安装发布版。安卓包沿用旧版应用标识，使用同一签名可升级原应用。

## 回归测试

```powershell
.\.venv\Scripts\python.exe -m unittest discover -s assistant_app
node --test manual_calc/round.test.cjs manual_calc/combinations.test.cjs manual_calc/opening.test.cjs manual_calc/universal.test.cjs
```

物品目录、图标和权重已经随仓库提供。只有需要复算公开样本时才运行 `py -3.13 manual_calc/refresh_samples.py`。脚本联网读取指定提交的数据，校验哈希后重新生成 `manual_calc/rich-data.json`。
