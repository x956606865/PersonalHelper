# ai-wiki 索引

AI 协作用的项目知识库，补充而不替代 `docs/`（需求在 `docs/modules/`，工程交付在 `docs/engineering/`）。内容可能滞后，以代码为准。

[RSS 阅读模块](../docs/modules/rss.md) · [打包版验收](../docs/plans/2026-11-27-rss-reader.md)

[产品官网与 macOS 发布](../docs/engineering/product-site-release.md) · 官网目录、安装包制作与公开发布验收。

[本地服务管理](../docs/modules/services.md) · 项目后台服务、故障通知、自动重启、SSH 私钥权限预检熔断（[修复说明](../docs/engineering/service-ssh-key-permission-fix.md)）与桌面验收。

[项目 MCP 客户端配置](../docs/modules/projects.md#项目-mcp-与归档) · 支持的编辑器、配置文件位置和仓库隔离验收。

## 文件清单

| 文件 | 用途 | 何时更新 |
|---|---|---|
| [project-structure.md](project-structure.md) | 目录结构、关键入口、窗口与 IPC 约定 | 新增模块、入口或改变窗口 / IPC 结构时 |
| [project-capabilities.md](project-capabilities.md) | 能力清单与模块、需求文档映射 | 新增或下线能力时 |
| [deploy-and-config.md](deploy-and-config.md) | 本地运行、数据目录、常用命令及授权要求 | 命令、数据目录或环境变量变化时 |
| [external-apis.md](external-apis.md) | 第三方库 / 服务要点与已查证文档链接 | 引入新库、升级 Electron 或查证新 API 时 |
| [conventions.md](conventions.md) | 业务约束、跨进程接口写法、常见坑 | 发现新的约束或踩坑时 |
| [ddl/README.md](ddl/README.md) | 需用户执行的数据库变更建议 | 提出 schema 变更建议时 |
| [feature/README.md](feature/README.md) | feature 总结目录说明 | 用户要求记录 feature 总结时 |
| [fix/README.md](fix/README.md) | bug 起因与处理目录说明 | 用户要求记录 bug 处理时 |
| [workstreams/WORKSTREAMS.md](workstreams/WORKSTREAMS.md) | 所有 workstream 的索引 | 新建、完成或归档 workstream 时 |
| [workstreams/ACTIVE_WORKSTREAM.md](workstreams/ACTIVE_WORKSTREAM.md) | 当前 workstream 指针 | 切换 workstream 时 |
| [workstreams/active/FTR-2026-12-01-project-workspace/IMPLEMENTATION_PLAN.md](workstreams/active/FTR-2026-12-01-project-workspace/IMPLEMENTATION_PLAN.md) | 项目组与项目视角工作空间实施计划（M1 项目组契约与存储，M2 双视角主导航与切换器，M3 概览/任务/文档/Git/服务/env 跨子项目聚合，M4 接口/数据库/表格联动与独立保活终端，M5 打包与截图验收） | 每阶段开始 / 完成、计划调整时（同时追加 Decision Log） |
| [workstreams/active/FTR-2026-12-01-project-workspace/WALKTHROUGH.md](workstreams/active/FTR-2026-12-01-project-workspace/WALKTHROUGH.md) | 项目组与项目视角工作空间 M1–M5 完成说明：双视角架构、多项目聚合与终端 `scope` 保活、518 项单测与打包版 11 张截图验收记录及回滚说明 | 归档前补充或修正验证结果时 |
| [workstreams/active/FTR-2026-12-01-project-workspace/BUGFIX_sidebar_badge_overflow.md](workstreams/active/FTR-2026-12-01-project-workspace/BUGFIX_sidebar_badge_overflow.md) | 项目视角 env/服务侧栏目标按钮子项目徽章横向溢出的根因分析（`align-items: flex-start` 交叉轴无上限扩展）、折行与弹性截断修复思路及几何边界回归验证 | 调整工作空间分栏列表或子项目徽章样式时 |
| [workstreams/active/FTR-2026-12-01-project-workspace/NOTES.md](workstreams/active/FTR-2026-12-01-project-workspace/NOTES.md) | 项目组与双视角工作空间已核对代码事实（单实例终端 `scope` 保活、CSP 禁内联样式、禁单边色条与 Context7 Zod 4 / React 19 查证记录） | 实施中发现新的相关事实时 |
| [workstreams/active/FTR-2026-11-30-terminal-git-and-ssh-speed/IMPLEMENTATION_PLAN.md](workstreams/active/FTR-2026-11-30-terminal-git-and-ssh-speed/IMPLEMENTATION_PLAN.md) | 终端轻量 Git 版本回退面板与 SSH 运维工具提速实施计划（M1–M5 功能与长连接提速，M6 代码审查 22 项问题全量修复） | 每阶段开始 / 完成、计划调整时（同时追加 Decision Log） |
| [workstreams/active/FTR-2026-11-30-terminal-git-and-ssh-speed/WALKTHROUGH.md](workstreams/active/FTR-2026-11-30-terminal-git-and-ssh-speed/WALKTHROUGH.md) | 终端轻量 Git 版本回退面板与 SSH 运维工具提速 M1–M4 完成说明：PM2/Nginx 缓存与单趟合并、纯 bash Git 指向探测与 Stash 防冲突吐回、测试与 6 张打包版截图验收记录 | 归档前补充或修正验证结果时 |
| [workstreams/active/FTR-2026-11-30-terminal-git-and-ssh-speed/REVIEW_FIX_c44b9c9.md](workstreams/active/FTR-2026-11-30-terminal-git-and-ssh-speed/REVIEW_FIX_c44b9c9.md) | `ca2b482..c44b9c9` 代码审查 22 项问题（终端 Git/SSH 8 项 + 多级表格数据与交互 14 项）的产生原因、修复方式与打包版 E2E 验证说明 | 补充审查回归说明时 |
| [workstreams/active/FTR-2026-11-30-terminal-git-and-ssh-speed/NOTES.md](workstreams/active/FTR-2026-11-30-terminal-git-and-ssh-speed/NOTES.md) | Git Reflog/Stash 与 PM2 Context7 查证记录、`nvm.sh`/Nginx 慢因分析、纯 bash SSH 目录探测及 UI 约束笔记 | 实施中发现新的相关事实时 |
| [workstreams/active/FTR-2026-11-30-tables-v2/IMPLEMENTATION_PLAN.md](workstreams/active/FTR-2026-11-30-tables-v2/IMPLEMENTATION_PLAN.md) | 多层级表格二期增强实施计划（M1 撤销重做/删除保护/拖拽排序/选项管理，M2 CSV 导入与批量粘贴操作及模板，M3 看板粒度/评分列/进度条/轻量公式，M4 项目与待办联动及虚拟滚动） | 每阶段开始 / 完成、计划调整时（同时追加 Decision Log） |
| [workstreams/active/FTR-2026-11-30-tables-v2/WALKTHROUGH.md](workstreams/active/FTR-2026-11-30-tables-v2/WALKTHROUGH.md) | 多层级表格二期增强 M1–M4 完成说明：关键架构决策、模块改动清单、499 项单测与打包版全场景截图验收记录及回滚说明 | 归档前补充或修正验证结果时 |
| [workstreams/active/FTR-2026-11-30-tables-v2/BUGFIX_title_sort_invalid_uuid.md](workstreams/active/FTR-2026-11-30-tables-v2/BUGFIX_title_sort_invalid_uuid.md) | 多层级表格点击「标题 / 层级」列头抛出 `Invalid uuid` 的根因分析、统一 `buildColumnSortList` 修复思路与回归验证记录 | 调整视图排序契约或表头排序交互时 |
| [workstreams/active/FTR-2026-11-30-tables-v2/NOTES.md](workstreams/active/FTR-2026-11-30-tables-v2/NOTES.md) | Tables V2 Context7 拖放查证记录、禁单边色条拖拽落点规范与 CSP 约束 | 实施中发现新的相关事实时 |
| [workstreams/active/FTR-2026-11-30-tables/IMPLEMENTATION_PLAN.md](workstreams/active/FTR-2026-11-30-tables/IMPLEMENTATION_PLAN.md) | 多层级表格模块实施计划（M1 契约/列注册表/纯归约与投影引擎，M2 独立原子文件存储与 IPC，M3 模块化表格/看板/详情抽屉 UI，M4 打包与截图验收） | 每阶段开始 / 完成、计划调整时（同时追加 Decision Log） |
| [workstreams/active/FTR-2026-11-30-tables/WALKTHROUGH.md](workstreams/active/FTR-2026-11-30-tables/WALKTHROUGH.md) | 多层级表格模块 M1–M4 完成说明：四层解耦架构、改动范围、486 项单测与打包版 6 场景截图验收记录 | 归档前补充或修正验证结果时 |
| [workstreams/active/FTR-2026-11-30-tables/REVIEW_FIX_ca2b482.md](workstreams/active/FTR-2026-11-30-tables/REVIEW_FIX_ca2b482.md) | `dd40645..ca2b482` 代码评审 18 项问题（Git Stash 5 项 + 多层级表格 13 项）的触发原因、修复思路与验证说明 | 补充评审回归说明时 |
| [workstreams/active/FTR-2026-11-30-tables/NOTES.md](workstreams/active/FTR-2026-11-30-tables/NOTES.md) | 多层级表格模块防腐化分层、CSP 禁内联样式与禁单边色条约束记录 | 实施中发现新的相关事实时 |
| [workstreams/active/FTR-2026-11-28-git-workbench-v2/IMPLEMENTATION_PLAN.md](workstreams/active/FTR-2026-11-28-git-workbench-v2/IMPLEMENTATION_PLAN.md) | Git 工作台体验升级实施计划（M1 顶部 5 图标 Tab 同级主从布局/间距与 Hover 提示，M2 软件级本地忽略与冲突穿透，M3 词法 Token 流格式化差异过滤，M4 打包与截图验收） | 每阶段开始 / 完成、计划调整时（同时追加 Decision Log） |
| [workstreams/active/FTR-2026-11-28-git-workbench-v2/WALKTHROUGH.md](workstreams/active/FTR-2026-11-28-git-workbench-v2/WALKTHROUGH.md) | Git 工作台体验升级 M1–M4 完成说明：同级 5 图标 Tab 主从布局、全局图标 Hover 提示、软件级本地忽略与冲突穿透、词法 Token 流格式降噪及 10 张 V2 截图验收记录 | 归档前补充或修正验证结果时 |
| [workstreams/active/FTR-2026-11-28-git-workbench-v2/NOTES.md](workstreams/active/FTR-2026-11-28-git-workbench-v2/NOTES.md) | Git 工作台 V2 已核对的代码事实（`icon-button-hints.ts` 互斥根因、间距根因、`json-file.ts` 规范与 `diffArrays` Context7 查证） | 实施中发现新的相关事实时 |
| [workstreams/active/FTR-2026-11-28-git-workbench/IMPLEMENTATION_PLAN.md](workstreams/active/FTR-2026-11-28-git-workbench/IMPLEMENTATION_PLAN.md) | VS Code 全体验 Git 源代码管理工作台与三路冲突解决器实施计划（M1 变更树 List/Tree 与提交/Amend，M2 行内/并排 Diff 与语法着色，M3 Hunk 与多选行局部暂存，M4 三路冲突解决器，M5 Stash 预览/分支管理/提交与单文件 Timeline，M6 打包与 10 场景截图验收） | 每阶段开始 / 完成、计划调整时（同时追加 Decision Log） |
| [workstreams/active/FTR-2026-11-28-git-workbench/WALKTHROUGH.md](workstreams/active/FTR-2026-11-28-git-workbench/WALKTHROUGH.md) | Git 源代码管理工作台与三路冲突解决器 M1–M6 完成说明：关键决策、改动范围、自动化门禁与 10 张打包版截图验收记录及回滚说明 | 归档前补充或修正验证结果时 |
| [workstreams/active/FTR-2026-11-28-git-workbench/NOTES.md](workstreams/active/FTR-2026-11-28-git-workbench/NOTES.md) | Git 工作台架构事实与实现技术细则（Worker/Main 职责、CSP 禁内联样式、禁单边色条配色、空仓/二进制/局部行补丁算法与 jsdiff 9.0.0 查证） | 实施中发现新的相关事实时 |
| [workstreams/active/FTR-2026-11-28-rss-experience/IMPLEMENTATION_PLAN.md](workstreams/active/FTR-2026-11-28-rss-experience/IMPLEMENTATION_PLAN.md) | 通用 RSS 阅读器体验深化实施计划（M1 三栏分屏/侧栏右键与报错/列表摘要，M2 JSON Feed/主页发现/全文提取，M3 配图离线缓存/304 刷新/静音词） | 每阶段开始 / 完成、计划调整时（同时追加 Decision Log） |
| [workstreams/active/FTR-2026-11-28-rss-experience/WALKTHROUGH.md](workstreams/active/FTR-2026-11-28-rss-experience/WALKTHROUGH.md) | 通用 RSS 阅读器体验深化 M1–M3 完成说明：关键决策、改动范围、打包版 E2E 与 8 张界面截图验收记录及回滚说明 | 归档前补充或修正验证结果时 |
| [workstreams/active/FTR-2026-11-28-rss-experience/NOTES.md](workstreams/active/FTR-2026-11-28-rss-experience/NOTES.md) | RSS 体验深化已核对的代码事实（存储兼容、Popover 右键菜单、UI 禁忌与 Context7 查证记录） | 实施中发现新的相关事实时 |
| [workstreams/active/FTR-2026-11-27-rss-reader/IMPLEMENTATION_PLAN.md](workstreams/active/FTR-2026-11-27-rss-reader/IMPLEMENTATION_PLAN.md) | 通用 RSS 阅读器增强实施计划（M1 订阅管理/OPML/自动刷新/搜索收藏/重定向防护，M2 富文本与配图阅读） | 每阶段开始 / 完成、计划调整时（同时追加 Decision Log） |
| [workstreams/active/FTR-2026-11-27-rss-reader/WALKTHROUGH.md](workstreams/active/FTR-2026-11-27-rss-reader/WALKTHROUGH.md) | 通用 RSS 阅读器增强 M1–M2 完成说明：关键决策、改动范围、自动化与打包版 E2E 验证记录及回滚说明 | 归档前补充或修正验证结果时 |
| [workstreams/active/FTR-2026-11-27-rss-reader/NOTES.md](workstreams/active/FTR-2026-11-27-rss-reader/NOTES.md) | RSS 阅读器增强已核对的代码事实（存储、CSP、smoke 测试边界与 Context7 查证记录） | 实施中发现新的相关事实时 |
| [workstreams/active/FTR-2026-10-23-project-dock/IMPLEMENTATION_PLAN.md](workstreams/active/FTR-2026-10-23-project-dock/IMPLEMENTATION_PLAN.md) | 项目边缘吸附面板实施计划（M1–M3） | 每阶段开始 / 完成、计划调整时（同时追加 Decision Log） |
| [workstreams/active/FTR-2026-10-23-project-dock/WALKTHROUGH.md](workstreams/active/FTR-2026-10-23-project-dock/WALKTHROUGH.md) | 项目边缘吸附面板完成说明：影响范围、回归风险、验证记录与回归自测清单 | 归档前补充或修正验证结果时 |
| [workstreams/active/FTR-2026-10-23-project-dock/NOTES.md](workstreams/active/FTR-2026-10-23-project-dock/NOTES.md) | 该 workstream 已核对的代码事实与笔记 | 实施中发现新的相关事实时 |
| [workstreams/active/FTR-2026-11-13-dashboard/IMPLEMENTATION_PLAN.md](workstreams/active/FTR-2026-11-13-dashboard/IMPLEMENTATION_PLAN.md) | 看板页实施计划（M1–M3）：卡片网格、布局存储、卡片注册表、需求条目草案 | 每阶段开始 / 完成、计划调整时（同时追加 Decision Log） |
| [workstreams/active/FTR-2026-11-13-dashboard/WALKTHROUGH.md](workstreams/active/FTR-2026-11-13-dashboard/WALKTHROUGH.md) | 看板页 M1–M4 完成说明：影响范围、回归风险、已执行验证与建议自测 | 每阶段完成或补充验证结果时 |
| [workstreams/active/FTR-2026-11-13-dashboard/NOTES.md](workstreams/active/FTR-2026-11-13-dashboard/NOTES.md) | 看板 workstream 已核对的可复用组件与约束 | 实施中发现新的相关事实时 |
| [mini-plans/MINI-2026-10-23-packaged-launch.md](mini-plans/MINI-2026-10-23-packaged-launch.md) | 打包版双击没反应的根因、修复（ad-hoc 签名、activate 唤起主窗口）与自测清单 | 打包或启动行为再调整时 |
| [mini-plans/MINI-2026-10-23-env-applied-state.md](mini-plans/MINI-2026-10-23-env-applied-state.md) | env 当前应用配置的记录方式（userData/env-applied.json）、显示规则与自测清单 | 调整 env 应用状态或记录方式时 |
| [mini-plans/MINI-2026-10-24-service-background-env.md](mini-plans/MINI-2026-10-24-service-background-env.md) | 服务页优化：后台服务、服务环境变量、非交互执行消除 zsh 报错、日志渲染与上限、运行目录默认项目目录（schema 17） | 调整服务执行方式、后台服务或服务环境时 |
| [mini-plans/MINI-2026-10-24-service-log-readability.md](mini-plans/MINI-2026-10-24-service-log-readability.md) | 服务日志可读性：ANSI 颜色（anser）、按级别筛选、JSON 行折叠 | 调整日志视图的解析或显示时 |
| [mini-plans/MINI-2026-10-24-project-links.md](mini-plans/MINI-2026-10-24-project-links.md) | 项目的链接与信息（schema 18、`projects.getLinks/setLinks`）、边缘面板分“待办 / 服务 / 链接”标签 | 调整项目链接或边缘面板卡片结构时 |
| [mini-plans/MINI-2026-10-24-project-tabs.md](mini-plans/MINI-2026-10-24-project-tabs.md) | 项目页标签栏改为带图标的分段胶囊（`.page-tabs`），去掉标题下的说明文字 | 调整项目页标题区或标签栏时 |
| [mini-plans/MINI-2026-11-14-product-name-icon.md](mini-plans/MINI-2026-11-14-product-name-icon.md) | 显示名称改为“Rei 工作台”（内部标识与数据目录不变）、应用图标的来源与生成方式、打包脚本的相应改动（PLATFORM-R18） | 再次改名、换图标或调整打包命名时 |
| [mini-plans/MINI-2026-11-13-project-switcher-overview.md](mini-plans/MINI-2026-11-13-project-switcher-overview.md) | 项目详情页的项目侧栏（切换时保留当前标签，标签进路由）与“全部项目”卡片上的服务 / env 状态总览（PROJECT-R43、R44） | 调整项目间切换、项目页路由或总览卡片时 |
| [mini-plans/MINI-2026-11-29-git-stash-sync-check.md](mini-plans/MINI-2026-11-29-git-stash-sync-check.md) | Git Stash 三路同步状态检测、一键清理已一致 Stash、文件级差异过滤与「对比当前 / 原始暂存」双视角预览（GIT-R38） | 调整 Stash 同步判定、对比视角或批量清理逻辑时 |
| [mini-plans/MINI-2026-12-01-git-ai-commit-message.md](mini-plans/MINI-2026-12-01-git-ai-commit-message.md) | Git 工作台 AI 生成英文提交说明（暂存区门禁、两层 Diff 分级压缩、内置 AI 多通道复用、流式回填与草稿还原） | 调整 Git 提交说明 AI 生成逻辑或交互时 |
| [workstreams/archive/2026/FTR-2026-10-23-dida-import/IMPLEMENTATION_PLAN.md](workstreams/archive/2026/FTR-2026-10-23-dida-import/IMPLEMENTATION_PLAN.md) | 滴答清单单向导入实施计划（M1 公历导入、M2 农历重复） | 每阶段开始 / 完成、计划调整时（同时追加 Decision Log） |
| [workstreams/archive/2026/FTR-2026-10-23-dida-import/WALKTHROUGH.md](workstreams/archive/2026/FTR-2026-10-23-dida-import/WALKTHROUGH.md) | 滴答清单导入完成说明：影响范围、回归风险、验证记录、已知限制与自测清单 | 归档前补充或修正验证结果时 |
| [workstreams/archive/2026/FTR-2026-10-23-dida-import/NOTES.md](workstreams/archive/2026/FTR-2026-10-23-dida-import/NOTES.md) | 滴答 Open API 实测要点与相关代码事实 | 实施中发现新的相关事实时 |

## 维护规则

- 开发前先读本索引和与任务相关的页面。
- 以下情况必须更新 ai-wiki：新增或改变跨进程接口 / 窗口结构；新增第三方库或查证了新的外部 API；发现会反复踩的约束；workstream 阶段进度变化。
- 新增或删除 ai-wiki 下的 Markdown 文件时，同步更新本索引。
