# 数据来源与第三方声明

本工具由玩家制作，与《绝区零》官方无隶属关系。游戏名称、角色名称、物品图标等素材的权利归各自权利人所有。

## 物品与样本

当前随附的是 2026 年 12 月 26 日整理的富豪场数据。下列来源用于物品核对和统计，应用内只保存计算所需的目录、图标、样本汇总和权重。各来源的样本范围不同，不能把盘数直接相加。

| 来源 | 在计算器中的用途 |
| --- | --- |
| [traveling-entropy / bidding-guestimate](https://github.com/traveling-entropy/bidding-guestimate) | 物品目录与图标来源，保留原项目 [MIT 许可声明](UPSTREAM-LICENSE)，Copyright (c) 2026 defa4lt |
| [Wuwang777 / zzz-auction](https://github.com/Wuwang777/zzz-auction/blob/04945b788c3d5988072a898c6a06b4e2a4917afc/assets/strategies/calc_exact/auction-data-3.4.json) | 核对 355 款物品的标价、尺寸、品质和品类 |
| [LLsetnow / ZZZ-Auction-Sim](https://github.com/LLsetnow/ZZZ-Auction-Sim/blob/2621458e60dea962b81f56ac6e91e303cb6f4a81/data/matches_dataset.json) | 393 盘富豪场的品质件数，合计 13,301 件 |
| [abradakabera-byte / zzz-auction-helper](https://github.com/abradakabera-byte/zzz-auction-helper/blob/71a1443adf969cf47899f11a521b2244ea7d7a29/data/my_vip_stats.json) | 82 盘的品质件数与占格，共 2,857 件。另核对[场次](https://github.com/abradakabera-byte/zzz-auction-helper/blob/71a1443adf969cf47899f11a521b2244ea7d7a29/data/bidking_meta.json)和[结算](https://github.com/abradakabera-byte/zzz-auction-helper/blob/71a1443adf969cf47899f11a521b2244ea7d7a29/data/history.json)。仅纳入棋盘校验通过、占格可行、各项合计一致且结算匹配的记录。未采用重建价格。 |
| [yyRobin1134 / auction-tycoon](https://github.com/yyRobin1134/auction-tycoon/blob/cdc3552d98c9d0f6ce62d969841e49d9e70dc3ba/auction_tycoon/item_priors.json) | 92 盘的分组频次统计。原项目采用 [GPL-3.0](https://github.com/yyRobin1134/auction-tycoon/blob/cdc3552d98c9d0f6ce62d969841e49d9e70dc3ba/LICENSE)，本项目据统计值重新计算权重 |
| [caop23 / ZenlessZoneZero-Auction](https://github.com/caop23/ZenlessZoneZero-Auction/blob/25e25d2ba9822370e34ce91cbfba825bdbcc3975/data/replays/valuation-samples.json) | 16 盘结算的品质与占格统计 |
| [TheTenth-THU / Auction-Lab](https://github.com/TheTenth-THU/Auction-Lab/blob/051c39dc7a15819766f663f1f523571b35c7224f/auction/valuation_samples.py) 和 [B 站对局回放](https://www.bilibili.com/video/BV1am1kzgEss/?t=520) | 4 盘结算及 3 盘回放的占格统计 |

## 统计方法

先用 475 盘计算不同品质在全部物品中的件数占比。再按品质、品类、宽、高和价格分组，取 92 盘样本中与目录匹配的 3,150 件，每组频次加 0.5，同组有多款时平分权重。筛选后按剩余权重重新归一化。计算细节见 [数据处理脚本](manual_calc/refresh_samples.py)。

平均占格来自 197 盘、6,824 件。这里纳入了两件方向与目录不同但面积一致的物品。汇总数据缺少统一的对局编号，跨来源可能有重复。个人确认计入的结算只会调整本机的占格均值。

## 软件组件

Windows 包使用 CPython、NumPy、Pillow、OpenCV 与 PyInstaller，相关许可文本随压缩包提供。安卓应用使用系统 WebView。上游许可与声明各自适用于对应的组件和材料。

## 新增统计数据的授权说明

MIT License

Copyright (c) 2026 abradakabera-byte

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
