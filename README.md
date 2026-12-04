# reiPanel

[产品官网与界面导览](https://x956606865.github.io/PersonalHelper/) · [下载 macOS 版（Apple 芯片）](https://github.com/x956606865/PersonalHelper/releases/latest/download/ReiPanel-macOS-arm64.dmg) · [发布流程](docs/engineering/product-site-release.md)

供个人使用的 macOS 工作台：汇总信息、安排日常事务、管理广义项目，并处理项目的本机 env 和本地服务。

Electron + React + TypeScript，SQLite 使用 better-sqlite3。当前已接通父任务 Markdown 备注、图片与文件附件，普通任务的创建、编辑、查询、完成和撤销，一层子任务、父子完成联动、固定／完成间隔重复及最近完成撤销、项目、清单、Inbox 和归档。项目说明、独立 Markdown 文档、里程碑、项目当前统计、手动日程、今日／日历聚合及中国大陆节假日、补班缓存也已接通。UI 使用 `window.reiPanel.tasks`（0.7.0）、`taskNotes`（0.1.0）、`projects` 与 `taskLists`（组织契约 0.2.0）、`projectContent`、`milestones`、`holidays`（各 0.1.0）、`calendarEvents`（0.2.1）、`todayOrdering`、`env`、`services`、`releases`（各 0.1.0）与 `schedule`（0.5.0），与共享 Mock 使用相同接口，包含真实持久化、版本冲突保护及跨窗口事件。

[开发工具函数库](docs/engineering/features/dev-tools.md)（`src/tools/`）已提供 UUID、编解码、哈希、JWT 解码、时间戳与时区转换，纯本机计算，供“工具”页直接调用。

「工具 → 共享剪贴板」保存工作台运行时捕获的文字和图片，保留最近 30 天，可按类型、正文或来源设备查找。点击记录即可复制到当前设备。

通过侧栏底部的设置按钮或 ⌘, 打开设置页。在「AI 服务」中可用系统浏览器绑定 ChatGPT 账号，也可保存一个 OpenAI 兼容服务商的 API 基础地址和密钥。点击「测试连接」会读取模型列表。选择模型后，可用固定的 TypeScript 示例日志测试 Pi 流式生成，随时停止。示例来自应用内置文本。账号令牌和 API 密钥由桌面端加密保存。桌面端的令牌交换、续期、签名密钥读取、授权撤销和模型列表请求都遵循系统代理及其绕过规则。授权页面在默认浏览器中打开，使用该浏览器的网络配置。

工作台启动时还会提供局域网网页版。在同一网络的浏览器中打开「设置 → 网络与共享 → 局域网网页版」显示的地址，即可使用共享剪贴板和便利贴墙。桌面和网页共用剪贴板和便利贴墙组件。墙上的编辑、照片预览和待办连线使用相同的操作，改动会同步到打开这面墙的设备。立即同步与自动同步控制工作台主机，点击历史记录则复制到当前设备。滚轮以指针为中心缩放，拖动空白处即可平移。默认免访问码，手动开启「需要访问码」后生效。此设置会保留，访问码在重新开启或重启后更新。网页使用 HTTP，适合在受信任的局域网内使用。默认 TCP 端口为 47197，占用时以桌面端显示的实际端口为准。

在便利贴墙点「手机投放」，手机连接同一局域网扫码即可打开当前墙，拍照或从相册多选投放。也可以从文件管理器拖入文件。工作台保存原文件副本，每个文件上限为 100 MiB；照片可双击预览，文件可从菜单另存。

屏幕右侧的「暂存」标签默认开启，可在「设置 → 通用 → 功能模块 → 屏幕边缘暂存区」独立开关。悬停可展开并拖出已有素材，也可拖入文件或图片。全屏应用占用当前屏幕时，暂存窗口会隐藏。超过 100 MiB 的本地文件只记录原路径和大小，取用时原文件须仍在原位置。其他已存入的素材在重启后也可取用。默认拖出会复制文件。在暂存区或桌面收集箱选「移动原件」，再把本地文件拖到目标文件夹即可移动，下一次拖出恢复为复制。仅保存了副本的旧条目、网页图片和剪贴板内容可用「复制拖出」。

右键照片，在「照片外观」中预览并切换相框，文字贴的「纸张与胶带」可选活页孔、手撕边和叠层衬纸。点工具条「涂鸦」用铅笔或荧光笔画在墙上，保存后可以移动整幅涂鸦。右键墙面空白处，进入「墙面外观」中的「整墙配色」，可以从照片取色并在当前墙上试用。

右键墙面空白处，在「手账素材」中添加拼贴底纸或自由胶带。拖动底纸右下角调整宽高，拖动胶带两端调整长度和角度。照片可单独选印刷质感，右键待办连线可切换棉线。涂鸦工具提供铅笔、荧光笔和蜡笔，可调粗细。涂鸦、底纸和胶带默认提供 16 个常用色，也可以切换到场景色卡或自选颜色。


[Git 快捷操作核心](docs/engineering/git-core.md)已提供项目内仓库登记、状态、fetch／pull／push／切换分支，以及从其他分支 cherry-pick 和冲突时中止／继续／跳过（`git` 0.1.0），调用本机 git 并沿用登录 shell 环境与现有凭据；项目内 Git 面板尚未实现。

正式 UI 第一版已覆盖今日、日历、待办、项目与 env，说明见[UI 交付](docs/engineering/ui-first-release.md)；自动化 smoke 运行时仍显示核心诊断页；作品发售的设置页与今日分区仍待实现。范围、数据目录及实测结果见[当前核心交付](docs/engineering/env-core.md)；具体调用见[创建与编辑](docs/engineering/features/todo-basics.md)和[完成与恢复](docs/engineering/features/todo-completion.md)。

[项目、清单与 Inbox 规则](docs/engineering/task-organization-design.md)已确认并实现，完整接入与本轮验证见[组织核心交付](docs/engineering/task-organization-core.md)。随后已实现[子任务、删除、排序与父子联动](docs/engineering/features/todo-subtasks.md)。[重复规则、日期推进和单次撤销](docs/engineering/features/todo-recurrence.md)及[父任务备注附件](docs/engineering/features/todo-notes.md)也已接入。[项目说明、文档、里程碑与概览](docs/engineering/project-resources-core.md)提供四份独立对接说明。[手动日程](docs/engineering/features/calendar-events.md)已提供全天／定时／跨天、可选项目、Markdown 和受管理图片。[今日与日历查询](docs/engineering/schedule-queries-core.md)提供三类来源的日期投影、五组今日数据、归档筛选与来源编辑接线。[节假日核心](docs/engineering/features/holidays.md)按国务院公告提供放假／补班判断，内置核对过的 2025／2026 年数据，联网更新失败保留本地缓存，覆盖不足明确返回未知。[重复手动日程](docs/engineering/features/calendar-recurrence.md)已接入多种规则、结束条件、三范围、单次例外与范围图片。[日历改期核心](docs/engineering/features/calendar-rescheduling.md)提供双日期、跨天、重复范围与 DST 准备及保存恢复。[今日排序](docs/engineering/features/today-ordering.md)已提供上下文隔离、隐藏恢复、完整排列保存与冲突保护。[env 核心](docs/engineering/env-core.md)已提供本机多目标、文本／表格模型、组合应用、外部导入与首次原始恢复。[本地服务核心](docs/engineering/services-core.md)已提供项目内服务配置、交互登录 shell 下的进程组启停、自定义操作、端口状态、当次日志、统一退出确认、异常遗留识别和菜单栏入口（`services` 0.1.0），正式服务页面尚未实现。[作品发售核心](docs/engineering/releases-core.md)已通过 Google 日历 iCal 私密地址接入 Bell Alert，按卷合并、在发售日生成待办并在日历与今日快照中展示（`releases` 0.1.0、Tasks 0.7.0、Schedule 0.5.0）。应用 0.0.17 升级到 schema 15，旧任务库仍自动升级，保留原任务、项目、清单、归属及版本。

## 安装与启动

macOS 的「终端」是独立模块。已有安装可在「设置 → 通用 → 功能模块」勾选终端，再按 ⌘8 打开。首个标签从主目录启动登录 shell，可直接运行本机的 `codex`。分屏继承当前窗格的 shell 目录。点加号旁的箭头可从当前目录或主目录新建标签，加号和 ⌘T 会沿用上次选择。切换标签或去其他模块时，正在运行的程序和输入草稿会保留。

底部命令编辑器会为命令名、选项、引号、变量和管道等操作符着色。手动输入、Tab 补全和 Ctrl+R 填回的草稿使用同一套颜色，尚未接受的历史建议显示为灰字。

底部编辑器在目录旁显示当前 Git 分支。点击目录可以用系统目录选择框切换工作目录，点击分支可以搜索并切换本地分支。两个操作都在当前窗格执行，并保留已有草稿。

新窗格在 zsh 加载个人配置时就可以在底部编辑命令。此时按回车，命令会等 zsh 就绪后执行一次，等待期间可按 Esc 取消。↑ 按草稿前缀翻找当前窗格的 zsh 历史，↓ 可退回原草稿和光标位置。找不到匹配时光标留在原处。回车执行，⇧↩ 换行。可以选中、替换、粘贴和撤销草稿中的文字，上滚查看旧日志时仍可继续编辑。前台程序接管终端时，键盘直接交给程序；返回提示符后恢复底部编辑器。按 Tab 用当前窗格的 zsh 补全光标处的内容。单个匹配直接填入；多个匹配在编辑器上方列出。继续输入可筛选，按 Tab 选下一项，按 ⇧Tab 选上一项，也可用 ↑↓ 选择。按空格或 → 填入候选，仍可编辑。列表打开时也可用回车填入，长按或紧接着连按回车不会误执行。Esc 恢复打开列表前的草稿和光标。光标在草稿末尾时，编辑器会用灰字显示当前窗格 zsh 历史中最近一条匹配前缀的命令后缀。按 → 填入后仍可修改，按 Esc 隐藏建议，回车只执行实际草稿。Ctrl+R 搜索当前窗格的 zsh 历史。空格分隔的关键词须全部命中，顺序不限，忽略大小写。Tab / ⇧Tab 或 ↓ / ↑ 循环选择候选，焦点留在搜索框，可继续输入。→ 或单击候选填回草稿，Esc 恢复原文和光标。搜索列表里的回车无效，填回后仍可编辑，按回车才执行。

macOS 的 zsh 窗格会把每条交互命令和它的输出归为一块。点击命令或输出即可选中整块，点左侧箭头折叠或展开。悬停到块上可直接搜索或复制输出。点右侧「⋯」，或直接右键，可复制命令、复制输出、在块内搜索或清空此块输出。清空后保留命令和退出码。按 ⌘↑ 选中最近的命令块，用 ↑↓ 切换，回车打开操作菜单。Esc 关闭菜单，再按一次回到输入。⌘F 搜索整个窗格，包含匹配项的折叠块会自动展开。上滚到长输出中间时，窗格顶部显示对应命令，点击可跳回命令开头。

在底部命令编辑器点「起草命令」，用自然语言描述要做的事。工作台使用当前窗格的工作目录、目录信任和模型选择生成预览。在预览下方可继续追问，例如「把刚才的一天改成三天」。每一轮建议都可单独填回，重新打开起草窗口会开始新对话。点「填入草稿」后可以继续编辑，按回车执行。取消会回到原草稿和光标位置。

在已结束的命令块菜单选择「问这个命令块」。发送前可选择 AI 服务、模型和思考强度。每个服务记住上次选用的模型和强度。「模型默认」由服务决定。发送时检查命令运行时的目录。首次使用会单独弹出「信任此目录？」。可展开规则文件列表，或在默认焦点下按回车、Esc 取消本次提问。选择「信任并继续」会继续发送原问题。工作台记住该确切目录，下次提问直接发送。起草命令和命令块问答都按 Codex 全局目录（`$CODEX_HOME`，默认 `~/.codex`）、Pi 全局目录（`$PI_CODING_AGENT_DIR`，默认 `~/.pi/agent`）、仓库根目录、沿途子目录的顺序读取规则。同一目录优先使用 `AGENTS.override.md`，其次是 `AGENTS.md`。两个入口都支持列目录、读取文本、用内置 ripgrep 搜索并返回行号。每轮回答都可展开查看本轮实际查询的路径。问旧命令块时，查询范围仍是该命令运行时的已信任目录。首次提问、追问和起草命令都用回车发送，Shift+回车换行。收到回答后，可在下方继续追问。当前终端会话内重新打开同一个命令块会恢复对话，每个块单独记录。同一条 AI 回答可以提供多条建议命令。点某一项的「填入草稿」只会填入这一项，跨行管道保留原换行，可在当前窗格编辑后按回车执行。

在命令块的「⋯」菜单选择「存为常用命令」并命名。点击底部编辑器的「常用命令」，可以按名称或命令原文搜索。点击结果或按 → 将原文填回草稿，按回车执行。保存或编辑时，依次选中命令里需要替换的片段，点「将选中文字设为参数」并分别命名。填回草稿时会选中原文中的第一个参数，直接打字即可替换。多个参数之间用 Tab 向后、⇧Tab 向前循环切换，Esc 结束参数编辑并恢复 Tab 补全。点击搜索结果旁的铅笔可修改名称、命令原文和参数默认值，保存后回到原窗格的草稿。常用命令保存在本机，重开应用后可在任意窗格使用。

选中命令块后按 ⌥⇧F，或在块菜单点「过滤输出」。输入关键词后，该块只显示包含关键词的完整行，忽略大小写。运行中的命令会继续追加匹配行，按 Esc 恢复完整输出。

选中命令块后按 ⌘I，或在块菜单点「重新编辑」，会把原命令填回当前窗格的底部编辑器，保留引号和换行。可以继续修改，按回车才执行。按 ⌘Z 可撤销这次填入，找回之前的草稿。

命令运行满 30 秒后结束时，留在原窗格可直接查看结果。切到待办、其他标签或窗格时，工作台会显示标签名、耗时和结果；切到其他应用时，由 macOS 发送通知。点「查看命令」或系统通知即可回到对应窗格和命令块继续输入。首次收到 macOS 的 reiPanel 通知授权提示时，选择「允许」即可接收后续通知。

双击终端标签可改名，回车保存，Esc 取消。清空名称后按回车即可恢复自动标题。

从 Finder 把文件或文件夹拖到目标窗格，绝对路径会插入光标处。多选时每项都是单独的参数，按回车才执行。例如先输入 `cd `，再拖入文件夹并按回车，即可进入该目录。

按住 ⌘ 点击终端输出中的 HTTP 或 HTTPS 网址，会用 Mac 的默认浏览器打开。网址自动折行后，点击续行也能打开完整地址。普通拖选后按 ⌘C 即可复制选中的文字。

在命令块或过滤后的输出中，⌘ 点击 `src/app.ts:4:9` 或 `src/app.ts(4,9)`，会用 Finder 为该文件关联的默认应用打开。相对路径按命令开始运行时的目录解析。关联到 VS Code 或 Cursor 时会跳到第 4 行、第 9 列；关联到其他应用时按 Finder 的方式打开文件。

在「终端设置」勾选「下次打开时恢复布局」，正常退出后会记住标签名称和顺序、分屏比例、各窗格目录和焦点。若退出时停在终端，下次打开工作台可直接在原窗格输入。每个窗格启动新的登录 shell。旧目录已移走时，该窗格从主目录开始。此选项默认关闭。

在终端中按 ⌘T 新建标签，⌘⇧[ / ⌘⇧] 切换标签，⌘F 搜索当前窗格，查看历史输出时按 ⌘↓ 回到末尾继续输入。终端右上角的「终端设置」可将每个窗格的回滚上限设为 1 万、5 万或 10 万行，默认 5 万行。调低上限会裁掉超出的旧行。⌘W 关闭当前窗格。⌘D 左右分屏，⌘⇧D 上下分屏，⌘⌥ 加方向键切到相邻窗格。⌘+（或 ⌘=）、⌘− 调整终端字号，⌘0 恢复默认 14 px。拖动分隔线可调整窗格大小。在分屏标签中按 ⌘⇧回车可临时最大化当前窗格，再按一次恢复原分屏比例。其他窗格的程序继续运行。退出工作台会结束本次终端会话。开发版终端回归运行 `npm run test:terminal`，macOS 打包后运行 `npm run test:terminal:packaged`。

日常 AI 回归运行 `npm run test:ai:packaged`。设置页和命令块测试各用新的临时配置、测试凭据和本机服务。需要评价真实模型回答时，显式运行 `node scripts/terminal-ask-block-smoke.mjs --live`；需要用真实账号测试设置页的示例生成时，运行 `node scripts/ai-generation-live-smoke.mjs --live`。这两个入口会使用工作台已配置的服务。

实测开发工具为 Node 22.20.0、npm 10.9.3。**用 `npm run setup` 安装**：当前 npm 的普通 `npm ci` 会对 better-sqlite3 13.0.3 误触发原生编译，setup 使用包内预编译文件并显式完成所需工具安装，详见[安装问题记录](docs/engineering/storage-spike.md#4-安装问题与解决方式)。

```sh
npm run setup
npm run typecheck
npm start
```

开发数据库为 `.local-data/development/data/reipanel.sqlite`；打包版使用 `~/Library/Application Support/reiPanel/data/reipanel.sqlite`。默认诊断页只读取任务，不创建示例任务。原存储诊断工具通过 `npm run start:spike` 启动，继续使用独立的 `spike.sqlite`。

## 项目 Agent 与 MCP

1. 在项目详情绑定本地目录，点击「注入项目 Agent」。
2. 在弹窗中启用项目 MCP，点击「连接 AI 客户端」，选择 Codex 或 Cursor，核对当前仓库的配置文件后确认添加。Codex 使用受信仓库内的 `.codex/config.toml`，Cursor 使用 `.cursor/mcp.json`。访问凭据保存在工作台的本机用户目录。旧用户级配置若需迁移，界面会列出将移除的服务；原来共用这些服务的其他仓库也需分别接入。其他客户端可使用「复制 MCP 配置」。客户端与工作台需在同一台机器运行。
3. 前端可选「本项目文档」，后端可选「项目文档与接口管理」或「项目文档、接口与数据库连接」。在差异预览中核对 `AGENTS.md`，点击「确认写入」。工作台只维护带有 ReiPanel 标记的区块。
4. 让 Agent 先查项目文档与接口，再记录需求、设计、图例、变更和修复。打开项目的「文档」可按分类和模块查找，打开已保存 HTTP 请求的「接口知识」可查看用途、约束及关联记录。

在「编辑项目组 → 接口共享」中选来源项目与只读使用方，指定全部接口或具体目录。目录授权包括子目录。前端用自己的项目 MCP 查询获准接口、关联文档和图例，联调记录写回前端。后端解除文档关联、移动接口或移除授权后，下一次读取按当前范围执行。项目组共享不授予数据库访问权。配置完成后在前端重新注入规则即可看到共享来源。

已有项目可在「项目 → 文档 → 导入仓库文档」中预览和勾选 ai-wiki、aiwiki、doc、docs 下的 Markdown。可选的「AI 整理分类」根据标题和相对路径建议分类与模块。原文件保留，工作台正文有独立修改时导入会提示冲突。仓库已有资料约定时，重新注入新版规则后，Agent 应维护原文及索引，再用相同来源路径写入工作台并报告两边结果。

项目文档和已保存接口的「版本历史」可查看每次修改的来源、时间与差异。恢复会追加一个新版本。接口历史记录公开定义和关联文档，恢复时会保留当前请求的鉴权、请求头和请求体。

数据库访问沿用「数据库」里的 `rei-database` MCP 配置、共享范围和审批。注入时可勾选本项目的多个连接，如开发库和 QA 库。规则列出连接名称、库名与稳定 ID。任务或已有脚本明确指定环境时，Agent 核对实时目录并申请唯一匹配的连接。切换环境需单独申请。也可选择按项目实时查找。注入前在「核对数据库客户端凭据」中选择 AI 实际使用的凭据，可查看缺少的目标和该凭据还能申请的其他连接。共享范围变化时弹窗会更新。项目 MCP 的访问令牌保存在复制给客户端的配置中，请将配置保存在本机。

## 验证与打包

```sh
npm run test:contracts
npm run test:task-schema
npm run example:notes
npm run example:projects
npm run example:calendar
npm run example:schedule
npm run example:holidays
npm run example:calendar-recurrence
npm run example:calendar-rescheduling
npm run example:today-ordering
npm run example:services
npm run example:releases
npm run example:tools
npm run example:git
npm run test:core
npm run test:desktop
npm run package
npm run test:desktop:packaged
```

构建 Windows 桌面版需要 Go（用于编译全屏检测程序）。在 macOS 或 Windows x64 上运行 `npm run package:win64` 可生成 Windows x64 便携包 `out/reiPanel-<版本>-win32-x64.zip`。解压整个 ZIP 后运行其中的 `reiPanel.exe`。

**给朋友发送离线升级包（Windows x64）**

1. 首次分享运行 `npm run package:win64`，发送完整 ZIP。朋友将其解压到可写目录并运行 `reiPanel.exe`。从 0.0.18 起，便携版设置提供「从文件更新」。
2. 每次发布先提升 `package.json` 和锁文件中的版本，例如 `npm version patch --no-git-tag-version`。运行 `npm run package:win64:update`，把 `out/reiPanel-<版本>-win64.reiupdate` 发给朋友。这个文件包含完整的应用代码与资源，可以跨过中间版本。
3. 朋友在「设置 → 应用更新 → 从文件更新」选择文件，确认目标版本后点「重启并更新」。更新沿用原来的本地数据。Electron 或 SQLite 原生依赖变更时，重新发送完整 ZIP，并解压到新目录。

第一次打完整包时自动生成 Ed25519 发布私钥。请单独备份 `.local-data/release/portable-ed25519.pem`，仅自己保管。换机器打包时恢复该文件，或用 `REIPANEL_UPDATE_KEY` 指向备份私钥。已分发的便携版只接受原发布密钥签名的升级包。


macOS 的 `npm run package` 产物为 `out/Rei 工作台-darwin-arm64/Rei 工作台.app`（arm64），开发版与打包版的双窗口、重启验证结果见 [Git 交付报告](docs/engineering/git-core.md)；Finder 手动观察记录属于上一版 0.0.2。真实桌面测试使用项目内独立目录，通过两个窗口、两次完整进程启动检查任务和事件，不向正常应用库写入测试任务。本机 arm64 已验证，其他架构与签名分发尚未验证。

`npm run example:tasks`、`npm run example:organization` 与 `npm run example:subtasks`、`npm run example:recurrence`、`npm run example:notes`、`npm run example:projects`、`npm run example:calendar`、`npm run example:schedule`、`npm run example:holidays`、`npm run example:calendar-recurrence`、`npm run example:calendar-rescheduling`、`npm run example:today-ordering`、`npm run example:env`、`npm run example:services`、`npm run example:releases`、`npm run example:git` 运行内存 Mock 示例；`npm run example:tools` 运行开发工具示例。打包优先复用项目缓存中匹配固定版本的 Electron ZIP，缺少缓存时再下载。`npm run test:smoke` 和 `npm run test:packaged` 保留原先的 8 项存储诊断回归，使用当前开发版／打包版的诊断模式。

## 开发者阅读顺序

1. [项目设计与开发目标](docs/engineering/project-design.md)：产品目的、完整范围、业务对象、关键流程和待决事项。
2. [需求总表](docs/requirements.md)：已确认需求及各模块详细规则，是业务行为的依据。
3. [桌面技术选型记录](docs/engineering/desktop-stack-evaluation.md)：已选择 Electron + React + TypeScript，保留其他方案的比较依据。
4. [核心架构](docs/engineering/core-architecture.md)与[数据存储](docs/engineering/data-storage.md)：完整设计及已实现子集。
5. [核心与 UI 协作约定](docs/engineering/core-ui-contract.md)：职责、接口边界、独立开发和交付要求。
6. [逐功能对接索引](docs/engineering/feature-index.md)：每项能力的需求、状态和对接文档。
7. [普通任务基础契约](docs/engineering/task-foundation.md)、[组织核心接入](docs/engineering/task-organization-core.md)、[子任务核心接入](docs/engineering/task-subtasks-core.md)、[重复核心接入](docs/engineering/task-recurrence-core.md)、[备注附件接入](docs/engineering/task-notes-core.md)、[项目资源接入](docs/engineering/project-resources-core.md)、[手动日程接入](docs/engineering/calendar-events-core.md)、[聚合查询接入](docs/engineering/schedule-queries-core.md)与[节假日接入](docs/engineering/holidays-core.md)：任务、子任务、重复、项目、清单、SQL、共享 Mock、preload 和实际验证。
8. [功能对接文档模板](docs/engineering/feature-handoff-template.md)：每个功能交付时需要补齐的说明。

核心功能由 Codex 开发，UI、交互和动效由其他开发者负责。每个功能都提供完整对接说明，字段和方法以实际交付的契约为准。文档区分已确认需求、技术建议、待决定和已实现；新增业务规则先更新模块需求，再同步设计、契约、Mock 与验证。

## 许可证

项目自有代码采用 [MIT 许可证](LICENSE)。第三方依赖、数据和品牌素材沿用各自的许可或使用条款。
