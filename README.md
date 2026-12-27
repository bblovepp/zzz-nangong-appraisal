# 绝区零 · 富豪场通用估价计算器

适用于全角色的 **12 × 10 富豪场**。Windows 版把已见物品和线索合在一张棋盘上，显示每条线索给估价带来的变化。三个版本都可以离线反推件数和货值、查询 355 款物品、记录结算。

## 下载 v2.0.0

| 下载 | 功能 | 怎么打开 |
| --- | --- | --- |
| [Windows 64 位](https://github.com/bblovepp/zzz-nangong-appraisal/releases/download/v2.0.0/zzz-nangong-windows.zip) | 自动识别棋盘和文字线索，也能导入或粘贴截图 | 解压后双击 `富豪场通用估价计算器.exe` |
| [离线网页](https://github.com/bblovepp/zzz-nangong-appraisal/releases/download/v2.0.0/zzz-nangong-offline.html) | 手动反推、按轮廓查价、记录结算 | 下载 HTML 后用浏览器打开 |
| [安卓 8.0 及以上](https://github.com/bblovepp/zzz-nangong-appraisal/releases/download/v2.0.0/zzz-nangong-android.apk) | 与离线网页相同，适合手机操作 | 下载安装 APK |

[版本说明](https://github.com/bblovepp/zzz-nangong-appraisal/releases/tag/v2.0.0) · [SHA-256 校验值](https://github.com/bblovepp/zzz-nangong-appraisal/releases/download/v2.0.0/SHA256SUMS.txt) · [南宫羽旧版 v1.7.0](https://github.com/bblovepp/zzz-nangong-appraisal/releases/tag/v1.7.0)

Windows 程序免安装，未做代码签名。识别文字需要 Windows 简体中文 OCR 组件。安卓包沿用旧版应用标识和签名，安装后会更新原应用。GitHub 自动列出的 Source code 压缩包供开发使用。

## 在 Windows 上试一局

1. 打开计算器，在「实时估价与反推」点 **开启自动识别**。让游戏完整显示棋盘，再打开「已有线索 → 记录」。也可以直接把截图粘贴到计算器。
2. 看右侧 **已知合计 = 已见物品 + 线索净增**。展开「六类小计」核对件数、金额和已齐品类的占格。点棋盘上的物品可逐件查看候选与价格。
3. 收到均价线索时，点「反推」查看与本局轮廓相符的组合。均价有多个解时，默认取最少可行件数，可以手动改选。示例组合不会再计入棋盘。
4. 换局点 **清空本局**，再开启识别。已保存的结算会保留。

## 读懂一局估价

下图使用示例数据。音像文件 4 件占 10 格，珠宝饰品 5 件占 12 格，两个品类的轮廓已齐，共占 **22 格**。棋盘已计入 6 件金，所以「S 金共 6 件」这条线索新增 **0 万**。

另有一条线索给出所有 6 格物品的单件均价为 129,500 原币。选 3 件时，这组共值 38.85 万。棋盘已估约 36.72 万，因此只补约 **2.13 万**。合计用未舍入的金额计算。

![Windows 示例棋盘、六类小计、红色物品明细与线索净增](docs/opening.png)

- **轮廓已齐**的品类保留已见货值，其他未知物品会排除已确定不可能的品类，再按剩余候选计算期望。只揭示了品类时会另外标明。
- **虚线**暂按物品左上角判断。结合边界、邻格和线索，只剩一种可行尺寸时用斜纹显示。点开可核对或忽略，后续揭晓的实物会替换推断。
- **已知合计**只覆盖已见信息。空白格不补价，交叉线索可能依赖样本估算，实际结算可能更高或更低。

## 数据与隐私

识别在本机完成。Windows 通用版单独保存最近三条识别记录，和南宫羽版共用本机已保存的结算。安卓与离线网页各自在本地保存记录。三个版本之间不自动同步。

物品目录于 2026 年 12 月 26 日核对。品质比例使用 475 盘样本，平均占格使用 197 盘，品类和价格频次使用 92 盘。样本有交集。此工具由玩家制作，与游戏官方无隶属关系。

[使用说明与计算示例](docs/guide.md) · [从源码运行和打包](docs/build.md) · [数据来源与第三方声明](THIRD_PARTY_NOTICES.md) · [上游许可](UPSTREAM-LICENSE)
