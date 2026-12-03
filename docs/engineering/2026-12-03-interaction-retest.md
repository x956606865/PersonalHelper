# 大表格与窄窗口交互复测 · 2026-12-03

在同一台 Apple M3 Ultra 上，用上次走查的两个 3,000 行 CSV 构造器、相同字段和视图配置重新创建数据。应用为 macOS arm64 打包版，Electron 44.9.0，Chromium 152.0.7977.167。每次使用独立的临时资料目录。性能测试使用 1280 × 820 窗口，窄窗验收使用 960 × 600。[上次走查](2026-12-03-interaction-audit.md)

## 点击到呈现

单位均为毫秒。使用 Chromium Event Timing，按 8 ms 粒度记录。每个方向改前 4 次，本版 30 次，包含第一轮。P95 取本版排序后的第 29 个值。

| 操作 | 改前中位数 | 本版中位数 | 本版 P95 | 本版范围 | 中位数降幅 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 普通网格 → 看板 | 512 | **40** | 56 | 32–56 | 92.2% |
| 普通网格 → 分组网格 | 512 | **56** | 56 | 32–56 | 89.1% |
| 看板 → 普通网格 | 144 | **56** | 56 | 40–56 | 61.1% |
| 分组网格 → 普通网格 | 184 | **56** | 56 | 40–56 | 69.6% |

同一批「按团队分组」数据，首屏看板由 3,000 张卡片减到 **10 张**，内容区后代元素由 66,009 个减到 241 个。分组网格由 3,000 行减到 **41 行**，元素由 69,092 个减到 998 个。看板按每张卡片实际高度排布，分组网格把组头、子组头和数据行放进同一个滚动窗口。工具栏和表头菜单直接复用投影里的层级信息。

第二份「三千行验收」数据独立复跑 6 轮。按上次的渲染帧指标，排除首轮后，从点击到目标看板内容可见的中位数由 **478.1 ms** 降到 **13.9 ms**。普通网格本次挂载 42 行，看板挂载 9 张卡片。[看板截图](evidence/interaction-retest-2026-12-03/board.png) · [分组网格截图](evidence/interaction-retest-2026-12-03/grouped.png)

## 窄窗口与动效

| 现场检查 | 改前 | 本版 |
| --- | --- | --- |
| 数据库连接表单的底部操作区 | 首屏仅露出 4 px | 32 px 完整可见。直连与 SSH 表单的字段区可独立滚动，定位最后一个字段时按钮位置相同 |
| 开启详情时网格的可视宽度 | 245 px | 496 px。窗口宽度不超过 1,100 px 时临时收起表格目录，关闭后恢复 |
| 选择、拖拽、折叠命中区 | 16 × 16、16 × 20、20 × 20 px | 均为 24 × 24 px；行高维持 38 px |
| 行详情、文档引用打开的关联原表 | 容器直接出现或消失 | 140 ms 的进出过渡；启用减少动态效果时入场缩为 1 ms，关闭直接完成 |
| 月视图切到日视图 | 日视图直接替换 | 日视图也使用已有的日历内容过渡，日期工具栏维持原位 |

[直连表单](evidence/interaction-retest-2026-12-03/narrow-connection.png) · [SSH 表单](evidence/interaction-retest-2026-12-03/narrow-ssh.png) · [窄窗抽屉](evidence/interaction-retest-2026-12-03/narrow-drawer.png) · [行首点击区](evidence/interaction-retest-2026-12-03/row-targets.png) · [文档内关联原表](evidence/interaction-retest-2026-12-03/linked-dialog.png)

## 回归与复跑

- 3,000 张卡片中拖放、撤销、直达最后一张、打开及关闭详情；分组网格折叠、展开、末行键盘定位，以及二级分组收放均已通过。[末组键盘焦点](evidence/interaction-retest-2026-12-03/grouped-end.png)
- 实测选择框边缘命中、行首折叠与展开、窄窗抽屉关闭后焦点归还；富文本长字段在抽屉中编辑、保存后，网格仍显示单行摘要。分页引用在阅读和编辑中各翻到末页 6 次，下方正文的纵向位移全部为 0 px。
- 类型检查、打包和 521 项契约测试通过。延迟对比对应本机上述固定样本和本地切换；主要压力看板的 3,000 行集中在同一栏。

在 macOS 仓库根目录依次运行。每组结果和截图写入环境变量指定的目录。[逐次结果](evidence/interaction-retest-2026-12-03/samples.json) · [E2E 脚本](../../scripts/interaction-audit.mjs)

```sh
npm run package
export AUDIT_VERIFY=1 AUDIT_OUTPUT=.cache/interaction-final
AUDIT_ROUNDS=30 node scripts/interaction-audit.mjs detail
AUDIT_ROUNDS=6 node scripts/interaction-audit.mjs scale
AUDIT_ROUNDS=6 node scripts/interaction-audit.mjs motion
AUDIT_ROUNDS=8 node scripts/interaction-audit.mjs editing
node scripts/tables-smoke.mjs --text-field-only
```
