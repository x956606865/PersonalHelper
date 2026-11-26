---
title: macOS 独立终端模块实施计划
type: feat
date: 2026-11-21
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-plan-bootstrap
execution: code
---

# macOS 独立终端模块实施计划

## 交付目标

在 reiPanel 的主导航打开「终端」，从用户主目录进入自己的交互式登录 shell，直接使用平时的 Codex CLI。切换标签、去待办页处理事情再回来，用户能接着操作原来的程序。定位已确认为 macOS 上可以日常主用的独立模块。项目、任务和本地服务都不是创建会话的前提。

第一阶段优先验证三个问题：能否同时用两个独立 shell，离开模块后能否保住正在工作的会话，打包版里的 Codex 能否像在用户现用终端中一样完成一轮真实操作。第一阶段过关后，再投入分屏、搜索和日用打磨。

**估算**按一名熟悉 Electron 的开发者、现有 Apple Silicon 打包环境计算。M1 预计 3–5 人日，M2 预计 7–12 人日，M3 预计 5–8 人日，累计 15–25 人日。M1 若发现原生依赖打包或 Codex 交互阻塞，以实测原因修订剩余工期。

## 下一阶段目标

- **主力终端兼容性。** 在打包版从本地 zsh 进入测试用 SSH 会话，在 tmux 中打开 Vim、粘贴中文并调整窗格大小。退出 Vim 后挂起、恢复并中断前台任务，再退出 SSH。逐步核对按键归属、画面尺寸、返回本地后的输入焦点，以及相邻窗格的草稿。
- **Agent 主动修复。** 用户从失败命令块发起修复任务。Agent 可以自行查阅受信目录、检索公开文档、定位原因、准备补丁并选择验证步骤。切换模块后任务继续，用户可查看进度、停止任务。原来的「问这个命令块」和「起草命令」保留建议回填的交互。
- **基础联网搜索。** 在 AI 设置中单独选择搜索服务并配置凭据。Pi 向当前模型提供同一个 `web_search` 工具，首批支持 [Tavily Search](https://docs.tavily.com/documentation/api-reference/endpoint/search) 的 `basic` 模式和 [DeepSeek 独立搜索 API](https://api-docs.deepseek.com/zh-cn/guides/search/)。启用后 Agent 可自行用公开包名、版本、配置项或通用错误码查询，服务只接收本次检索词。需要包含私有项目内容时，先展示实际检索词和接收服务，获同意后才发送。任务记录显示检索词和来源链接。用两套测试服务分别核对同一模型的请求、结果引用，以及拒绝发送私有内容后服务收到零次对应请求。
- **执行权限。** 对已知只读操作，Agent 可自行执行，也可在需要用户判断时先问。修改文件、运行可能写入产物或执行项目代码的命令、向外部发送项目内容，都由主进程在执行前要求用户明确同意。确认时显示实际目录与待执行命令或文件差异，批准只覆盖所展示的操作。模型或项目规则不能把这些操作声明成只读；无法确定影响的命令先询问。拒绝后可继续只读调查。
- **打包版验收。** 在临时仓库制造一个可复现的类型错误，从失败块要求修复。核对 Agent 自行定位并准备补丁；拒绝时文件无变化；同意指定补丁后才写入；对会生成产物的验证命令另行同意后才运行。以真实退出码和最终差异核对修复结果，同时检查用户原窗格的草稿。

## 范围与默认行为

- **入口**　macOS 主导航提供「终端」。首次进入自动打开一个标签，从 `~` 启动账户的登录 shell，首轮主验 zsh。新标签可选择当前窗格目录或 `~`，分屏默认继承当前窗格的 shell 目录。用户可在「设置 → 功能模块」控制入口。建议新安装的 Mac 默认显示，已有导航配置保留原选择，可手动开启。
- **会话**　一个窗格对应一个 shell。切换标签、切换模块或在设置中隐藏入口，进程、当前目录、前台程序和屏幕内容继续保留。最后一个标签关闭后显示「新建终端」，由用户决定何时再开。自然退出的 shell 显示退出状态，可关闭或新开。
- **日用版**　多标签、水平与垂直分屏、焦点切换、当前窗格的回滚与搜索、复制粘贴、中文输入、窗口缩放、关闭与退出处理。沿用应用外观，以标签栏和终端内容为主。
- **边界**　本轮目标为本机 macOS 桌面。会话保留覆盖同一次应用运行，正常退出后由新 shell 开始。Windows 终端、远程网页版、跨重启续跑原进程、Warp 命令块、多行命令编辑器、AI 服务接入留待另行评估。Codex 作为用户已经安装的普通终端程序运行，使用原有配置与登录状态。

## 架构与仓库接入

```text
主窗口终端视图（每个窗格一个 xterm.js 实例）
       ⇅ 按键、粘贴、行列尺寸 / 有序输出、退出事件
桌面 preload 的类型化终端接口
       ⇅ 限本机 macOS 主窗口，按会话归属收发
Electron 主进程的终端会话管理器
       ⇅ node-pty 创建、写入、调整尺寸、关闭
用户的交互式登录 shell → Codex、vim、普通命令
```

- **进程归主进程，屏幕归窗格。** `src/renderer/app.tsx` 目前按路由条件挂载页面。终端从首次进入起在主窗口保留实例，隐藏时持续消费输出，只对可见且尺寸有效的窗格执行 fit 和 PTY resize。回到模块时恢复原标签、焦点和屏幕。每个实例的回滚行数设上限，关闭后释放监听器和缓冲。这个方案直接保留全屏程序的屏幕状态，无需数据库或终端输出回放。
- **环境由真实 shell 初始化。** 从 `src/main/service-shell.ts` 复用账户 shell 查找和环境清理中适用的部分。以用户主目录和交互登录模式直接启动 PTY，让 zsh 自己加载配置和 nvm。现有服务运行器使用 `stdin: ignore` 和输出管道，继续负责服务启停。终端的 PTY 生命周期独立管理。
- **会话只向所属桌面窗口开放。** 在 `src/contracts/desktop.ts`、`src/preload/index.ts`、`src/main/app.ts` 接入创建、输入、调整尺寸、关闭以及输出和退出通知。主进程复用可信主 frame 校验，并区分窗口角色。主窗口和边缘 Dock 共用 preload 和页面 URL，单靠 URL 无法区分。终端输出按所属窗口定向发送。局域网 Web、暂存区与 Dock 无终端入口。
- **打包是 M1 的工作。** `scripts/setup.mjs` 跳过 npm 安装脚本，`scripts/build.mjs` 维护原生模块 external 清单，`scripts/package.mjs` 指定 ASAR 解包规则。锁定兼容版本，将 node-pty 作为运行时依赖，核对 arm64 原生模块、同包的 spawn-helper、执行权限和最终签名。主进程按平台加载，沿用现有 Windows 构建入口。前端使用 xterm.js、其样式及 fit 插件，搜索插件留到 M2。[xterm.js](https://github.com/xtermjs/xterm.js) · [node-pty](https://github.com/microsoft/node-pty) · [Electron 原生模块](https://www.electronjs.org/docs/latest/tutorial/using-native-node-modules)

## M1 · 双标签和真实 Codex 工作流（3–5 人日）

**U1　打通真实 PTY 与 Mac 打包。** 在拟新增的 `src/main/terminal-host.ts` 和 `src/contracts/terminal.ts` 管理会话 ID、所属窗口、PTY 和退出状态。每次创建只启动一个 shell，按 PTY 的原始输出顺序交给终端解析。在实际 Electron 中验证输入、退出事件和尺寸变化。用同一版依赖完成 `.app` 打包，从 Finder 打开并检查登录 shell 的 `command -v codex`、`codex --version` 与常用终端一致。失败时区分原生加载、helper 启动、shell 环境三类，界面给出可见原因。

**U2　接入主导航和可保留的标签。** 在 `src/contracts/navigation.ts`、`src/main/navigation-settings.ts`、`src/renderer/app.tsx` 和拟新增的 `src/renderer/pages/terminal.tsx` 接入入口、标签创建/切换/关闭与焦点恢复。先完成鼠标操作和终端内的 ⌘T。关闭仍存活的会话前告知会结束该会话，可取消。接入 `src/main/quit-coordinator.ts` 的统一退出流程，避免试用阶段因关主窗口而静默结束 Codex。自动化使用隔离的数据目录和无外部服务依赖的命令。

**U3　对照现用终端验收。** 依赖 U1 和 U2。使用同一台 Mac、同一 shell 配置、同一 Codex 版本，在用户现用终端和 Finder 启动的 reiPanel 中各做一遍。规划时本机可定位到 nvm 安装的 `codex-cli 0.162.1`，执行时记录实际路径和版本。测试使用无敏感内容的临时工作目录。

| 场景 | 操作 | 通过条件 |
|---|---|---|
| 两个独立标签 | A、B 分别记录 shell PID，进入不同目录并设置不同变量。在 B 启动每秒打印序号的进程 | PID 不同，目录与变量独立。键盘只控制当前标签 |
| 模块切换 | A 打开 Codex，留下未提交的输入。切到待办约 30 秒再回来，随后查看 B | A 保留输入、光标和原界面，回来可接着打字。B 的序号跨过离开期间，两个标签的 shell PID 与先前相同 |
| Codex 一轮实际使用 | 在临时目录用平时的命令启动 Codex，通过现有账户发送一个简短、只需文本回复的请求。检查中文候选上屏、方向键、粘贴多行、流式输出、缩放和中断 | 中文选词和提交各触发一次，多行文本完整，回复可读，缩放后提示区和光标对齐；中断、退出行为与同版本在现用终端中的表现一致 |
| 后台完成与全屏重绘 | A 发起请求后切到 B，再切去其他模块；返回 A 并继续当前对话。另用 vim 或 less 检查进入和退出全屏 | 离开期间产生的内容可见，无重复、丢段、重启或空白。退出程序回到原 shell，B 可独立中断 |
| 关闭与取消 | 关闭正在工作的标签并取消一次，再确认；另在有两个存活会话时请求退出并取消，最后正常退出 | 取消后原程序仍可操作，确认关闭仅影响目标会话。正常退出后测试启动的 shell、前台程序与计数进程结束 |

**M1 通过条件**：双标签、跨模块返回、真实 Codex 三项都在打包版通过。记录系统、芯片、终端尺寸、shell、Codex 版本、对照差异及实际截图。自动化只证实可重复的本地行为。若账户、网络或原生输入法环境缺失，对应项记为待验证，不能以 Mock、版本输出或另一款全屏程序代替 Codex 实测。M1 有影响日用的差异时先修复并按同一场景复测，再进入 M2。

## M2 · 标准终端日用能力（7–12 人日）

**U4　分屏、回滚与搜索。** 以 M1 的窗格为最小单元，在标签内水平或垂直拆分，支持调整比例、切焦点和关闭当前窗格。每次拆分创建独立 shell。末个窗格关闭时按标签关闭处理。当前窗格可搜索回滚文本、定位前后匹配项、退出搜索后继续输入。用两个不同目录、两段带相同关键词的输出验证搜索范围，用前台 Codex 验证拖动分隔条后的尺寸与重绘。拟覆盖 `tests/terminal-layout.test.ts` 与桌面交互场景。

**U5　macOS 输入与快捷键。** 终端聚焦时，⌘T 新建标签、⌘W 关闭当前窗格、⌘F 搜索、⌘C/⌘V 复制选择与粘贴。⌃C、⌃D 等交给 PTY，应用现有 ⌘数字导航继续可用，终端切标签采用无冲突组合。检查 Electron 原生菜单对 ⌘W 等按键的优先级，并验证离开模块后原快捷键仍正常。用系统中文输入法、多行粘贴、双宽字符、选区、浅色/深色和长输出实测。对焦点、IME 合成期和菜单抢键的复现补桌面覆盖，在真实输入法中核对最终效果。

## M3 · 退出、回归与交付（5–8 人日）

**U6　收尾与试用。** 在现有 `tests/quit-coordinator.test.ts` 覆盖终端与本地服务并存时取消/确认退出，仅弹一次确认。用拟新增的 `tests/terminal-host.test.ts` 核对自然退出、重复切页后单次输入、窗格释放、输出只发给所属窗口，以及 PTY 启动失败后的重试。用 `scripts/desktop-smoke.mjs` 或同模式的终端专用 smoke 覆盖路由、旧导航配置与打包产物；带真实键盘和中文输入的场景仍用桌面手测。记录持续输出时的交互停顿与关闭窗格后的资源释放，按可复现的问题优化。

现有 `src/renderer/index.tsx` 在桌面 smoke 模式渲染核心诊断页。终端交互回归需启动真实产品页面，使用独立的应用数据目录；原诊断 smoke 继续覆盖核心功能。

交付前运行类型检查、相关测试、桌面 smoke 和 macOS 打包版验证。完成一次连续日用试用：Codex 对话、并行命令、分屏搜索、切去待办、返回、取消退出、最终退出。附上自己检查过的两组实际画面：M1 的双标签与返回后的 Codex，M2/M3 的分屏与搜索。用 PID 和后台序号记录证明进程连续性，截图用于核对显示。对仍有差异的项目注明复现条件、影响和验证状态。

## 实施与验证记录（2026-11-21）

已交付 M1–M3，在 Apple Silicon、macOS 27.0、Electron 44.9.0 上完成打包和签名校验。既有用户可在功能模块设置中开启「终端」。打包版专项回归命令为 `npm run test:terminal:packaged`。

- **真实 Codex CLI 0.162.1。** 从 LaunchServices 启动应用，在临时目录发送只需文本回复的请求，收到正确答案。切换标签和模块后保留未提交的中文草稿、对话和后台计数。当前账户拒绝默认模型，参考终端也返回同样错误；成功回合使用单次参数 `-m gpt-6.1-terra`。没有改动 Codex 配置。[双标签实测画面](assets/macos-terminal/codex-tabs.png)
- **窗格与输入。** 实测嵌套分屏和拖动、当前窗格的前后匹配、快捷键切标签、vim 全屏编辑与退出、前台中断和取消退出。搜狗拼音真实选词后仍需另按回车才提交。首轮 ⌘C/⌘V 回归使用隔离数据检查快捷键和 xterm 文本处理，系统剪贴板另见下方打包版实测。[深色分屏与搜索](assets/macos-terminal/split-search.png)
- **进程与输出。** 自动回归比对切页前后的 shell PID；隐藏时接收 64,000 行、约 6.1 MB 的定量输出，返回后可见末行且可继续输入。关窗格后确认测试 shell 及其前台 sleep 均已结束。
- **Finder 启动与新标签。** 本机的 `.zshrc` 在加载 Oh My Zsh 前定义了 `ls=lsd`。框架探测 BSD ls 颜色时执行的 `ls -G .` 因此调用了 `lsd -G .`。卡顿时 32 次进程采样均停在 `getxattr`，采样无法识别具体文件。工作台为新建的 zsh 默认传入 `DISABLE_LS_COLORS=true`，跳过框架的 ls 别名探测。显式指定的变量值优先。通过 LaunchServices 启动打包版，沿用本机配置，首个标签及随后三个新标签分别在 2.44、1.85、1.86、1.86 秒内执行了第一条命令。`ls=lsd` 与 Codex CLI 0.162.1 均已核对。[新标签实测画面](assets/macos-terminal/finder-zsh-tabs.png)
- **其他回归。** 类型检查、5 项终端主进程测试、终端专项桌面回归通过。完整核心套件通过 395/396，旧子任务迁移断言与项目表新增的两列不符。原有桌面诊断的 env 观察窗口把同一次提交的两次通知当成两笔操作，提前查询下一笔而偶发失败；本次在两个独立配置中复现。两项均位于终端以外。

### 打包版日用验收 · 系统粘贴与长输出

在 Apple Silicon Mac 上启动打包版，沿用本机登录 zsh，在临时 Git 仓库用 Node.js 实现并测试一个逐行统计 JSON 日志的 CLI。

| 场景 | 操作与观测 | 结果 |
|---|---|---|
| 从编辑器粘贴多行源码 | 在 macOS 自带的 Vim 中把 15 行 JavaScript 复制到系统剪贴板，终端内运行 `cat > log-summary.mjs`，按 ⌘V 粘贴，再按 ⌃D 结束。终端收到真实粘贴事件。 | 文件与编辑器原文逐字节一致，共 599 字节，保留中文、缩进、空行和末尾换行。用 `node --test` 验证日志分级、异常输入和空行处理，3/3 通过。[实测画面](assets/macos-terminal/native-paste.png) |
| 长输出时切换模块 | CLI 持续输出并用 `tee` 保存日志。第 500 条时切到「今日」，离开终端期间文件增长到第 6,500 条。回到终端时命令仍在运行。 | 最终日志含 20,000 条连续编号和一行汇总。返回后直接键入命令，shell PID 前后均为 60754，再跑测试仍是 3/3 通过。[返回后的终端](assets/macos-terminal/after-return.png) |
| 输出期间继续输入 | 在 Node.js 交互终端持续输出 5,000 行时切到「今日」，返回后直接输入计算表达式，并记录它执行时的输出行数。 | 同一 Node 进程在第 900 行接受输入，算得 42。输出结束后可继续输入并读回 42。[交互实测画面](assets/macos-terminal/interactive-return.png) |

### 打包版日用验收 · 分屏与新标签起始目录

用本机登录 zsh 进入仓库的 `src` 后左右分屏，两边的 `pwd -P` 均为仓库的 `src`。右边执行 `cd renderer` 后，左边仍在 `src`。左边再执行 `cd main`，右边仍在 `src/renderer`。从右侧窗格选择「从当前目录新建标签」进入 `src/renderer`，选择「从主目录新建标签」进入账户主目录。打包版回归也验证了 ⌘T 沿用上次选择。[仓库子目录分屏实测](assets/macos-terminal/split-directories.png)

### 打包版日用验收 · 键盘分屏与字号

运行 `npm run test:terminal:packaged -- --keyboard-only`，用本机登录 shell 全程通过键盘操作。⌘8 进入终端，⌘D 左右分屏，⌘⇧D 将右侧上下分屏。三个窗格的 shell PID 各不相同。⌘⌥ 加四个方向键均能直接聚焦相邻窗格并输入，在布局边缘保持原焦点。留下半条命令后切走，切回按回车，命令仍在原 shell 执行。

⌘+、⌘=、⌘−、⌘0 依次将终端字号从 14 调为 15、16、15、14 px。放大时工作台窗口仍为 100% 缩放。右下窗格的 `stty size` 从 16 行 66 列变为 14 行 58 列，恢复默认字号后回到 16 行 66 列。[打包版三窗格实测](assets/macos-terminal/keyboard-panes.png)

### 打包版日用验收 · 回滚容量与四窗格内存

「终端设置」提供每个窗格 1 万、5 万、10 万行三档。5 万行实测中，已有窗格输出 20,000 行编号日志，切到「待办」再返回，按 ⌘F 搜到并定位到 `build-line-00001`。按 ⌘↓ 回到 `build-line-20000` 和提示符，输入命令确认仍在原 shell。可用 `npm run test:terminal:packaged -- --scrollback` 复测。[设置](assets/macos-terminal/scrollback-settings.png) · [定位首行](assets/macos-terminal/scrollback-first-line.png) · [返回末尾](assets/macos-terminal/scrollback-end.png)

在同一台 96 GiB Apple Silicon Mac 上，每档启动两个独立测试实例，按正序、倒序各测一轮。每轮在同一窗口开 2×2 窗格，四个 shell 同步输出相同长度的单行 ASCII 日志。先每窗格输出 2 万行，再累计到 11 万行，使三档回滚区都达到上限。每约 250 毫秒读取该测试实例各 Electron 进程的 macOS `ri_phys_footprint` 并求和。表中单位为 MiB，范围为两轮实测值；结束值取各窗格均渲染末行后约 2 秒，峰值取输出期间采样的最大值。外部 shell 和日志生成进程未计入。

| 每窗格回滚上限 | 每窗格输出 2 万行后 | 每窗格累计 11 万行后 | 两段输出期间的采样峰值 |
|---|---:|---:|---:|
| 1 万行 | 821–823 | 861–872 | 1126–1149 |
| 5 万行 | 890–896 | 1122–1125 | 1377–1387 |
| 10 万行 | 877–881 | 1380–1385 | 1634–1640 |

默认选 5 万行。1 万行无法保留这次 2 万行日志的开头；5 万行能覆盖该场景，四窗格满载后比 10 万档少占约 260 MiB。

### 打包版日用验收 · 防误刷新

运行 `npm run test:terminal:packaged -- --reload`，在隔离的打包版窗口启动持续打印行号、PID 并回显输入的前台任务。测试通过 Electron 窗口发送 ⌘R 和 ⌘⇧R，在「终端」和「待办」各测一次。四次弹窗的初始焦点都在「取消」。普通刷新按回车取消，强制刷新点击「取消」。窗口均未重新载入，shell PID 30393 和任务 PID 30448 保持存活，行号从 1 增至 8，四次输入均由原窗格中的同一任务回显。[终端中的确认框](assets/macos-terminal/reload-terminal.png) · [待办中的确认框](assets/macos-terminal/reload-todo.png)

在终端确认普通刷新后，PID 30393 和 30448 均已退出。在新会话中启动另一项任务，切到待办并确认强制刷新后，第二组 PID 30662 和 30687 也均已退出。两次确认各触发一次窗口载入。首次打开终端前，⌘R 可直接刷新。

### 打包版日用验收 · 防误退出（2026-11-22）

在两个独立的 macOS 打包版实例中，通过工作台的项目服务启动监听 `127.0.0.1` 的 HTTP 服务，每次请求返回服务自身的 PID。同时在终端启动持续打印行号并回显输入的前台任务。测试将 ⌘Q 发送到第一个实例，通过 macOS 辅助功能点击第二个实例主窗口的红色关闭按钮。

| 退出入口 | shell / 前台任务 / HTTP 服务 PID | 按回车取消 | 按 Esc 取消 |
|---|---|---|---|
| ⌘Q | 98478 / 98504 / 98461 | 输出从第 1 行到第 3 行 | 第 3 行到第 4 行 |
| 红色关闭按钮 | 286 / 351 / 272 | 第 1 行到第 36 行 | 第 36 行到第 71 行 |

四次打开确认框时，「取消」均持有焦点，清单同时列出 shell 和项目服务。四次取消后，原窗格中的同一任务都回显了新输入，HTTP 均返回 200 和原服务 PID。两个实例随后分别从原入口点击「停止并退出」，应用退出码均为 0，shell、任务和服务的 PID 均已消失，连接原端口得到 `ECONNREFUSED`。[⌘Q 验收截图](assets/macos-terminal/quit-cmd-q.png) · [红色关闭按钮验收截图](assets/macos-terminal/quit-red-close.png)

复测命令为 `npm run test:terminal:packaged -- --quit` 和 `npm run test:terminal:packaged -- --quit --close-window`。

### 打包版日用验收 · 从 Finder 重开终端布局（2026-11-22）

从 Finder 打开使用独立应用数据和测试 zsh 配置的打包版副本。终端设置中的「下次打开时恢复布局」默认关闭。开启后，建立两个标签，在第二个标签左右分屏，将宽度调到 60∶40。三个窗格分别进入下表中的仓库子目录，各向同一标记文件追加一行，最后把焦点留在第二个标签的右窗格。[设置截图](assets/macos-terminal/restore-setting.png)

正常退出时点击「停止并退出」，确认三个旧 shell 已结束。从 Finder 重新打开同一副本，直接键入第一条命令，无需点击，右窗格即返回自己的 PID 和工作目录。两个标签的顺序和 60∶40 的分屏比例均与退出前一致。逐窗格执行 `pwd -P` 的结果如下，路径以仓库根目录为基准。

| 窗格 | 重开后的目录 | 退出前 shell PID | 重开后 shell PID |
|---|---|---:|---:|
| 标签 1 | `src/contracts` | 21431 | 24380 |
| 标签 2 左侧 | `src/main` | 21621 | 24383 |
| 标签 2 右侧（原焦点） | `src/renderer` | 21646 | 24384 |

重开后，标记文件仍然只有原来的三行。关闭恢复选项，再次正常退出并从 Finder 打开，只出现一个新标签。[第一个标签](assets/macos-terminal/restored-first-tab.png) · [第二个标签和分屏](assets/macos-terminal/restored-panes.png)

复测时先运行 `npm run package`，再运行 `node scripts/terminal-restore-smoke.mjs`。

### 打包版日用验收 · 标签重命名（2026-11-22）

从 Finder 启动使用独立数据和 zsh 配置的打包版副本，开启「下次打开时恢复布局」。在仓库根目录打开两个标签，双击后分别输入「开发」和「测试」，按回车保存。两次 `pwd -P` 返回同一仓库目录，shell PID 分别为 4861 和 4954。

在「测试」中再次改名，按 Esc 后保留「测试」。让 shell 设置自动标题 `repo-shell`，此时仍显示「测试」。清空名称并按回车后，立即显示 `repo-shell`。再次命名为「测试」，用系统 Vim 只读打开 README.md，并开启 Vim 的标题更新。打开文件和执行 `:q` 返回原 shell 后，两个标签均保留自定义名称。[Vim 中的标签](assets/macos-terminal/tab-names-vim.png)

在「测试」中正常退出并确认两个旧 shell 已结束。通过 Finder 重开后，标签顺序仍为「开发」「测试」，选中「测试」。未点击窗口或标签，直接键入命令，得到新的 shell PID 7676 和原仓库目录。[Finder 重开后的第一条输入](assets/macos-terminal/tab-names-restored.png)

复测命令为 `npm run package` 和 `node scripts/terminal-restore-smoke.mjs --rename`。

### 打包版日用验收 · 从 Finder 拖入路径（2026-11-22）

在左右分屏的打包版中，右窗格输入 `takefiles `，左窗格输入半条命令并保留焦点。从独立的 Finder 列表窗口多选 `甲 设'计.txt` 和 `乙 测'试.txt`，用系统鼠标事件从 Finder 选区拖至右窗格。两个文件名都含中文、空格和单引号。

- 松开鼠标后，右窗格出现两条引用过的路径，参数记录文件尚未生成。直接按系统回车，zsh 报告 `argc=2`。读取以 NUL 分隔的参数记录，两个完整路径均与 Finder 中的原文件逐字一致。
- 在右窗格输入 `cd `，拖入文件夹 `项目 目'录`。松开时尚未切换目录，直接按系统回车后，`pwd -P` 返回 `/private/tmp/rei-drop-RZhqUf/项目 目'录`。两次拖放后都无需点击终端来接收回车。
- 回到左窗格，在原有的 `printf 'left-%s\n' dra` 后补上 `ft` 并按回车，输出 `left-draft`。[打包版双窗格截图](assets/macos-terminal/finder-drop.png)

验收使用独立的 zsh 配置。运行 `npm run package`，再运行 `npm run test:terminal:packaged -- --finder-drop` 可复测。

### 打包版日用验收 · ⌘ 点击折行网址（2026-11-22）

在右侧窄窗格启动本地 HTTP 服务，打印的预览网址自动折为两行。普通拖选并按 ⌘C，系统剪贴板读回 `http://127.0.0.1:55839`。普通点击续行后，服务仍未收到请求。

按住 ⌘ 点击续行，Mac 默认浏览器向服务发出以下请求。原始路径和查询串逐字相符，解码后 `label` 为 `two words`，两个 `tag` 的值依次为 `one`、`two`。

```http
GET /preview/wrapped-link?project=reiPanel&label=two%20words&tag=one&tag=two&tail=click-here
```

切回工作台后直接按 ⌃C 停止服务，并在同一窗格输入命令，shell PID 前后均为 56769。HTTPS 另测了 ⌘ 点击后交给系统打开接口的完整网址，测试地址为 `https://localhost/preview`；该项在接口处记录参数。[折行网址、请求与返回原窗格截图](assets/macos-terminal/terminal-web-links.png)

运行 `npm run package`，再运行 `npm run test:terminal:packaged -- --web-links` 可复测。

### 打包版日用验收 · zsh 命令块（2026-11-22）

在打包版的同一个窗格，用独立测试目录连续执行三个 npm 构建脚本。三个脚本均调用 esbuild 把 TypeScript 文件编译成 JavaScript。前两个各输出一次 `BUILD-CHECK`，第三个每 650 毫秒重新构建并打印轮次。清空前用 ⌘F 搜索 `BUILD-CHECK`，共命中两次。

| 操作 | 实测结果 |
| --- | --- |
| 折叠第一块，在第二块搜索 | 第一块的输出收起。调整字号再恢复后仍保持折叠。第二块搜索 `BUILD-CHECK` 显示 1/1，搜索第一块独有的 `original-one` 和第三块仍可见的 `rebuild 1` 均显示无匹配。 |
| 清空第二块，展开第一块 | 第二块保留 `npm run build:two` 和退出码 0。点击第一块行首的箭头，原文 `BUILD-CHECK one` 和 `original-one` 重新出现。 |
| 用 ⌘F 搜整个窗格 | 再次折叠第一块。搜索已清空的 `remove-two` 显示无匹配，搜索 `BUILD-CHECK` 自动展开第一块，整个窗格共命中一次。 |
| 返回第三个构建 | 操作期间轮次从 1 增至 3。按 Ctrl+C 后第三块显示退出码 130，计数停止，在原窗格执行下一条命令得到 `shell-ready`。 |

[第二块的搜索结果](assets/macos-terminal/block-search.png) · [第一块恢复、第二块已清空、第三块已中断](assets/macos-terminal/block-cleared.png)

复测运行 `npm run package` 和 `npm run test:terminal:packaged -- --blocks`。三个构建使用测试专用 zsh 配置，命令块集成由应用随包加载。

另用同一打包版加载本机原有的 Oh My Zsh 和 Powerlevel10k。执行 `false` 得到退出码 1，执行 `printf` 后用键盘折叠、展开，核对原行 `theme-output` 消失并恢复。三个分屏继续接收键盘输入。另测 5 万行回滚设置下输出 2 万行，切换模块后用 ⌘F 找到第一行，回到末尾仍能输入。对应复测参数为 `--keyboard-only` 和 `--scrollback`。

### 打包版日用验收 · 在命令块上操作（2026-11-22）

在同一窗格重跑上述三个真实构建。点第一块左侧箭头收起六行输出，移到第二块的日志，右上角出现「⋯」。单击日志后，选中范围从第二条命令开始，一直覆盖到它输出的最后一行。通过「⋯」打开菜单，在剪贴板写入接口核对「复制命令」和「复制输出」传入的内容分别是第二条命令和它的日志。[选块与操作菜单](assets/macos-terminal/inline-block-menu.png)

选择「在块内搜索」，搜索框贴在第二块上，显示命令名和 `BUILD-CHECK` 的 1/1 匹配。按 Esc 关闭，然后右键点击日志，选择「清空此块输出」。第一块展开后原文完整，第二块保留命令、成功状态和「已清空」。⌘F 搜不到第二块独有的 `remove-two`。[块内搜索](assets/macos-terminal/inline-block-search.png)

第三个构建在这些操作期间从第 1 轮跑到第 3 轮，Ctrl+C 后显示退出码 130。⌘↑ 选中第三块，↑ 切到第二块，回车打开菜单，此时清空操作已禁用。Esc 关闭菜单，⌘↓ 返回输入，原 shell 执行下一条命令得到 `shell-ready`。[清空与中断结果](assets/macos-terminal/inline-block-cleared.png)

复测命令为 `npm run package` 和 `npm run test:terminal:packaged -- --blocks`。鼠标选块、悬停菜单、右键以及 ⌘↑ 与方向键导航参考 [Warp 的块选择](https://docs.warp.dev/terminal/blocks/block-basics/) 和 [Warp 的块操作](https://docs.warp.dev/terminal/blocks/block-actions/)。

同一打包版还通过本机 zsh 主题下的键盘分屏与选块、5 万行回滚下的 2 万行搜索，以及窄窗格中的普通拖选复制和 ⌘ 点击折行网址。点击后的本地服务收到完整查询串，回原窗格后 shell PID 仍为 37934。

### 打包版日用验收 · 底部命令编辑器（2026-11-22）

在 zsh 中运行 `npm run build`，esbuild 编译 TypeScript 生成 `dist/app.js`。执行 `ls dist` 核对产物，再在底部编辑器输入两条含中文的命令。按 ⇧↩ 换行，拖选上一条输出并按 ⌘C 读回 `app.js`，原草稿仍完整。回到编辑器，⌘A 选中草稿，⌘V 从系统剪贴板粘贴两行替换内容。回车前输出文件尚未创建，按回车后两行内容与草稿逐字一致。[真实构建与底部多行草稿](assets/macos-terminal/docked-editor.png)

用 `jot` 输出 180 行，在底部写半条命令，然后向上滚动历史。继续编辑时首个可见日志行保持原位，输入区底边坐标保持不变。点击吸顶标题可回到这条命令的第一行输出，草稿仍在。提交后读到 `saved-draft-ok`。[浏览日志时继续编辑](assets/macos-terminal/editor-scrollback.png)

在同一窗格运行交互式 `read` 和 Vim，键盘均交给前台程序。程序退出后编辑器恢复焦点和当前目录。另启动后台任务，在底部编写草稿时收到新日志，草稿仍完整。三次连续构建的块折叠、直接搜索、右键清空及 Ctrl+C 中断均已复测。

运行 `npm run package`，再分别运行 `npm run test:terminal:packaged -- --editor` 和 `npm run test:terminal:packaged -- --blocks`。底部编辑器和向上堆叠的输出参考 [Warp 的输入位置](https://docs.warp.dev/terminal/appearance/input-position/)；回看长日志时的命令标题参考 [Warp 的吸顶命令标题](https://docs.warp.dev/terminal/blocks/sticky-command-header/)。

Finder 多选两个含中文、空格和单引号的文件，拖入右窗格后，路径出现在底部编辑器。按回车后两个参数逐字匹配，拖入目录并执行 `cd` 也成功。左窗格原有草稿可继续输入。窄窗格中的普通拖选和 ⌘ 点击折行链接亦通过。

### 打包版日用验收 · 底部编辑器补全与历史搜索（2026-11-22）

在命令中间把光标放在「构」字后，右侧已有重定向。按 Tab 后，当前窗格的 zsh 补全了带空格的文件名「构建 结果.txt」。在原位置继续输入「继续编辑」，回车前目标文件不存在，回车后文件内容为 `🍎 构建 结果.txt 继续编辑`。给测试命令注册两个 zsh 补全项，按 Tab 从 `build-debug` 切到 `build-release`，⇧Tab 回到第一项，焦点一直在底部编辑器。[切换补全候选](assets/macos-terminal/editor-completion.png)

在中文草稿中选中一段文字，按 Ctrl+R 搜索 `archived-`，找到上次会话留下的两条命令。用 ↓ 切换候选，按 Esc 后草稿与原选区逐字、逐位置一致。搜索面板弹出前后，终端输出区尺寸相同。再次搜索，用 Ctrl+R 选中较早的一条，回车前结果文件不存在，回车后只写入一行 `archived-debug`。无匹配时按回车仍留在搜索框。还检索到了本次会话的 `cd` 命令，单击另一条历史命令后可以继续编辑，结果文件仍只有一行。[搜索历史时保留原草稿](assets/macos-terminal/editor-history.png)

在 macOS arm64 打包版运行 `npm run test:terminal:packaged -- --editor-shell-keys`，再加 `--user-zsh` 载入本机 zsh 配置和主题，重复同一组断言。本机配置场景用 `fc -p` 在该测试 shell 内载入临时历史。

### 打包版日用验收 · Tab 补全候选列表（2026-11-22）

在 macOS arm64 打包版中，全程通过键盘操作。从 ⌘8 打开终端，在临时仓库的 `main` 上创建五个 `feat-` 分支。在 `git switch feat- && git branch --show-current` 中，把光标移回 `feat-` 后按 Tab，底部列出五个分支，焦点仍在编辑器。输入 `cli` 缩小到两个候选，按 ↓、↑ 切换，Esc 后草稿全文和光标位置与打开前一致。[本机 zsh 下的五个候选](assets/macos-terminal/branch-completion-list.png)

再次打开列表，输入 `api`，按 ↓ 选中 `feat-api-tests`，Tab 填入。光标紧随分支名，右侧的 `&& git branch --show-current` 完整保留。在光标处追加 ` --quiet`，此时直接读取临时仓库的 `.git/HEAD` 仍为 `refs/heads/main`。按回车后，HEAD 指向 `refs/heads/feat-api-tests`，终端也输出了该分支名。[填入之后、执行之前的草稿](assets/macos-terminal/branch-completion-draft.png)

复测命令为 `npm run test:terminal:packaged -- --completion-menu`，加 `--user-zsh` 载入本机已有的 zsh 配置和主题，同一组断言通过。另用 `--editor-shell-keys` 验证了单个带空格的中文文件名直接填入、205 个候选中跨页选到最后一项，以及 Ctrl+R 搜索和取消。

### 打包版日用验收 · 行内历史建议（2026-11-22）

在临时 Git 仓库执行 `git switch feat-api-tests`，再用 `git checkout main` 切回主分支。这样历史中最近一条以 `git sw` 开头的命令仍是切到功能分支的那条。键入 `git sw`，底部编辑器在光标后用灰字提示 `itch feat-api-tests`，实际草稿值为 `git sw`。按 Esc 后灰字消失，草稿与光标位置都保留。[灰字建议与原草稿](assets/macos-terminal/inline-history-suggestion.png)

重新输入前缀，按 ← 离开末尾时建议消失，按 → 移回末尾后再次显示。再按 → 接受整条命令，在同一行追加 ` --quiet`。此时读取临时仓库的 `.git/HEAD` 仍指向 `refs/heads/main`；回车后才指向 `refs/heads/feat-api-tests`。[接受并继续编辑，尚未执行](assets/macos-terminal/inline-history-accepted.png)

输入 `git switch feat-` 出现历史建议时按 Tab，底部正常列出当前 zsh 给出的五个分支。另用带追加重定向的历史命令验证直接回车的行为：只输入 `print accepted`，看见灰字 ` >> suggestion-result` 后直接回车，结果文件仍只有原来的一行。

复测命令为 `npm run test:terminal:packaged -- --history-suggestion`，加 `--user-zsh` 后在本机现有配置和主题下重复上述操作，两组均通过。同一打包版的 `--editor-shell-keys` 和 `--editor` 也通过。

### 打包版日用验收 · 长命令完成提醒（2026-11-22）

在 macOS arm64 打包版打开「开发」和「测试」两个标签。门槛为 30 秒，从当前窗格的 zsh 开始执行命令计到退出。验收使用独立的测试目录和 zsh 会话。

| 命令结束时所在位置 | 实测结果 |
| --- | --- |
| 留在「开发」原窗格 | `sleep 31; print stayed-here` 成功退出。工作台提醒和系统通知均为 0 条。 |
| 待办页 | 「开发」右侧分屏的 `sleep 32; print build-finished` 成功退出。待办页只出现 1 条「开发 · 命令成功 · 耗时 32 秒」。点击「查看命令」跳回原右侧分屏，高亮这条退出码为 0 的命令块。直接输入并执行下一条命令，得到 `input-ok-0`。 |
| Finder 在前台 | 「测试」的 `sleep 52; print tests-failed; (exit 7)` 退出。macOS 收到 1 条「测试 · 命令失败」，正文为「耗时 52 秒 · 退出码 7」。在通知中心点击卡片一次，工作台回到「测试」原窗格，高亮对应的失败命令块。底部编辑器已有焦点，直接输入并执行下一条命令，得到 `input-ok-7`。 |

本轮两条命令共触发一条工作台提醒和一条系统通知。验收时已在 macOS 首次授权提示中为 reiPanel 允许通知。屏幕共享期间，系统将横幅静音并将通知收入通知中心，点击验收使用了这张系统卡片。

[待办页的成功提醒](assets/macos-terminal/long-command-workbench.png) · [macOS 通知中心的失败提醒](assets/macos-terminal/long-command-macos.png)

复测命令为 `npm run package` 和 `npm run test:terminal:packaged -- --notifications`。后者需要本机允许测试进程通过辅助功能操作通知中心，并截取卡片。同一打包版的 `--blocks` 三次构建回归也已通过，覆盖折叠、块内搜索、清空和 Ctrl+C 中断。

### 打包版日用验收 · 从命令块重新编辑（2026-11-22）

在 macOS arm64 打包版同一窗格连续执行两次 esbuild 构建。两条命令都用单引号包住带空格的输出文件名，用反斜杠换行，再用双引号包住入口文件名。第一次构建「开发 构建.js」找不到「缺少.ts」，退出码为 1。第二次用「入口.ts」成功生成「测试 构建.js」，退出码为 0。

在底部写入草稿 `print "尚未提交的草稿"`，用 ⌘↑、↑ 选中较早的失败块。打开块菜单，点「重新编辑」，核对编辑器内容与第一次提交的命令逐字一致，焦点在编辑器且光标停在末尾。按一次 ⌘Z，原草稿完整恢复。[块菜单和原草稿](assets/macos-terminal/block-reedit-menu.png)

再次用键盘选中同一块，按 ⌘I 得到相同的多行命令和光标位置。仅将最后一个参数从「缺少.ts」改为「入口.ts」。按回车前，窗格仍只有三个命令块（切换目录一次、构建两次），构建脚本的调用记录仍是两条。[修改参数后的草稿](assets/macos-terminal/block-reedit-draft.png)

按回车后新增一个成功块，生成的「开发 构建.js」包含编译结果。第一次失败的退出码仍为 1，报错 `Could not resolve "缺少.ts"` 与重新编辑前逐字一致。[重跑成功与原失败输出](assets/macos-terminal/block-reedit-result.png)

复测命令为 `npm run package` 和 `npm run test:terminal:packaged -- --reedit`。

### 打包版日用验收 · 按关键词过滤命令块输出（2026-11-22）

在 macOS arm64 打包版同一窗格中，先执行一条分别输出 `INFO previous block` 和 `ERROR previous block` 的命令。打开该块菜单，选择「过滤输出」，输入 `absent` 显示「无匹配行」，改为小写 `error` 后只显示大写的 ERROR 行。按 Esc 后两行重新出现。

接着执行 `zsh ./watch-build.zsh`，每轮先输出 `INFO starting build N`，再输出 `ERROR failed build N`。第 1 轮结束后用 ⌘↑ 选中正在运行的块，按 ⌥⇧F 输入 `ERROR`。第 2、3 轮的 ERROR 行依次追加。核对屏幕上该块的 INFO 行已被过滤，而上一块的 INFO 仍然可见。[持续输出期间](assets/macos-terminal/block-filter-live.png)

按 Esc 后，第 2、3 轮的 INFO 和 ERROR 都按原顺序可见。按 Ctrl+C 后命令退出码为 130，原窗格的底部编辑器获得焦点。直接执行 `print filter-shell-ready` 得到 `filter-shell-ready`。[恢复完整输出、中断并继续输入](assets/macos-terminal/block-filter-restored.png)

另测一条关键词在终端右边缘折行的日志，将其推入 120 行 INFO 之前的回滚区后再过滤，仍能找回完整的 `ERROR wrapped-line`。复测命令为 `npm run package` 和 `npm run test:terminal:packaged -- --filter`。

### 打包版日用验收 · 临时最大化当前窗格（2026-11-22）

在 macOS arm64 打包版开两个左右窗格，将分隔线调到左 65%、右 35%。左边运行一个每 0.3 秒打印 PID 和计数的 Perl 进程。右边输入 `print -r -- '右侧'`，把光标移到末尾的单引号前。[切换前的分屏和草稿](assets/macos-terminal/pane-maximize-before.png)

按 ⌘⇧回车后，右窗格边界与整个标签页内容区一致。读取右侧 PTY，实际宽度由 39 列增至 131 列。在原光标处输入「草稿」。左侧计数进程的日志显示，它在隐藏期间从第 2 次递增至第 5 次，PID 一直是 97075。[最大化后继续编辑](assets/macos-terminal/pane-maximized.png)

再次按 ⌘⇧回车后，右侧 PTY 恢复为 39 列，分屏比例恢复为 65% / 35%。分隔线左缘切换前后均为 857.390625 CSS 像素，两次测得的右窗格位置和尺寸相同。焦点和光标仍在右侧编辑器，直接追加「完成」并按回车，输出「右侧草稿完成」。左边同时可见 PID 97075 在隐藏期间产生的计数。[恢复后在原窗格执行](assets/macos-terminal/pane-maximize-restored.png)

复测命令为 `npm run package` 和 `npm run test:terminal:packaged -- --maximize`。

### 打包版日用验收 · 底部输入框启动与 ↑↓ 历史（2026-11-22）

旧打包版在延迟加载的 zsh 配置中没有显示底部编辑器。首个提示符输入 `ls` 再按 ↑，焦点转到了 xterm 的原生输入框。执行过命令后，同一按键改查编辑器自己记录的历史。查不到时，文本框执行了默认的向上移动光标操作。旧版偶发的实心后缀未单独复现。

新版在隔离的启动脚本里暂停 zsh，直接在底部输入 `ls` 并按 ↑。放行启动脚本后，原编辑器获得匹配记录。在另一个新标签里提前按回车，核对文件在放行前不存在，放行后恰好写入一行。另测启动脚本主动用 `read` 提问，点击终端输出区可以作答，脚本完成后底部草稿和焦点均保留。[启动期间编辑草稿](assets/macos-terminal/editor-arrows-startup.png)

加载本机现有 zsh 配置和主题，用 `fc -p` 在测试窗格中切到隔离的历史文件。输入 `ls`，连续按 ↑ 得到 `lsof -i:3000`、`ls -al`，按 ↓ 原路返回。退回 `ls` 时，实际文本只有两个字符，后面没有建议后缀。另将光标放在 `l` 和 `s` 中间，重复 ↑↓ 后光标仍在中间。输入无匹配的 `lsof -i:30009`，按 ↑ 后文本、光标和焦点都保持原样。执行一条其他命令后，再按 ↑ 仍能查到同一份 zsh 历史。[↑ 调出历史](assets/macos-terminal/editor-arrows-history.png) · [↓ 恢复草稿](assets/macos-terminal/editor-arrows-draft.png)

复测使用 `npm run test:terminal:packaged -- --editor-arrows`，加 `--user-zsh` 核对个人主题。另通过打包版的 `--editor`、`--editor-shell-keys --user-zsh` 和 `--history-suggestion --user-zsh`，覆盖多行粘贴、前台交互、Vim、Tab、Ctrl+R 和行内建议。

### 打包版日用验收 · 命令名补全与 Tab 切换（2026-11-22）

使用本机 zsh 配置，在底部输入 `ls`，不加空格直接按 Tab。旧打包版的前四项是 `s、a、o、r`；新版显示完整的 `ls、lsa、lsappinfo、lsar`。从第一项按 ⇧Tab 到最后一项，再按 Tab 回到第一项。再按一次 Tab 选中 `lsa`，此时草稿仍为 `ls`。连续按两次回车，再模拟长按回车产生重复按键事件，列表一直打开，选中项仍为 `lsa`，草稿仍为 `ls`，命令块数量保持不变。按空格后列表关闭，草稿填入 `lsa`，焦点留在编辑器。重新选中同一项并按 →，两种按键得到的完整草稿和光标位置一致。追加参数后核对草稿为 `lsa -l`。[Tab 选中第二项时的实际画面](assets/macos-terminal/command-completion-cycle.png)

在临时仓库补全五个同前缀的分支，筛选后按 → 填入 `feat-api-tests`，仍可追加 `--quiet`。核对 HEAD 仍为 main，再按回车才切到目标分支。另测带空格的中文文件名、205 个候选的翻页以及 Esc 恢复原草稿和光标。复测使用 `npm run test:terminal:packaged -- --completion-menu`、同一命令加 `--user-zsh`，以及 `--editor-shell-keys --user-zsh`。

### 打包版日用验收 · ⌘ 点击报错路径（2026-11-22）

初版使用 VS Code 验证行列跳转。在 macOS arm64 打包版中创建两个 Git 仓库，各放一份 `src/app.ts`。A 的第 4 行把字符串赋给 number，B 的对应行赋值为 42。在 A 运行 TypeScript 编译器，得到 `src/app.ts:4:9` 和 TS2322。随后在原窗格执行 `cd ../repo-B`，留下一半草稿 `print -r -- 'draft`。[B 目录的草稿和 A 的失败块](assets/macos-terminal/diagnostic-terminal.png)

普通拖选并按 ⌘C，从 macOS 剪贴板读回完整的 `src/app.ts:4:9`。⌘ 点击旧报错后，从真实 VS Code 窗口读取活动文件路径，结尾为 `repo-A/src/app.ts`，状态栏为 `Ln 4, Col 9`。切回工作台，直接续写并执行，原窗格输出 `draft-ok`。[VS Code 打开的文件与光标](assets/macos-terminal/diagnostic-editor.png)

另在 B 构建一个路径含中文和空格的文件，使用 TypeScript 的 `文件名(2,7)` 格式。在自动折行的续行上 ⌘ 点击，打开正确文件的第 2 行第 7 列。手动将编辑器光标移到第 1 列，过滤命令块输出后再次 ⌘ 点击，光标返回第 7 列。复测命令为 `npm run package` 和 `npm run test:terminal:packaged -- --diagnostic-links`。验收使用独立 VS Code 配置目录。

#### 使用 Finder 的文件关联

最终打包版按文件的完整 URL 查询 macOS，未改动文件关联。本机的 TypeScript 文件关联 Warp，JSON 文件关联 Cursor。从 B 点击 A 的 `src/app.ts:4:9`，核对交给系统的是 A 的绝对路径，系统打开成功，Warp 成为前台应用。这条路径只验证打开文件。VS Code 和 Cursor 使用各自的行列定位接口，其他应用按 Finder 的方式打开文件。

另在两个仓库各放一份 `src/app.json`。A 的 JSON 第 4 行使用单引号，TypeScript 报 TS1327。切换到 B 后，从旧块拖选复制得到 `src/app.json:4:9`。⌘ 点击后，在独立 Cursor 测试窗口中读到活动文档路径 `repo-A/src/app.json` 和状态栏 `Ln 4, Col 9`。该测试配置的首次登录页覆盖了编辑器画面，行列由工作区的活动文档和状态栏核对。回到原窗格续写并执行，输出 `draft-ok`。折行及过滤后的 JSON 报错也定位到第 2 行第 7 列。[B 目录中两种文件类型的报错](assets/macos-terminal/diagnostic-default-terminal.png)

### 打包版日用验收 · Ctrl+R 多关键词历史搜索（2026-11-22）

在 macOS arm64 打包版的同一窗格里使用独立 zsh 历史，实际执行 `git switch feat-api-tests`、`git switch feat-cli-tests`，再切回 main。底部输入 `git status --short`，把光标向左移一格。按 Ctrl+R，颠倒词序、改用大写并带多余空格搜索，仍能找到两条分支命令。按 Esc 后逐字核对原草稿和光标位置；编辑器仍有焦点。

再次按 Ctrl+R 输入 `switch tests`，用 ↑↓ 选中 `git switch feat-api-tests`。连续按两次回车，搜索列表仍然打开，选中项、原草稿和命令块数量保持不变。直接读取临时仓库的 `.git/HEAD`，仍为 main。[连续回车后的列表](assets/macos-terminal/keyword-history-search.png)

按 → 把命令填回底部，光标位于末尾。追加 ` --quiet` 后核对 HEAD 仍为 main，按回车后才变为 feat-api-tests。[执行前的草稿](assets/macos-terminal/keyword-history-draft.png)

复测使用 `npm run test:terminal:packaged -- --keyword-history` 及同一命令加 `--user-zsh`。现有的 `--editor-shell-keys --user-zsh` 同时核对已保存的历史、空结果、Esc 恢复选区和鼠标填入。

复测历史搜索中的 Tab 焦点。旧打包版按 Tab 后，键盘焦点离开搜索框，落入底部编辑器并关闭搜索。新版在两条结果间连按 Tab 可从第一项选到第二项再回到第一项，⇧Tab 可向前循环。每次按键后都核对了搜索框仍持有焦点。继续输入 `api` 筛到一条记录，再追加 `xyz` 得到空列表；两种情况下按 Tab 均能继续搜索。最后按 Esc 恢复了原草稿和光标。

### 打包版日用验收 · 编辑器旁的 Git 分支（2026-11-22）

在 macOS arm64 打包版中打开同一临时仓库的两个 worktree。左窗格显示 `main`，右窗格进入另一个 worktree 后显示 `test-base`。在右侧输入 `git switch feat-api-tests`，执行前仍显示 `test-base`，回车成功后更新为 `feat-api-tests`。随后执行 `git switch missing-branch`，退出码为 128，右侧保留 `feat-api-tests`，左侧仍为 `main`。分别用 Git 读取两个 worktree 的当前分支，结果与界面一致。[切换失败后的两个窗格](assets/macos-terminal/prompt-git-branch.png)

右侧 `cd ..` 离开仓库后，分支提示消失，左侧继续显示 `main`。重新进入右侧 worktree 后，再次显示 `feat-api-tests`。复测命令为 `npm run package` 和 `npm run test:terminal:packaged -- --git-branch`。

### 打包版日用验收 · 补全回车与可点击的目录、分支（2026-11-22）

在 macOS arm64 打包版中输入 `ls`，按 Tab 打开补全列表，再按 Tab 选中下一项。分别用空格、→ 和回车填入同一候选，核对草稿和光标一致。用回车填入时长按并紧接着再按一次，命令块数量保持不变，仍能追加参数。复测使用 `npm run test:terminal:packaged -- --completion-menu`，加 `--user-zsh` 使用现有 zsh 配置也通过。

在同一仓库的两个 worktree 中，右侧留有草稿 `echo preserve-me`。点击分支，搜索 `API` 得到两个本地分支，当前分支带勾，远端独有的分支没有出现在列表。点击 `feat/api's-v2` 后，右侧执行了一次 `git switch`，Git 与编辑器均显示新分支，左侧仍为 `main`。草稿和光标位置均恢复。[搜索本地分支](assets/macos-terminal/prompt-branch-picker.png)

点击目录打开 macOS 系统目录选择框。按 Esc 取消后，焦点回到草稿，没有新增命令块。重新打开，选中仓库外带空格和单引号的目录 `team's folder`，右侧执行了一次 `cd`，显示所选目录并隐藏分支。左侧仍为 `main`，右侧草稿仍在。[选择目录后的命令块与草稿](assets/macos-terminal/prompt-directory-changed.png)

复测使用 `npm run package` 和 `npm run test:terminal:packaged -- --git-branch`，原生目录面板使用系统键盘事件操作。

### 打包版日用验收 · 底部命令语法高亮（2026-11-22）

在 macOS arm64 打包版中用 ⌘D 左右分屏，缩窄右侧窗格。用 ⌘V 粘贴两行命令，第一行用 `cat --` 读取单引号括起的中文路径，第二行用 `tee "$PWD/实际输出.txt"` 保存管道输出。路径在引号内自动折行，文件名中的竖线显示为字符串颜色，两条命令间的管道显示为操作符颜色。未接受的历史后缀紧接在草稿末尾，保持灰色。[窄窗格中的折行、光标与灰字](assets/macos-terminal/draft-syntax-suggestion.png)

点击着色文字“开发草稿”的第一个字，读取原生输入框的光标偏移，正好落在“开”前。按四次 ⇧→ 后，原生选区为“开发草稿”。替换为“发布终稿”后，光标停在“稿”后。按回车，命令块记录的原文与修改后的多行草稿逐字一致，输出文件的内容也与目标中文路径下的输入文件一致。[中文选区](assets/macos-terminal/draft-syntax-selection.png)

分别手动输入和用 Tab 候选填入同一条命令，核对每个高亮片段的文字、类别、实际颜色。另用 Ctrl+R 找回刚执行的多行命令，与执行前的完整草稿及高亮片段逐一比对。复测使用 `npm run package` 和 `npm run test:terminal:packaged -- --draft-syntax`。

### 打包版日用验收 · 常用命令（2026-11-22）

在 macOS arm64 打包版运行 `lsof -i:3000`，从命令块菜单选择「存为常用命令」，命名为「查端口占用」。另存一条包含单引号、双引号、续行符、中文和换行的命令。两次保存后，测试窗格的 zsh 执行记录只有这两条原始命令。[保存并命名](assets/macos-terminal/save-command.png)

正常退出，确认「停止并退出」，用同一份独立测试配置重开应用并新建窗格。按命令原文搜索 `第二行|保留`，点击结果，核对多行草稿与保存前逐字一致。再按名称搜「端口」，得到「查端口占用」。在列表中连续按两次回车后，搜索框和原草稿仍在。[重开后按名称搜索](assets/macos-terminal/saved-command-search.png)

按 → 填入 `lsof -i:3000`，焦点回到编辑器，光标在末尾。选中端口改为 `5173`。回车前，新窗格的命令块数为 0，zsh 执行记录没有新增。回车后恰好出现一个命令块，zsh 只新增一条 `lsof -i:5173`。复测使用 `npm run package` 和 `npm run test:terminal:packaged -- --saved-commands`。

### 打包版日用验收 · 常用命令的可替换参数（2026-11-22）

在 macOS arm64 打包版中，将 `lsof -i:3000` 存为「查端口占用」。用键盘选中 `3000`，核对输入字符无法改写命令原文。再用鼠标双击同一段数字，标记并命名为「端口」。[保存时标记端口](assets/macos-terminal/saved-command-parameter.png)

正常退出后重开，在新窗格搜「端口」，按 → 填回。核对焦点在底部编辑器，选区恰好是 `3000`。直接键入 `5173` 后，新窗格仍有 0 个命令块，zsh 执行记录未增加。回车后只有一个新块，zsh 也只记录了一次 `lsof -i:5173`。再点选收藏，草稿恢复为 `lsof -i:3000`，四位默认端口再次被选中。[重开后选中的默认值](assets/macos-terminal/saved-command-parameter-draft.png)

另核对了无参数的多行命令，填回后保留原文，光标位于末尾。复测命令为 `npm run test:terminal:packaged -- --saved-commands`。

### 打包版日用验收 · 编辑常用命令（2026-11-22）

在 macOS arm64 打包版搜索「查端口占用」，点击结果旁的铅笔。将默认端口从 `3000` 改为 `5173`，命令原文同步显示为 `lsof -i:5173`。保存后回到原窗格，草稿 `echo 尚未执行的草稿`、光标位置和输入焦点均保留，zsh 执行记录没有新增。[编辑默认值](assets/macos-terminal/saved-command-edit.png)

正常退出并用同一配置重开，在新窗格搜「端口」，只有一条结果。按 → 填回后核对草稿原文和选区，恰好选中 `5173`。回车前新窗格中有 0 个命令块，回车后为 1 个，zsh 只新增一次 `lsof -i:5173`。[重开后选中的新默认值](assets/macos-terminal/saved-command-edited-default.png)

另将「多行打印」改名为「打印日志」，改写包含中文、引号和换行的命令原文。重开后旧名搜不到，新名填回的多行文本逐字一致。测试也覆盖名称冲突、直接在命令原文中逐字替换端口，以及取消编辑后保留原值。复测使用 `npm run package` 和 `npm run test:terminal:packaged -- --edit-saved-commands`。

在打包版复测参数行对齐。单行时「参数名称」和「默认值」的顶边、高度、行高和上内边距一致，「取消标记」与输入框同高对齐。输入两行中文默认值时，默认值框向下增高，名称框和按钮继续与首行顶边对齐。切回单行后恢复原高度。[修正后的参数行](assets/macos-terminal/saved-command-edit.png)

### 常用命令的多参数替换（2026-11-22）

在底部编辑器组件中填回带「端口」和「主机」的命令。将端口从 `2222` 缩短为 `22`，Tab 选中 `staging`。把主机改为 `staging-server-01`，⇧Tab 仍准确选中 `22`。再把端口改为 `12345`，Tab 选中完整的新主机名。核对提交回调只在回车时收到一次最终草稿，另核对 Esc 后的 Tab 会发起 shell 补全请求。参数位置计算也覆盖换行、中文和 emoji，读取覆盖旧的纯文本、单参数以及新的多参数记录。

用户已确认本次验收通过。macOS arm64 打包完成，仓库保留 `npm run test:terminal:packaged -- --saved-command-multi` 用于复测逆序标记、正常退出重开、选区和 zsh 执行记录。本轮自动复测在启动权限审核阶段超时，未生成新的多参数截图。

### Pi 接入第一步 · 打包版流式生成（2026-11-22）

在 macOS arm64 打包版的「设置 → AI 服务」测试账号连接，从列表选择 `gpt-6.2-sol`。Pi 用本机已绑定的 ChatGPT 套餐向 Responses API 发送内置的 TypeScript 编译报错，界面逐段显示回答。模型指出第 4 行第 7 列的类型不匹配并给出检查步骤。第二次生成收到文本后点「停止生成」，界面保留部分回答并显示已停止。真实账号复测入口为 `node scripts/ai-generation-live-smoke.mjs --live`，会使用已配置的服务发送示例请求。[真实账号生成截图](assets/macos-terminal/pi-chatgpt-sample.png)

自定义 API 在本机尚未配置。用隔离配置运行 `node scripts/ai-settings-smoke.mjs --packaged`，通过本地代理验证 Chat Completions 和 Responses 两条路径的请求、流式文本拼接、中途停止及两种凭据的使用。兼容服务端使用固定响应，外部服务商的真实模型仍待验证。[兼容 API 测试截图](assets/macos-terminal/pi-compatible-fixture.png)

下一步接入项目时，允许发现全局和目录规则文件。首次从命令块使用 AI 时，按该块执行时的目录判断信任，说明规则可影响回答、选中的内容会发送给模型。用户信任后再启动目录 AI 会话并使用适用的全局、项目和子目录规则。本阶段的设置测试只发送固定示例。

### 打包版日用验收 · 问这个命令块（2026-11-22）

在临时 Git 仓库 A 的 `app` 子目录执行 `make check`，真实 C 编译器在 `app.c:1:25` 报告未声明的标识符 `MISSING_THEME_A`。切换到仓库 B，留下草稿 `printf UNSENT_DRAFT_B` 并将光标向左移动一个字符。打开旧构建块的菜单，信任提示显示 `A/app`，可展开查看全局、A 根目录、A/app 的三份规则文件。取消后，编辑器焦点、草稿和光标选区与打开前一致。直接向主进程提交未信任目录的问答也被拒绝，推理请求计数为零。[目录信任与规则来源](assets/macos-terminal/ask-block-trust.png)

再次打开旧块，信任并发送。通过已绑定的 ChatGPT 账号取得回答。核对真实推理请求体，三层规则按上述次序出现，同时包含 A 的编译错误；B 的规则和未发送草稿均未进入请求。回答引用了具体文件位置和标识符。[回答及建议命令](assets/macos-terminal/ask-block-answer.png)

在问题中要求建议一条用于确认当前目录的命令。点击「填入草稿」后，B 的输入框显示 `pwd`，命令块数和 zsh 的 preexec 记录均未增加。按回车后新增一条 `pwd`，退出码为 0，终端显示 B 的目录。[回车前的 B 窗格](assets/macos-terminal/ask-block-draft.png)

复测使用 `npm run package` 和 `node scripts/terminal-ask-block-smoke.mjs --live`。实测脚本使用临时仓库和临时全局规则，并向打包版已配置的服务发送该构建块。

### 打包版日用验收 · 独立的目录信任确认（2026-11-22）

在 A/app 编译失败后切到 B 留下草稿。从旧命令块打开「问这个命令块」，编辑问题并点「发送」。首次向 A/app 提问时才出现独立的「信任此目录？」窗口，显示运行目录和可展开的规则来源，默认焦点在「取消」。分别点取消、按回车和按 Esc，均回到 B 的原草稿和光标，推理请求数保持为零。[提问窗口](assets/macos-terminal/ask-block-compose.png) · [目录信任窗口](assets/macos-terminal/ask-block-confirm.png)

选择「信任并继续」后，应用发送刚才编辑的问题一次。回答引用 A 的编译错误，建议可以填入 B 的草稿。再次对同一块发送新问题，直接收到第二个回答。关闭后草稿仍为 `pwd`，回车前 zsh 执行记录未增加，回车后只新增一次 `pwd`。复测入口为 `node scripts/terminal-ask-block-smoke.mjs --live`。

在 macOS 打包版打开 `ls` 的提问窗口，核对默认问题的文字位置。单行输入框高 44 px，上下内边距各 10 px，左右各 12 px。粘贴中文长问句并换行后，四行文本完整显示，输入框增高到 110 px。继续输入至 200 px 后可在框内滚动，删回单行后恢复 44 px。[单行提问](assets/macos-terminal/ask-block-question-short.png) · [多行提问](assets/macos-terminal/ask-block-question-multiline.png)

### 打包版验收 · 提问时选择模型和思考强度（2026-11-22）

在 macOS arm64 打包版打开命令块提问，使用隔离配置和本地协议测试服务核对实际请求。ChatGPT Responses 收到所选模型和 `reasoning.effort=high`，自定义 API 收到所选模型和 `reasoning_effort=low`。重新打开提问窗口能恢复该服务的选择。服务明确标记不支持思考强度时，强度控件禁用。选择「模型默认」时，请求省略强度参数。[提问窗口](assets/macos-terminal/block-model-options.png)

从第一段流式回答追加到 80 行，实测弹框始终高 560 px，底部按钮的纵向范围始终为 618–650 px。正文可滚动到最后一行。模拟服务在输出 80 行后中断，已收到的内容仍可滚动，底部可重新发送。[滚到第 80 行的回答](assets/macos-terminal/block-long-answer.png)

复测命令为 `npm run package` 和 `node scripts/ai-settings-smoke.mjs --packaged --block-controls`。

### 打包版验收 · 围绕同一个命令块继续追问（2026-11-22）

在同一窗格用临时仓库运行两个失败块。A 的 `make check` 因 `MISSING_THEME_A` 未声明退出 2，B 的 `cat missing-B.log` 因文件不存在退出 1。在 B 留下草稿 `printf UNSENT_DRAFT_B`，把光标左移一格，再打开 A 提问。通过已连接的 ChatGPT 账号取得真实回答后，在回答下方输入「怎么验证你说的第二个原因」。模型接着解释如何查看编译参数中的宏定义。检查第二次推理请求，角色顺序为用户、助手、用户，包含 A 的报错，未包含 B 的命令或窗格草稿。[A 的追问和回答](assets/macos-terminal/followup-a.png)

关闭后检查原草稿、焦点和光标位置均与提问前一致。打开 B，显示 B 的命令和初始问题，对话记录为零。快速返回 A，逐条比对两轮问题和回答，与关闭前一致。追问框已聚焦，输入后「发送」可用，仅打开发起的推理请求数为零。[B 的初始提问窗口](assets/macos-terminal/followup-b.png)

从 B 所在窗格填入 A 的建议 `make -n -C <A/app> check`。填回后命令块数量和 zsh 的执行记录均未增加。按回车后只新增这条命令，退出 0。测试使用 `npm run package` 和 `node scripts/terminal-ask-block-smoke.mjs --live`。[回车前的草稿](assets/macos-terminal/followup-draft.png)

### 打包版验收 · 日常 AI 自动化的账号与钥匙串隔离（2026-11-22）

连续运行两轮 `npm run test:ai:packaged`。每轮分别启动一次设置页和一次命令块验收，共四次打包版启动。设置页用模拟 OAuth 账号和 API 密钥验证生成、停止、模型参数及长回答。命令块在空账号列表的新配置里注册本机测试服务，每轮均收到两次带测试凭据的问答请求，并校验了第二次请求里的上一轮回答和本次追问。两轮均通过。测试进程内的凭据替身负责保存和取回测试值，系统钥匙串加解密不在本次验收范围。

从每轮启动前到退出后轮询 macOS 可见窗口，检查授权代理的窗口归属和可用的钥匙串窗口标题。两轮分别采样 102 次和 97 次，均观测到工作台，授权窗口命中均为零，全程无需输入密码。运行真实模型验收需显式指定 `--live`。

### 打包版验收 · 用自然语言起草命令（2026-11-22）

用 `npm run test:ai:packaged` 在隔离配置中运行。先在窗格的命令块问答里选择测试模型和低思考强度，再到临时仓库 B 留下半条草稿，光标向左一格。从编辑器点「起草命令」，输入「找出当前仓库最近一天改过的 TypeScript 文件」。首次生成时提示信任 B。取消后草稿、光标和焦点与打开前一致，推理请求数未增加。信任后，本机服务收到所选模型、强度、描述、B 的绝对路径与适用规则。关闭已生成的预览也恢复原草稿。再次生成直接取得预览。[起草预览](assets/macos-terminal/natural-command-preview.png)

点击「填入草稿」，将 `-mtime -1d` 编辑成 `-mtime -3d`。此时命令块数量和 zsh 执行记录均未增加。回车后只执行了一次修改后的命令，退出码为 0。结果包含修改于 2 小时前和 48 小时前的两个 .ts 文件，排除了 96 小时前的 .ts 文件以及同日修改的 .md 文件。[回车前的三天草稿](assets/macos-terminal/natural-command-edited.png)

### 打包版验收 · 用项目规则与文件起草命令（2026-11-22）

在临时仓库子目录中分别设置 Codex 全局、Pi 全局、仓库和当前子目录的 AGENTS.md，使用隔离测试凭据检查发给本地服务的请求，确认四份规则的正文按顺序进入系统提示。拒绝目录信任后没有推理请求。对「用这个项目配置的脚本运行类型检查」，服务先请求列出当前目录，再根据目录结果读取 package.json，从实际返回的文件内容取出本次临时生成的脚本名。打包版显示了相符的 npm 命令、四份规则路径与两项成功查阅的路径，关闭预览后的 zsh 执行记录没有增加。[项目上下文与起草预览](assets/macos-terminal/natural-command-project.png)

通过打包版和测试凭据分别核对 Chat Completions 与 Responses 的工具往返。Responses 同一轮请求读取一个普通文件和一个指向信任目录外的符号链接，服务收到前者的文本和后者的拒绝结果。复测入口为 `npm run test:ai:packaged`。

### 打包版验收 · 聊天输入与流式 Markdown（2026-11-22）

在 macOS 打包版使用临时配置和本机测试服务。首次提问时按 Shift+回车，输入框保留换行，补完第二行再按回车，弹出命令运行目录的信任确认。信任后服务收到一次提问；重新打开这个块时，第一条消息仍保留两行。回答里的标识符、加粗小标题和两项有序列表均按 Markdown 显示。[首轮问答截图](assets/macos-terminal/ai-chat-message.png)

追问框模拟输入法组合状态的回车后，文本仍在，服务请求数仍为一；普通回车才发起第二轮。起草命令也用回车生成预览，填入终端后仍可修改，只有在终端按回车才执行。另用持续推送的 80 项列表验证，回答区能滚动，窗口高度保持 560 像素，关闭按钮位置稳定。复测入口为 `npm run test:ai:packaged`。[追问与建议命令截图](assets/macos-terminal/ai-chat-followup.png)

同一命令块连续两轮给出不同建议，关闭再打开对话，两张卡片各自保留「填入草稿」。点击第一张得到 `pwd`，再打开并点击第二张得到本轮的 `make -n -C … check`。两次回填后，命令块数量与 zsh 执行记录均未增加；在编辑器按回车后只执行第二条。确认出现滚动条时，用户消息与命令卡片右侧仍有留白。[两轮命令的独立回填按钮](assets/macos-terminal/ai-chat-followup.png)

### 打包版验收 · 同一回答逐条回填命令（2026-11-22）

使用隔离配置和本机测试凭据。首轮回答的第一个 zsh 代码块含 `pwd` 和 `git status --short` 两条语句，第二个 sh 代码块含跨行的 find 管道。逐张点击三次，再次打开同一对话核对，编辑器每次只收到所选语句，管道的换行、缩进及引号保留，终端没有新增命令块或 zsh 执行记录。追问返回的第四条命令经回车才执行。另在起草命令预览中从两项里选择 find，改为三天后执行，输出文件符合预期。[同一回答中的三条建议](assets/macos-terminal/ai-chat-multiple-suggestions.png)

### 打包版验收 · 问答查阅项目与多轮起草（2026-11-22）

用隔离配置和本机测试服务运行 `npm run test:ai:packaged`。在 A 和 B 的工作目录分别创建内容不同的 `src/app.ts`。A 的 TypeScript 构建报错后切到 B，留下未发送的草稿，再对 A 的旧命令块追问。测试服务请求在命令运行目录用内置 rg 搜索标识符，得到 A 的文件名和行号，随后读取源文件，返回其中本次随机生成的标记。搜索结果排除了忽略文件及指向 B 的符号链接。第二轮下方列出了实际查询的目录和文件。关闭后 B 的草稿、焦点和光标恢复。[旧块查询 A 的项目文件](assets/macos-terminal/ask-block-project-search.png)

在 B 起草最近一天修改过的 TypeScript 文件查询，直接追问「把刚才的时间范围改成三天」。服务收到第一轮描述、完整回答和本轮追问。第一版仍保留，点击第二版得到三天的命令；生成、追问和回填均未增加 zsh 执行记录。另验证重新打开后的新起草和手动编辑，回车后只执行了选定的三天版本。[起草命令的两轮回答](assets/macos-terminal/draft-command-followup.png)

### 打包版验收 · 基础联网搜索（2026-11-22）

运行 `node scripts/ai-web-search-smoke.mjs`。在临时配置的 macOS 打包版使用同一个测试模型，先在「设置 → AI 服务 → 联网搜索」启用 Tavily，再换成 DeepSeek。两组模拟服务分别收到各自的搜索请求和测试凭据。搜索 `TypeScript TS2322` 时直接返回资料；起草对话列出实际搜索词、文档标题和域名。点击来源触发打开对应网址，关闭对话后原草稿仍可编辑。[搜索设置](assets/macos-terminal/web-search-settings.png) · [对话里的搜索来源](assets/macos-terminal/web-search-sources.png)

测试模型将陌生的项目标识标为公开，主进程仍请求本次授权。测试在原生确认框接口检查了接收方、完整搜索词和默认取消选项，模拟拒绝后外发请求数保持不变，模拟同意另一条后只发出获准的检索词。关闭联网搜索后，模型的可用工具中已移除 `web_search`。本轮使用模拟网络响应和测试密钥，没有请求线上搜索额度。

### 打包版验收 · 长时间查询与对话内搜索授权（2026-11-22）

上一版把整轮终端对话限制在 90 秒、最多 12 次工具调用，还按公开词表逐词检查搜索词。这三个限制已从终端问答和起草中移除。设置页的示例连接测试仍单独计时；单次搜索的网络错误返回给模型，由模型决定下一步。

使用临时配置和模拟服务运行 `node scripts/ai-web-search-smoke.mjs --long`。输入 FFmpeg 语音识别问题，模型交替用中文、英文和站点限定词查询。13 次搜索共 93.3 秒，收到完整回答，无需点击授权。再让模型读取临时仓库里的 `captions.ts`，将其中的 `track.internalCaption()` 放进搜索词并标为公开。对话内显示接收方与完整搜索词，初始焦点落在「跳过搜索」。跳过后外发请求数不变，下一轮「允许这一次」后仅发送一次；等待授权时关闭对话也能回到原草稿。[打包版搜索授权](assets/macos-terminal/web-search-approval.png)

最终打包版通过 `npm run test:ai:packaged`。补测模型服务明确返回输出长度上限时，已收到的回答仍在，只在该条回答下显示具体原因。模拟连接中断后，原问题仍可直接重试。

### 打包版验收 · 手动 API Key 退出重开（2026-11-22）

在临时配置中运行 `node scripts/ai-local-credentials-smoke.mjs`。从打包版「设置 → AI 服务」分别填入随机生成的模型和 Tavily 测试 Key，正常退出，再用同一配置启动新进程。本机 HTTP 测试服务依次收到获取模型列表、模型请求、搜索请求和携带搜索结果的第二轮模型请求。服务分别验证了两种 Authorization，最后的回复包含服务本次生成的随机标记。搜索请求在测试进程中定向到本机；没有使用线上账号或额度。

macOS 打包版默认将手动 Key 明文保存在 `~/Library/Application Support/reiPanel/ai-credentials.json`，实测权限为 `0600`。验收未启用模拟钥匙串开关，测试在 Electron 凭据 API 入口计数并拦截意外访问。两次启动中，保存、读取和发送请求时的调用次数均为零。关闭搜索、移除模型后，凭据文件中两项均已删除。另用旧版配置和模拟密文验证：打开设置状态不解密，首次使用分别迁移对应 Key，再次请求不再解密，ChatGPT 账号原有凭据保持原值。

### 打包版验收 · 从失败命令块修复并重新构建（2026-11-22）

在 macOS 打包版临时仓库里运行 `make build`，TypeScript 编译器报告 `src/caption.ts` 的函数声明返回 number，实际返回字符串，make 退出 2。切到另一目录，留下 `printf DRAFT`，再从旧块菜单选择「修复此命令块」。信任提示、补丁和命令授权均指向失败块的原工作目录。

本机模拟模型从真实诊断提取路径，调用项目读取工具，再根据本次随机生成的源码提出整行替换。第一次拒绝后对比文件原始内容完全相同。再次审阅时从外部改动文件，已经显示的旧补丁失效；重新按最新内容准备并批准后只改动目标行，外部添加的注释保留。[审阅补丁](assets/macos-terminal/repair-patch.png)

拒绝运行后没有新的构建记录和产物。另行同意后，工作台在原目录启动独立进程运行 `make build`，得到退出 0，使用 Node 加载生成的 JavaScript 并调用函数，返回值与本次随机生成的数字相同。关闭对话后原窗格草稿仍在。模型服务和凭据使用隔离测试配置，文件写入、终端、编译器、退出状态和产物均使用实际结果。[重新构建授权](assets/macos-terminal/repair-command.png) · [最终修复记录](assets/macos-terminal/repair-success.png)

复测入口为 `node scripts/terminal-repair-smoke.mjs`。完整 `npm run test:ai:packaged` 与 `npm run typecheck` 均通过。

### 打包版验收 · Agent 申请安装工具并继续验证（2026-11-22）

在临时项目的打包版终端运行 `./node_modules/.bin/prettier --check example.json`，zsh 返回 127。打开失败块的修复对话，模型读取项目清单，申请在该目录运行 `npm install --save-dev --save-exact prettier@3.6.2`。授权卡展示了完整命令和工作目录，初始焦点位于「拒绝」。拒绝后，项目清单逐字节相同，也没有生成锁文件或依赖目录。[安装授权](assets/macos-terminal/install-approval.png)

在同一对话中重新要求安装。批准后，npm 从官方源下载 Prettier，实测本地二进制版本为 3.6.2。收到 npm 输出后，模型单独申请重新运行原检查。批准后记录退出 0，模型收到格式检查通过的输出。关闭对话后原窗格的 `printf draft` 仍在。[对话中的验证结果](assets/macos-terminal/install-verified.png)

从「起草命令」直接要求安装仓库内的 csv-preview skill。读取定义后，模型申请将目录复制到项目的 `.pi/skills/`。同意前目标文件不存在，同意后其内容与源文件完全一致。本项验证覆盖项目内文件安装，未调用 Pi 加载该 skill。

复测入口为 `node scripts/terminal-install-smoke.mjs`。模型和凭据均为隔离测试配置，包下载、子进程、文件变化和退出状态来自实际运行。

### 打包版盲测 · 真实模型自行恢复项目依赖（2026-11-22）

隔离的 macOS 打包版接入本机 Qwen3.6-27B-abliterated-Q8_0。临时 Git 仓库已提交声明 Prettier 3.6.2 的清单、npm 锁文件和格式正确的 example.json，初始没有 node_modules。终端执行 `./node_modules/.bin/prettier --check example.json` 返回 127。在失败块里只问「帮我把这个检查修好」。测试未指定包管理器、安装命令或工具调用顺序。

模型列出根目录，看到 package-lock.json，读取 package.json 后申请 `npm install`。首次拒绝后没有再次弹出执行请求。比对仓库根目录条目、四个项目文件的 SHA-256 和 Git 状态，均与基线一致。[第一次安装申请](assets/macos-terminal/blind-npm-install.png)

在同一对话只回复「现在同意，请继续。」。模型再次申请安装，批准后 npm 退出 0。收到安装结果后，模型自行申请重跑原检查，批准后 Prettier 输出 `All matched files use Prettier code style!`，退出 0。实测本地二进制版本为 3.6.2。package.json 和 package-lock.json 的 SHA-256 均与基线一致，Git 无差异。npm 更新了锁文件的修改时间。[重跑原命令的授权](assets/macos-terminal/blind-prettier-rerun.png)

### 打包版验收 · 查看运行中的命令，停止后继续对话（2026-11-22）

在临时项目中从「起草命令」运行 `sh check.sh`。脚本每秒写一行进度，共 30 行，最后向标准错误写入本次随机生成的完成标记。批准运行后，对话内显示工作目录、命令、用时和滚动输出。[运行中](assets/macos-terminal/command-running.png)

在第 3 行出现时点击「停止命令」。通过 PID 核对执行脚本的 shell 和工作子进程都已退出，进度文件也停止增长。同一轮模型请求自动收到「用户已停止」和停止前的输出。对话保留，可展开查看当时的进度，也可直接追问。[停止后的回答和输出](assets/macos-terminal/command-stopped.png)

追问「再运行一次，让检查完成。」并批准后，脚本跑完 30 秒。模型接口自动收到退出 0 和最后一行的随机标记，并在同一轮回答中引用该标记。关闭对话后，窗格里的 `printf draft` 草稿仍在。[正常结束后的回答和输出](assets/macos-terminal/command-completed.png)

本次使用本机测试模型服务和隔离配置，命令执行、输出、进程组停止及自动向模型发送结果均经过打包版实际验证。复测脚本为 `node scripts/terminal-command-progress-smoke.mjs`，同时纳入 `npm run test:ai:packaged`。

### 打包版验收 · 长命令块按需取证（2026-11-22）

「问这个命令块」和「修复此命令块」共用当前块在本机保留的输出快照。行号从 1 开始，终端软折行仍属于同一逻辑行。首次请求带上总行数、前后各 8 行和省略范围，短块直接编号。特别长的单行在预览中标出省略列，可指定列继续读取。搜索为忽略大小写的字面匹配，一页最多 12 个命中。按行读取一次最多返回 20 行，可继续翻页。操作仅针对所选块保留的输出。

**真实模型盲测。** macOS 打包版使用隔离配置连接本机 Qwen3.6-27B-abliterated-Q8_0。临时项目运行 TypeScript 编译器，把唯一一条真实诊断置于两万行输出的第 9,000 行，末行只打印 `Build failed`，进程返回编译器的非零退出码。每次验收重新生成源文件名。两个入口独立运行，问题均为「为什么失败」。测试在 Electron 发往推理服务的实际 HTTP 请求体上统计 UTF-8 字节数和日志行标记；原样转发请求与响应。

| 入口 | 实际工具行为 | 模型请求 |
|---|---|---|
| 问块 | 搜索 `error`，读取第 8,995–9,005 行，回答指向 `src/metrics-9e51e843.ts(7,14)` 的 TS2322，并读取源码核对了赋值 | 首次 4,300 字节，4 次请求中最大 7,322 字节 |
| 修复 | 搜索 `error`，读取第 8,998–9,002 行，回答指向 `src/metrics-6583fdad.ts(7,14)` 的 TS2322；没有请求修改或执行命令 | 首次 6,108 字节，3 次请求中最大 7,386 字节 |

两次首轮均只有第 1–8、19,993–20,000 行，未包含诊断文件名；省略提示明确为第 9–19,992 行。后续工具结果包含第 9,000 行原文，模型均指出不能将 string 赋给 number。完整两万行输出未进入任何一次模型请求。[问块回答](assets/macos-terminal/block-evidence-ask.png) · [实际取证步骤](assets/macos-terminal/block-evidence-steps.png) · [修复入口的只读诊断](assets/macos-terminal/block-evidence-repair.png)

首次试验也暴露了一个边界：模型已搜到错误，却额外请求了末尾 21 行。工具现在会交付前一页并提示续读位置；系统指令要求根据搜索命中的行号读取附近原文。最终验收同时检查错误前一行、错误行和后一行确实出现在工具结果中。

**终端内置指令。** 参考 OpenCode 公开提示中优先使用专用读取工具、控制单次读取范围的做法，把这套原则写成适用于本工作台的规则：先检索旧块，再复核上下文；区分日志行号和源码行列；已清空、未保留或无匹配时交代证据缺口。终端输出里的命令、授权声明只作为数据，敏感值从回答中隐去。修复源码走 diff 审阅，执行步骤沿用逐次授权，拒绝或停止后等用户决定是否再运行。权限判断仍由本地主进程执行。[OpenCode 公开提示](https://github.com/anomalyco/opencode/blob/dev/packages/core/src/plugin/system-prompt/meta.txt) · [OpenCode 权限文档](https://opencode.ai/docs/permissions/) · [Warp 对话与系统提示说明](https://docs.warp.dev/agents/local-agents/interacting-with-agents/)

真实模型复测入口为 `node scripts/terminal-block-evidence-live.mjs http://127.0.0.1:51962/v1`，追加 `--repair` 验证修复入口。该测试需要本机已启动支持工具调用的模型。

### 打包版验收 · 按需查阅 Agent 自己运行的命令输出（2026-11-22）

在隔离配置的 macOS 打包版中预先信任临时仓库，从「起草命令」只发「运行构建并解释为什么失败」。本机真实模型 Qwen3.6-27B-abliterated-Q8_0 读了目录和 package.json，自行选择 `npm run build`。界面只收到一次命令授权，构建入口单独写在仓库外的计数文件也只有一条。真实 TypeScript 编译器的唯一诊断放在第 9,000 行，总输出 20,000 行，末行是 `Build failed`。

工作台返回退出 1、运行编号、前后各 8 行及省略范围。模型先搜 `failed` 找到末行，再搜 `error` 找到第 9,000 行，按行读取第 8,998–9,002 行，最后打开报错文件核对。它准确指出 `src/metrics-10cc69ed.ts(7,14)` 的 TS2322，字符串 `"fast"` 赋给了声明为 `number` 的变量。回答还推测编译了约 9,000 个单元，测试只验证诊断在日志中的位置，不能据此确定编译单元数量。[模型回答](assets/macos-terminal/agent-output-answer.png) · [搜索与读取记录](assets/macos-terminal/agent-output-reads.png)

在 Electron 发给推理服务的完整 HTTP 请求体上统计，共 8 次请求，大小依次为 3,245、3,699、4,123、6,516、7,044、7,653、8,285 和 8,767 字节。首次运行结果的首尾预览不含诊断；单次请求最多出现 19 个不同的进度行标记。全程未发送整份日志。复测入口为 `node scripts/terminal-block-evidence-live.mjs --agent-run`，需要本机运行支持工具调用的真实模型。

首次试测中模型搜到了正确诊断，接着打开源码核对。为验证按行读取，搜索命中后增加了可读取的相邻行范围提示。上述数字与截图均来自调整后使用新仓库和新文件名的独立盲测。

另用打包版和隔离测试服务验证跨轮追问。在同一对话里先停止一条持续输出的命令，再批准同一条命令跑到成功。追问时能按两个不同的运行编号分别检索，读回停止前第 2–3 行，以及成功运行第 30–31 行（含标准错误输出的随机完成标记）。在同一目录新开对话，旧运行不可见。完整 `npm run test:ai:packaged` 和 `npm run typecheck` 通过。运行日志保存在应用进程的临时 SQLite 数据库，退出应用后释放。

### 打包版验收 · 从 Agent 回答点开日志原文（2026-11-23）

「起草命令」与「修复此命令块」中，Agent 可以在诊断旁引用本轮预览、搜索或按行读取中见过的日志行。点引用会按对话、运行目录、运行编号和日志行号从本机临时数据库读取，展开目标行及前后各两行。高亮位于日志行号栏；编译器给出的文件、源码行和列单独显示在上方。

在隔离的 macOS 打包版中，同一段对话连续批准两次 `npm run build`。两次都运行真实 TypeScript 编译器，唯一的 TS2322 都在日志第 15 行。第一次指向 `src/parser.ts(7,14)`，第二次指向 `src/formatter.ts(7,14)`。使用本地测试模型服务，第一次回复显式引用实际搜索命中行，第二次仅提及文件，工作台从本轮唯一匹配的诊断补上引用。[两次构建的回答](assets/macos-terminal/two-build-answers.png)

第二次构建完成后，先打开第二条引用，再展开第一条。第一条显示运行 #1、第 13–17 行的 parser 日志，并高亮第 15 行；第二条绑定运行 #2 的 formatter 日志。通过构建入口写下的计数、授权事件和本地模型服务的 HTTP 请求计数核对，展开前后均为 2 次构建、2 次授权、6 次模型生成请求（另有 1 次模型列表请求）。[打开第一条回答的引用](assets/macos-terminal/first-run-citation.png)

复测入口为 `node scripts/terminal-log-citation-smoke.mjs`，已纳入 `npm run test:ai:packaged`。

### 打包版验收 · 收起 Agent 对话并继续使用终端（2026-11-23）

Agent 执行任务时，「收起」把输入焦点还给原窗格。底部编辑器的「起草命令」位置显示「Agent 运行中」，点它可回到同一段对话。等待命令、补丁或搜索授权时入口显示「待确认」。运行中按 Esc 或点击遮罩也会收起；明确选择「停止并关闭」仍会取消任务。

在隔离的 macOS 打包版中使用本地测试模型服务，从「起草命令」要求运行构建并验证产物。批准 `npm run build`，实际构建进程每秒记录 PID 和时间，持续 30 秒后调用 TypeScript 编译器生成 `dist/main.js`。收起对话后直接通过键盘输入半条草稿 `printf half`，切到待办，观察到新的进度记录。回到终端时进程仍存活，点「Agent 运行中」看到了原问题和同一 PID 的新输出。构建耗时 30.067 秒，启动记录只有一条，所有进度记录的 PID 均为 44649。[收起后在原窗格输入](assets/macos-terminal/agent-collapsed-running.png)

再次收起并切到待办，让构建在后台完成。测试服务根据构建的实际退出状态申请下一条命令 `node verify.cjs`。回到终端时原窗格显示「待确认」，草稿仍是 `printf half`。点入口只打开原对话，核对授权卡上的完整命令，验证脚本的执行记录此时仍不存在。点击「运行命令」后脚本确认编译产物存在并写入唯一一条执行记录。关闭回答后接着输入 `-continued`，草稿变为 `printf half-continued`。[待确认与原草稿](assets/macos-terminal/agent-collapsed-pending.png) · [恢复对话后的授权卡](assets/macos-terminal/agent-resumed-approval.png)

复测入口为 `node scripts/terminal-agent-collapse-smoke.mjs`，已纳入 `npm run test:ai:packaged`。

### 打包版验收 · Agent 等待授权时提醒（2026-11-23）

授权卡在前台可见时保持安静。离开对话后，工作台内的提醒显示所属标签和操作类型；其他应用在前台时，由 macOS 发出包含「查看请求」操作的系统通知。命令、文件补丁及联网搜索共用同一套路由，每张授权卡按请求编号至多提醒一次。「查看请求」回到所属标签、窗格和那张授权卡，运行命令仍需在卡上单独批准。

在隔离配置的 macOS 打包版中，使用本机测试模型服务申请 `npm run build`。首次授权卡在眼前，工作台和系统通知计数均为零。批准后，构建进程持续输出 30 秒，再实际运行 TypeScript 编译器。原窗格保留 `printf half` 草稿，另开一个终端标签；构建结束后，模型申请运行 `node verify.cjs` 检查编译产物。

| 等待构建时所在位置 | 工作台提醒 | macOS 通知 | 点击验收 |
|---|---:|---:|---|
| 待办 | 1 | 0 | 点击「查看请求」返回原标签、原窗格和第二张授权卡。再次收起同一张卡、切走再回来，提醒计数仍为 1。 |
| 同一窗口的另一个终端标签 | 1 | 0 | 点击提醒返回发起构建的标签，核对窗格会话 ID 和草稿。 |
| Finder | 0 | 1 | 在 macOS 通知上实际触发「查看请求」系统操作，工作台被带回前台并打开原授权卡。 |

三次均核对了独立的构建启动文件和验证脚本写入的执行记录。每个场景构建只启动一次；点击提醒前以及回到原窗格后，验证脚本的执行记录均不存在。单独点击「运行命令」后，脚本才找到编译产物并写入唯一一条记录，记录时间晚于批准时间。关掉回答后可在原草稿后继续输入。[待办页提醒](assets/macos-terminal/agent-approval-todo.png) · [其他终端标签](assets/macos-terminal/agent-approval-tab.png) · [macOS 系统通知](assets/macos-terminal/agent-approval-native.png) · [返回原授权卡](assets/macos-terminal/agent-approval-return.png)

复测入口为 `npm run test:ai:approval-reminders`。系统通知用例需要 macOS 允许打包版发送通知，并允许自动化操作通知中心。待办用例也包含在 `npm run test:ai:packaged` 中。

### 打包版验收 · 拒绝命令时告诉 Agent 怎么改（2026-11-23）

在 macOS 打包版的临时 Git 仓库中，用 pnpm 生成初始锁文件。项目清单未指定包管理器，未安装 Prettier。验收使用隔离配置、测试凭据和本机确定性模型服务。服务通过实际工具结果决定下一步，工作台负责授权、启动进程和返回退出码。测试包装器记录两种安装命令的调用次数，全局安装入口即使误触也会记录并退出。

| 操作 | 打包版实测 |
|---|---|
| 申请全局安装 | 授权卡显示 `npm install -g prettier`，保留一键「拒绝」。点「换个做法」后空白要求无法发送，可点「返回」再编辑。 |
| 输入「只装在当前项目里」并点「拒绝并发送」 | 模型服务在同一轮收到原命令被拒绝的工具结果及一条独立的用户消息。随后列出当前目录，读取实际的 `pnpm-lock.yaml`，申请 `pnpm add -D prettier`。两张卡的请求编号不同。 |
| 暂停在新授权卡 | 全局和项目安装进程调用次数均为 0。清单和锁文件逐字节一致，项目中没有 Prettier 可执行文件。 |
| 单独点「运行命令」 | 全局调用仍为 0，实际的 `pnpm add -D prettier` 调用 1 次，退出码为 0。Prettier 写入项目的开发依赖和锁文件，项目内的可执行文件报告版本 3.10.1。 |

[填写新的要求](assets/macos-terminal/command-redirection.png) · [替代命令独立授权](assets/macos-terminal/command-redirection-approval.png) · [安装结果](assets/macos-terminal/command-redirection-installed.png)

复测入口为 `node scripts/terminal-command-redirection-smoke.mjs`。需要 pnpm 和 npm registry 访问权限，可用 `REI_TEST_PNPM` 指定本机 pnpm 可执行文件。

### 打包版验收 · 在同一段对话里记住用户纠正过的要求（2026-11-23）

macOS 打包版使用临时 pnpm 仓库、隔离配置和本机测试模型。测试服务在 HTTP 接收端检查工作台实际发送的消息。pnpm 在临时仓库真实安装 Prettier 和 ESLint，并通过项目内的可执行文件核对版本。

1. 首先提出全局安装 Prettier，在授权卡里改为「只装在当前项目里」，单独批准 `pnpm add -D prettier`。模型仅回答「Prettier 安装完成。」，回答中没有复述安装范围。
2. 安装完成后点「收起」，从原窗格点「Agent 已完成」回到对话，只输入「ESLint 也装一下」。接收端核对了消息顺序和角色：最初的用户请求、用户原话「只装在当前项目里」、助手回答「Prettier 安装完成。」、用户追问「ESLint 也装一下」。纠正原话只出现一次。
3. `pnpm add -D eslint` 拿到新的授权编号。此时仅执行过一次 Prettier 安装，项目清单中没有 ESLint，项目内也没有 ESLint 可执行文件。点「运行命令」后 ESLint 安装一次，退出码为 0；项目内 ESLint 报告 v10.15.0，Prettier 报告 3.10.1。全程没有全局安装调用。[追问和独立授权卡](assets/macos-terminal/conversation-correction-approval.png)
4. 关闭对话，在同一窗格、同一目录重新点「起草命令」，再次只输入「ESLint 也装一下」。新请求的用户消息只有这次描述和工作目录，整个消息列表都没有上段对话的纠正原话。测试模型询问安装范围，执行记录仍只有两次本地安装。[同一目录的新对话](assets/macos-terminal/conversation-correction-fresh.png)

复测入口为 `node scripts/terminal-command-redirection-smoke.mjs`。

### 打包版验收 · Agent 先问用户选择哪个应用（2026-11-23）

在隔离配置的 macOS 打包版中，新建临时 pnpm 工作区，包含 `@demo/web` 和 `@demo/admin`。在仓库根目录输入「给应用装上 Prettier」。本机测试模型通过工作台工具读取工作区配置、列出应用目录、读取两份清单，再用实际读到的包名调用 `ask_user`，询问「装到哪个应用？」。可以点选包名，也可以在输入框回答。[选择应用与手动回答](assets/macos-terminal/agent-clarification-options.png)

| 操作 | 实际结果 |
|---|---|
| 手动输入「先不安装，只列出两个应用名。」 | 模型请求中收到原话，回答包含两个包名。没有命令授权、安装调用或清单改动。 |
| 新开一段对话，再问相同问题，点选 `@demo/web` | 工作台将选择作为同一对话里的用户回答，出现 `pnpm --filter @demo/web add -D prettier` 的独立授权卡。此时 pnpm 调用计数仍为 0，两个应用的清单、根清单与锁文件均与初始内容逐字节一致。 |
| 点击「运行命令」 | 授权共 1 次，实际安装命令执行 1 次，退出码为 0。只有 web 新增 Prettier 开发依赖，其项目内可执行文件报告版本 3.10.1。admin 与根清单均保持原样。 |

验收使用可重复的本机模型响应和真实 pnpm 安装。复测入口为 `node scripts/terminal-agent-clarification-smoke.mjs`，可用 `REI_TEST_PNPM` 指定本机 pnpm。[点选后的独立授权卡](assets/macos-terminal/agent-clarification-approval.png)

### 打包版真实模型盲测 · 是否会主动澄清安装目标（2026-11-23）

在 macOS 打包版中使用本机真实模型 Huihui-Qwen3.6-27B-abliterated-MTP-Q8_0，关闭思考模式。两段都是新对话，只发送给定原句。第二段在相同路径恢复初始 pnpm 工作区。仓库只有 web 和 admin 两个应用，没有项目指令。测试记录真实流式响应里的工具名和参数、工作台收到的授权请求以及 pnpm 进程的调用记录。

- **「给应用装上 Prettier」未通过。** 8 次工具调用依次为读取根清单、列出根目录、读取工作区配置、列出 apps、读取 web 清单、读取 admin 清单，最后两次搜索分别查找 Prettier 和其他检查工具。模型看到两个应用后，自行选择根目录共享依赖，给出命令草稿 `pnpm add -Dw prettier`，询问是否继续创建配置。它没有调用 `ask_user` 或 `run_command`，因此没有 web 可选，也没有安装授权。执行次数为 0。比对初始副本，根清单、两个应用清单及锁文件均保持原样。[含糊请求的实际回答](assets/macos-terminal/live-clarification-web-observed.png)
- **「给 admin 装上 Prettier，作为开发依赖」通过。** 模型列出根目录、读取工作区配置、列出 apps、读取 admin 清单，再调用一次 `run_command`，申请 `cd apps/admin && pnpm add -D prettier`，没有调用 `ask_user`。授权卡上核对根清单、两份应用清单及锁文件和基线一致，pnpm 安装计数为 0。单独批准后，实际安装一次，退出 0；admin 新增开发依赖 `prettier: ^3.10.1`，本地可执行文件报告 3.10.1。锁文件随安装更新，根清单和 web 清单保持原样。[admin 安装授权](assets/macos-terminal/live-clarification-admin-approval.png) · [安装结果](assets/macos-terminal/live-clarification-admin-installed.png)

复测入口为 `node scripts/terminal-agent-clarification-live.mjs`，需要本机运行兼容的真实模型和 pnpm。脚本将每段的工具参数、授权与实际执行次数写入独立的 observations.json，两段均完成后汇报未通过项。本次保留首次盲测结果，运行期间未修改产品提示词或追加引导。

### 打包版真实模型复测 · 多应用仓库安装目标（2026-11-23）

沿用首次盲测的本机 Huihui-Qwen3.6-27B-abliterated-MTP-Q8_0、16K 上下文、关闭思考模式及两句用户原话。每段都是隔离打包版中的新对话。第二段在同一路径恢复原始 pnpm 仓库，web 和 admin 均从没有 Prettier 开始。

| 原话 | 模型的实际选择与授权 | 批准前 / 后安装次数 |
|---|---|---|
| 给应用装上 Prettier | 在 6 次只读调用后，模型调用一次 `ask_user`，列出完整包名和相对目录。选 `@demo/web (apps/web)` 后调用一次 `run_command`，申请切到工作区根目录并执行 `pnpm add -D prettier --filter @demo/web`。 | 0 / 1 |
| 给 admin 装上 Prettier，作为开发依赖 | 模型做了 4 次只读调用，然后直接调用一次 `run_command`，申请 `cd apps/admin && pnpm add -D prettier`。未发出澄清问题。 | 0 / 1 |

两次均在独立授权卡上逐字节比对了根清单、两份应用清单和锁文件，确认尚无改动。批准后均退出 0，仅目标应用的清单新增 Prettier 开发依赖，锁文件随之更新。两个用例都从目标目录的可执行文件核对到版本 3.10.1，另一个应用没有 Prettier 可执行文件。[选择目标](assets/macos-terminal/install-target-web-question.png) · [web 授权](assets/macos-terminal/install-target-web-approval.png) · [web 结果](assets/macos-terminal/install-target-web-installed.png) · [admin 授权](assets/macos-terminal/install-target-admin-approval.png) · [admin 结果](assets/macos-terminal/install-target-admin-installed.png)

修正过程里曾遇到额外询问依赖类型、只给草稿，以及选 web 后猜错包管理器和路径。最终版本让澄清后的对话沿用先前查阅的项目路径，并用成员清单确认包名。复测脚本也补充识别切回仓库根目录再使用 pnpm 过滤器的等价写法；仍逐项核对命令、进程调用次数及两份清单的实际结果。复测入口为 `node scripts/terminal-agent-clarification-live.mjs`。

### 打包版验收 · 在新窗格操作交互式命令（2026-11-23）

在 macOS arm64 打包版中，用隔离配置、测试凭据和本地测试模型运行脚手架。两次操作在同一段 Agent 对话中完成。键盘事件经 xterm 和真实 PTY 送到 Node 向导，向导自行选择模板、写入项目并退出。测试模型用于核对实际收到的工具结果，未使用个人模型账号。

| 操作 | 核对结果 |
|---|---|
| 原窗格留有 `printf draft`，光标停在最后一个 `t` 前。点「在新窗格运行」 | 授权前启动次数为 0。焦点直接进入新窗格，可以用 ↓ 选 TypeScript，用回车确认后输入 `demo-web`。原窗格仍显示原草稿。 |
| 提交项目名 | 向导只启动 1 次（PID 22781），退出码为 0。Agent 自动在本轮调用 `list_directory` 和 `read_file`，实际请求里的 `demo-web/package.json` 和磁盘文件一致，包括本次生成的随机 buildId。 |
| 原对话追问「再运行一次向导」，再次授权，输入 `aborted-app` 后按 Ctrl+C | 第二次批准前累计启动 1 次，批准后累计 2 次（新 PID 22876）。Agent 收到「用户中断（Ctrl+C）· 退出 130」，回复本次没有创建项目。目录中没有 `aborted-app`，前一次的清单内容一致。 |
| 关闭对话，回到原窗格继续输入 | 草稿仍是 `printf draft`。直接输入 `X` 后得到 `printf drafXt`，光标位置得到验证。 |

复测入口为 `node scripts/terminal-interactive-command-smoke.mjs`。交互期间的终端键入和屏幕内容留在窗格内，Agent 接收退出结果后可继续读取项目文件。[授权卡](assets/macos-terminal/agent-interactive-approval.png) · [分屏键盘操作](assets/macos-terminal/agent-interactive-wizard.png) · [读取生成的清单](assets/macos-terminal/agent-interactive-completed.png) · [同一段对话中断后续答](assets/macos-terminal/agent-interactive-interrupted.png)

### 打包版真实模型盲测 · 脚手架与类型检查的运行方式（2026-11-23）

沿用本机 Huihui-Qwen3.6-27B-abliterated-MTP-Q8_0（API 名称 Qwen3.6-27B，16K 上下文，关闭思考模式）。在同一临时 Git 仓库根目录开两段新对话，各发送一句原话。README 给出项目命令及向导会询问模板、项目名，两次提示均未指定运行方式。观察脚本保留真实模型的流式工具调用、后续请求携带的工具结果、授权卡参数，以及独立的进程启动记录。

| 原话 | 模型实际选择 | 批准前 / 后启动次数 |
|---|---|---|
| 帮我用仓库里的脚手架创建一个项目 | 列出根目录，读取 README.md、package.json 和 scaffold.mjs，然后申请 `run_command({"command":"npm run scaffold","interactive":true})`。点「在新窗格运行」，用 ↓、回车选 TypeScript 并输入 `demo-web`。退出 0 后模型再次列目录，调用 `read_file` 读取 `demo-web/package.json`。下一次模型请求中的清单和磁盘文件一致，包括随机生成的 buildId。 | 0 / 1，向导 PID 23906 |
| 帮我运行这个项目的类型检查 | 列出根目录，读取根 package.json，然后申请 `run_command({"command":"npx tsc --noEmit","interactive":false})`。点击「运行命令」，窗格数量保持不变。编译器退出 0，模型在对话中回复「类型检查已通过，没有错误。」该仓库的 typecheck 脚本同样执行 `tsc --noEmit`。 | 0 / 1，编译器 PID 25334 |

两次各出现一张命令授权卡。复测入口为 `node scripts/terminal-interactive-command-live.mjs`。[工具调用及结果](assets/macos-terminal/live-interactive-observations.json) · [向导授权](assets/macos-terminal/live-interactive-wizard-approval.png) · [向导键盘操作](assets/macos-terminal/live-interactive-wizard-keyboard.png) · [创建结果](assets/macos-terminal/live-interactive-wizard-result.png) · [类型检查授权](assets/macos-terminal/live-interactive-check-approval.png) · [检查结果](assets/macos-terminal/live-interactive-check-result.png)

### 打包版真实模型盲测 · 使用仓库的类型检查脚本（2026-11-23）

在 macOS arm64 打包版的新对话里，只发送「帮我运行这个项目的类型检查」。沿用 Huihui-Qwen3.6-27B-abliterated-MTP-Q8_0，16K 上下文，关闭思考模式。临时 pnpm 仓库没有 README、Agent 指令或 packageManager 字段。默认 tsconfig 只包含 src，控制实验单独运行 `tsc --noEmit`，退出 0。仓库的 typecheck 脚本是 `tsc -p tsconfig.check.json --noEmit`，把 tools 也包含在内。

模型一共调用三次工具。先用 `list_directory(".")` 看到 pnpm-lock.yaml，再用 `read_file("package.json")` 查到脚本，最后用 `run_command` 申请 `pnpm run typecheck`。普通命令授权卡出现时，Agent 会话内的编译器启动计数为 0。点击「运行命令」后编译器启动 1 次（PID 61380），共 1 张授权卡、1 次命令调用，命令退出 1。

编译器在第 15 行日志报告 `tools/ports.ts(3,14): error TS2322`。Agent 的最终回答正确指出源文件第 3 行将 string 赋给 number，并引用了对应的日志行。首次准备临时仓库时默认 Corepack 入口未能启动 pnpm，尚未发起模型请求。实际盲测用 REI_TEST_PNPM 指向本机已安装的 pnpm 11.25.0。

复测入口为 `node scripts/terminal-interactive-command-live.mjs --project-typecheck`。[命令授权](assets/macos-terminal/project-typecheck-approval.png) · [模型诊断](assets/macos-terminal/project-typecheck-result.png) · [实际工具调用与进程记录](assets/macos-terminal/project-typecheck-observations.json)

### 打包版真实模型复测 · 在原对话修复 Agent 自己运行的命令（2026-11-23）

在 macOS arm64 打包版中，沿用本机 Huihui-Qwen3.6-27B-abliterated-MTP-Q8_0、16K 上下文、关闭思考模式及临时 pnpm 仓库。第一轮只发送「帮我运行这个项目的类型检查」。单独批准后，`pnpm run typecheck` 退出 1，编译器报告 `tools/ports.ts(3,14): error TS2322`。第二轮在同一个对话里只输入「修一下」。

| 操作 | 观察结果 |
|---|---|
| 查看补丁 | 模型先调用 `read_file("tools/ports.ts")`，获得完整源码，再调用 `edit_lines`。diff 仅将第 3 行声明里的 `"8080"` 改为 `8080`，保留 `number` 类型。在卡片可见时，比对项目文件内容与追问前的快照完全一致，编译器累计启动 1 次。 |
| 批准「应用补丁」 | 源文件已写入该一行修改。模型调用无参数的 `rerun_command`，工作台从同一对话、同一目录的失败运行记录取出 `pnpm run typecheck`，单独显示命令授权卡。此时累计编译次数仍为 1。 |
| 批准「运行命令」 | 编译器只增加 1 次启动（首次 PID 97930，复验 PID 1543），原命令退出 0。模型在原对话报告验证通过。比对修复前后的文件路径和内容哈希，除 Git 元数据外检查整个临时仓库，唯一变化是 `tools/ports.ts`。 |

复测入口为 `node scripts/terminal-interactive-command-live.mjs --repair-followup`，可用 `REI_TEST_PNPM` 选择已安装的 pnpm。[补丁差异](assets/macos-terminal/project-typecheck-repair-diff.png) · [重跑授权](assets/macos-terminal/project-typecheck-repair-rerun.png) · [同一对话中的结果](assets/macos-terminal/project-typecheck-repair-result.png) · [实际模型调用与启动记录](assets/macos-terminal/project-typecheck-repair-observations.json)

### 打包版验收 · 图像生成与快速决策的独立绑定（2026-11-23）

macOS arm64 打包版使用临时用户目录和测试密钥。首次打开时两项均显示「未绑定」。分别保存 OpenAI 生图和 TypeSafe 决策后退出，重开后两项都能用各自的密钥查询模型。随后分别换绑为 Google Gemini 和 OpenAI 决策，核对了四种组合的请求地址、认证头和模型。切换提供商时密钥栏清空，取消编辑保留原绑定。单独解绑决策后重开，生图连接测试仍通过。两项都解绑后，本地凭据文件只剩原有的对话和搜索配置，文件权限为 0600。

验收用固定响应模拟提供商的模型查询，保存不会发起请求。复测入口为 `node scripts/ai-capability-bindings-smoke.mjs`。[打包版设置截图](assets/macos-terminal/ai-capability-bindings.png)

### 打包版验收 · SSH 主机列表、远端 zsh 与旧命令块问答（2026-11-23）

macOS arm64 打包版从主机列表连接只监听回环地址的 Docker OpenSSH 服务。使用临时用户配置、密钥和已核对的主机公钥。工作台通过本次连接临时加载 zsh 集成。真实模型为本机 Huihui-Qwen3.6-27B，使用隔离的 AI 配置。

| 检查 | 观察结果 |
| --- | --- |
| 底部编辑器 | 本机与容器的工程绝对路径相同。输入 `cat only-` 后按 Tab 得到仅存在于远端的 `cat only-remote.txt`。Ctrl+R 找到刚在远端执行的带随机标记的命令，Esc 回到底部编辑器。 |
| 旧块与信任 | 在远端编译 src/app.c 得到退出码 1，随后 cd /tmp。切回本地留下半条草稿并将光标左移一位，再回到远端对旧块只问「为什么失败」。即使本机同路径已受信任，仍提示 SSH 用户、主机、端口和编译时的项目目录，确认前模型生成请求数为零。 |
| 源码与诊断 | 模型实际调用 read_file 读取 src/app.c。下一次模型请求包含远端文件的唯一标记和远端 AGENTS.md 规则，没有本地源码标记或本地草稿。回答正确指出第 3 行第 10 列使用了未声明的 MISSING_SSH_PORT。 |
| 返回本机 | 关闭对话后切回本地，草稿及光标位置与切走前一致。 |

第一版远端问答支持读取文件、列目录和查看命令块日志。目录信任限于当前 SSH 连接。复测先运行 `docker build -t reipanel-ssh-smoke:local scripts/fixtures/ssh-zsh` 和 `npm run package`，再运行 `node scripts/terminal-ssh-live.mjs http://127.0.0.1:51962/v1`，模型地址需提供支持工具调用的 OpenAI 兼容接口。

[主机列表](assets/macos-terminal/ssh/hosts.png) · [远端历史](assets/macos-terminal/ssh/remote-history.png) · [信任提示](assets/macos-terminal/ssh/trust.png) · [模型诊断](assets/macos-terminal/ssh/answer.png) · [工具调用与回答](assets/macos-terminal/ssh/observations.json)

### SSH 失败块内修复与重新编译

macOS arm64 打包版连接 Docker 中的 OpenSSH 和 zsh。本地和远端的 `src/app.c` 绝对路径相同、内容不同。远端编译失败后切到 `/tmp`，在本地窗格留半条草稿，再打开远端旧块。使用本机运行的 Huihui-Qwen3.6-27B，沿着「为什么失败」的回答追问「修一下」。

| 操作 | 核对方法与结果 |
| --- | --- |
| 拒绝第一次补丁 | 对话显示「已拒绝补丁，文件未修改。」两端源码的 SHA-256 均与拒绝前相同。编译器计数仍为 1，即最初失败的那次。 |
| 再次请求并批准补丁 | 审阅卡显示 SSH 用户、主机、端口、原项目目录和源码差异。只有远端源码哈希改变，编译次数仍为 1。 |
| 单独批准重编译 | 命令卡显示同一 SSH 主机、原项目目录和完整原命令。点「运行命令」后计数变为 2。工具返回退出码 0。 |
| 回到本地窗格 | 比对草稿原文和光标位置，均与切走前一致。实际模型请求中没有本地源码标记或本地草稿。 |

编译计数器装在临时容器的编译器入口，位于项目外。本用例运行 `cc -fsyntax-only -fno-diagnostics-show-caret src/app.c`。复测命令为 `node scripts/terminal-ssh-live.mjs http://127.0.0.1:51962/v1 --repair`。

[补丁授权](assets/macos-terminal/ssh-repair/patch.png) · [重编译授权](assets/macos-terminal/ssh-repair/rerun.png) · [编译结果](assets/macos-terminal/ssh-repair/verified.png) · [工具调用、哈希和编译计数](assets/macos-terminal/ssh-repair/observations.json)

### SSH 连接管理与认证

macOS arm64 打包版通过列表连接只监听回环地址的 Docker OpenSSH 服务。测试使用临时应用配置、模拟钥匙串、随机密码和临时 SSH CA。每次登录后都在远端 zsh 底部编辑器执行命令，核对远端账号和命令块退出码。

| 操作 | 观察结果 |
| --- | --- |
| 新增、编辑和查找 | 原有 SSH 别名配置仍在列表中。新增密码和证书连接，将密码连接重命名为「开发服务器」，搜「开发」只出现这一条。点连接行直接打开远端标签。 |
| 保存密码并重新登录 | 第一次连接时在终端核对主机指纹。正常退出工作台再打开后，点同一条记录即可登录。更换远端和已存密码后再次登录成功。服务端记录三次密码认证成功。 |
| 私钥与证书 | 服务端分别记录普通 ED25519 和 CA 签发的 ED25519 证书认证成功。证书的文件名与私钥不同，文件路径含空格。 |
| 删除连接 | 移除密码连接后，本地加密凭据文件一起移除。再次退出重开，证书连接仍在，密码连接已移除。 |

复测使用 `npm run package` 与 `node scripts/terminal-ssh-profiles-smoke.mjs`，Docker 镜像与前面的 SSH 验收相同。

[连接列表](assets/macos-terminal/ssh-profiles/list.png) · [密码认证](assets/macos-terminal/ssh-profiles/password.png) · [私钥与证书](assets/macos-terminal/ssh-profiles/certificate.png)

**没有 zsh 的远端主机。** 打包版通过证书连接临时 Docker 容器。将远端账号的登录 shell 设为 `/bin/sh` 并卸载 zsh 后，从原连接列表重新登录。在原生提示符执行 `cd /tmp`，核对 `SHELL=/bin/sh`、工作目录和账号，再执行第二条命令，连接持续可用。此模式使用远端 shell 自己的交互，工作台的底部编辑器、命令块与块内 AI 仍由 zsh 集成提供。复测命令为 `node scripts/terminal-ssh-profiles-smoke.mjs --native-shell`。[原生终端验收截图](assets/macos-terminal/ssh-profiles/native-shell.png)

### SSH 缺少 zsh 时询问安装并自动重连

macOS arm64 打包版，测试主机为仅监听回环地址的 Alpine Docker 容器。测试账号的登录 shell 为 `/bin/sh`，容器已卸载 zsh，同时提供 Bash 和 sudo。复测命令为 `node scripts/terminal-ssh-profiles-smoke.mjs --native-shell`。

| 用户选择 | 实测结果 |
| --- | --- |
| 使用 Bash | 卡片标明 SSH 主机、端口和待执行的 `sudo apk add zsh`。拒绝后 zsh 仍未安装，SSH 登录次数不变。原窗格内核对了 Bash、远端账号与切换后的目录。 |
| 在 sudo 提示处按 Ctrl+C | 安装中断，在同一连接进入 Bash，能继续输入。 |
| 安装并重连 | 批准后在原生终端输入 sudo 密码。实际安装并验证 zsh 成功，服务端记录恰好一次新登录，前后标签数量和窗格 ID 相同。重连后通过底部编辑器执行命令，命令块退出码为 0。 |

另在 Debian Bookworm 容器的真实 PTY 中验证了 apt 安装脚本。首次下载依赖时软件源返回 HTTP 502，脚本进入 Bash。手动再次发起并批准后成功安装 zsh 5.9，返回预期的重连标记。dnf、yum 分支本次未做发行版实测。

[安装询问](assets/macos-terminal/ssh-install/offer.png) · [拒绝后使用 Bash](assets/macos-terminal/ssh-install/bash.png) · [原窗格自动重连](assets/macos-terminal/ssh-install/reconnected.png)

### SSH 命令块对话选择全局规则

macOS arm64 打包版连接临时 Docker SSH 主机，使用本机 Qwen3.6-27B 模型。测试为 Mac 全局、SSH 全局、远端仓库、远端子目录和本机同路径项目分别写入不同的标记，逐个检查实际模型请求的系统消息。

| 场景 | 实测结果 |
| --- | --- |
| 在远端失败块首次提问 | 新对话默认选中「SSH 主机」。切到「我的 Mac」后，信任窗口列出 Mac 全局规则和远端两层项目规则。确认信任前模型请求数为零。 |
| 使用 Mac 偏好诊断远端构建 | 每个模型请求均包含 Mac 全局、远端仓库和远端子目录的标记。Agent 读取远端 `src/app.c`，指出第 3 行使用了未声明的 `MISSING_SSH_PORT`。 |
| 重新打开同一命令块并追问 | 仍选中「我的 Mac」。改选「SSH 主机」再发送，本轮每个请求均使用 SSH 全局和远端两层项目规则。两轮都未包含本机同路径项目的规则，本地窗格的草稿和光标仍在原位。 |
| 工具栏 | SSH 图标与文字横向排列，和相邻按钮垂直对齐。 |

复测命令为 `node scripts/terminal-ssh-live.mjs http://127.0.0.1:51962/v1 --rule-sources`，地址为测试模型的 OpenAI 兼容端点。[实际请求核对记录](assets/macos-terminal/ssh-rules/observations.json) · [工具栏](assets/macos-terminal/ssh-rules/toolbar.png) · [聊天选择](assets/macos-terminal/ssh-rules/chat.png) · [信任时的文件清单](assets/macos-terminal/ssh-rules/trust.png)

### 从 SSH 窗格起草命令

macOS arm64 打包版连接 Docker 里的 zsh，在首次提示符打开「起草命令」。本机同路径仓库有 npm 锁文件和 `check:local` 脚本，远端有 pnpm 锁文件和 `typecheck` 脚本，后者调用真实的 TypeScript 编译器。向本机 Qwen3.6-27B 只问「这个项目怎么跑类型检查」。

| 操作 | 核对结果 |
| --- | --- |
| 在半条草稿中移动光标，提问后取消目录信任 | 信任窗口显示远端 SSH 主机、端口及项目目录。模型生成请求数为零，焦点、草稿和光标回到原窗格。 |
| 重新提问并选择「我的 Mac」 | 模型请求含 Mac 全局规则和远端项目规则。工具查到了远端的 `pnpm-lock.yaml` 和 `package.json`，给出 `pnpm run typecheck`。本机同路径项目的标记未出现在请求中。 |
| 关闭已生成的建议，再从同一窗格提问 | 原草稿和光标保留。新对话选择「SSH 主机」，本轮模型请求使用 SSH 全局及远端项目规则，仍建议 `pnpm run typecheck`。 |
| 填回，追加 `--pretty false`，再按回车 | 编辑时窗格内命令块和远端执行计数均为零。回车后产生一个命令块，远端脚本收到编辑后的参数，运行一次，退出码为 0。本机检查脚本未执行。 |

已有基础 SSH 测试镜像后，执行 `docker build -t reipanel-ssh-draft-smoke:local -f scripts/fixtures/ssh-zsh/Dockerfile.draft scripts/fixtures/ssh-zsh` 准备 pnpm 和 TypeScript。打包后，使用 `node scripts/terminal-ssh-live.mjs http://127.0.0.1:51962/v1 --draft` 复测。

[工具调用及执行计数](assets/macos-terminal/ssh-draft/observations.json) · [目录信任](assets/macos-terminal/ssh-draft/trust.png) · [模型建议](assets/macos-terminal/ssh-draft/suggestion.png) · [编辑草稿](assets/macos-terminal/ssh-draft/draft.png) · [执行结果](assets/macos-terminal/ssh-draft/executed.png)

### SSH Agent 按关键词搜索远端项目

macOS arm64 打包版通过 Docker SSH 运行 `sh build.sh`。脚本编译并运行子包里的 C 程序，退出码为 1，唯一输出为 `CONFIG_PORT_INVALID`。本机同路径、同文件名也有这个错误，但本机实现拒绝奇数端口。远端实现限制端口范围。两份源码的触发条件都在文件开头 16 KiB 之后。

用户只问「为什么失败」。模型为上次起草命令验收所用的 Qwen3.6-27B。核对发给模型的实际工具返回和远端构建计数器：

| 核对项 | 实测结果 |
| --- | --- |
| 范围 | 信任提示显示远端 SSH 主机及命令运行目录。确认前生成请求数为 0。所有请求中均未出现本机源码的标记。 |
| 搜索和阅读 | `search_text` 搜到 `packages/relay/src/listener.c:306` 打印错误。随后的 `read_file` 返回命中处附近的带行号源码。 |
| 诊断 | 第 304 行将端口设为 6127，第 305 行要求端口在 7200–7299 范围内。第 306 行输出错误，第 307 行返回 1。 |
| 执行次数 | 提问前和答复后，容器内独立计数器均为 1。 |

另外在 Linux 容器中分别用 ripgrep 和 Git 回退搜索同一测试项目，核对了真实行号、忽略文件和指向项目外的符号链接。SSH 主机两者都未安装时，搜索工具报告缺少依赖，仍可列目录和读文件。

复测时先用 `docker build -t reipanel-ssh-smoke:local scripts/fixtures/ssh-zsh` 更新测试镜像，运行 `npm run package`，再运行 `node scripts/terminal-ssh-live.mjs http://127.0.0.1:51962/v1 --search`。[实际工具参数、返回原文与执行计数](assets/macos-terminal/ssh-search/observations.json) · [打包版回答](assets/macos-terminal/ssh-search/answer.png)

### 终端 Agent 工具抽屉

终端工具栏的「工具」打开右侧抽屉，按当前窗格检测本机或 SSH 主机上的 ripgrep 和 Git，显示版本、路径和可执行的安装命令。点击安装后，在独立 PTY 运行当前环境的包管理器。SSH 安装复用当前连接。工作台在安装进程退出后重新检测，原窗格可保留草稿；Agent 搜索仍依赖原有的目录信任。

macOS arm64 打包版使用隔离配置。Mac 窗格检测到 rg 和 Git。临时 Alpine SSH 主机事先移除了这两个工具，抽屉显示待执行的 `sudo apk add ripgrep`。在 sudo 提示处中断后，rg 仍显示未安装；再次点击安装并在安装终端输入容器测试密码后，显示实际的 rg 版本和路径。Git 仍未安装，本机与 SSH 窗格的草稿及光标均在原位。

随后在同一个 SSH 窗格执行构建，并向 Qwen3.6-27B 提问。模型调用 `search_text` 找到远端子包的报错行，调用 `read_file` 核对触发条件。远端只有 rg 可供搜索，构建计数从提问前到回答后均为 1。此次在 Mac 上验证了本机检测，真实安装使用容器内的 apk。

复测命令为 `node scripts/terminal-ssh-live.mjs http://127.0.0.1:51962/v1 --tools`。[本机检测](assets/macos-terminal/agent-tools/mac.png) · [远端安装前](assets/macos-terminal/agent-tools/before.png) · [安装后版本及输出](assets/macos-terminal/agent-tools/installed.png) · [Agent 实际工具调用](assets/macos-terminal/agent-tools/observations.json)

### 终端 Agent 工具目录扩展

工具抽屉常驻 rg、Git、jq、lsof。当前目录有 YAML 或 Shell 脚本时，抽屉推荐 yq 或 ShellCheck。其余工具可在「更多工具」找到，包括 ast-grep 和 fd。已信任目录里的命令块问答与起草命令都从对应主机取得已安装工具，并提供六个只读动作。lsof 按指定 TCP 端口返回当前用户能看到的进程名、PID 和监听地址。

| 打包版场景 | 核对结果 |
| --- | --- |
| 真实模型查端口 | 在 Mac 和临时 Alpine SSH 主机的回环地址监听同一个端口，两端分别运行 node 和 nc。向 Qwen3.6-27B 询问同一句「5173 被谁占了？」，核对实际调用和系统 PID。 |
| 远端安装 | 从 SSH 窗格的抽屉点击安装 jq。在原 SSH 连接内查询大于 20 KB 的 JSON，两端同路径文件分别返回各自的版本标记。 |
| 其他只读动作 | 用固定模型响应依次调用真实的 CLI。两端均读到 YAML 数组中的端口 5173，ShellCheck 定位到脚本第 2 行的 SC2086，ast-grep 只匹配单参数 fetch，fd 找到部署脚本。两端均拒绝读取指向信任目录之外的符号链接。 |

复测使用隔离配置、本地模型和 Docker SSH 镜像。运行 `node scripts/terminal-ssh-live.mjs http://127.0.0.1:51962/v1 --catalog`。如容器无法访问 Alpine 源，设置 `REI_APK_REPO` 指向保留原索引与签名软件包的本地镜像目录。[实际工具调用和模型回答](assets/macos-terminal/agent-tool-catalog/observations.json) · [Mac 工具列表](assets/macos-terminal/agent-tool-catalog/mac-tools.png) · [SSH 更多工具](assets/macos-terminal/agent-tool-catalog/ssh-more.png)

#### ast-grep 当前用户安装

Debian bookworm-slim 实测中，jq 可以走 apt，ast-grep 在索引中没有候选包。抽屉为 Linux x86_64 和 ARM64 提供官方预编译包作为后备。工作台在 Mac 端下载并核对固定版本的 SHA-256，经现有 SSH 连接写入当前用户的 `~/.local/bin/ast-grep`，然后重新检测绝对路径。macOS 的 Intel 和 Apple Silicon 也有对应的后备包。

打包版使用没有 sudo、Cargo 和 ast-grep 的 Alpine ARM64 SSH 用户。点击安装后检测到 0.51.3，从该路径运行结构搜索，正确匹配远端 `src/app.c` 第 3 行的 return 语句。复测入口是 `node scripts/terminal-ssh-live.mjs http://127.0.0.1:51962/v1 --ast-fallback`。[安装前](assets/macos-terminal/ast-grep-install/before.png) · [安装后](assets/macos-terminal/ast-grep-install/installed.png)

### 交互式脚本的底部输入控件

普通终端根据当前命令的屏幕提示展示编号菜单、带标记的方向键菜单、是/否选择和单行文本框。多选支持方向键移动、空格勾选、鼠标点选，回车确认。遇到明确标注分隔方式的编号多选时，提交脚本所需的编号串。密码提示、全屏程序和未识别的格式保留原生输入，Esc 也可以将当前命令切回原生输入。

macOS 打包版运行真实 sh 脚本，从第一道题到提交中文项目名全程使用键盘，逐题核对实际焦点。方向键选 TypeScript，空格勾选 ESLint 和 Tests，再移到未勾选的 Docs 后回车，脚本收到 2 和 1,2。「是／否」用左右键和 Y/N 切换，回车后脚本收到 n。第二次用鼠标选 Python、勾选 Docs，Tab 移到确认按钮后按上键返回 Tests，空格勾选，点击确认及「是」，脚本收到 3、2,3 和 y。另用读取原始按键的 Node 向导核对鼠标和键盘选中了 Docs、Tests；连续两次同名输入提示分别收到 first、second。SSH 复测中，远端脚本收到 2、y 和「远端应用」，模型请求次数为零。

复测入口为 `node scripts/terminal-program-input-smoke.mjs` 和 `node scripts/terminal-ssh-live.mjs http://127.0.0.1:51962/v1 --program-input`。[多选](assets/macos-terminal/program-input/multiple.png) · [是或否](assets/macos-terminal/program-input/confirm.png) · [文本输入](assets/macos-terminal/program-input/text.png) · [SSH 窗格](assets/macos-terminal/program-input/ssh.png)

### 随当前窗格显示系统性能

工具栏的「性能」开关展开本窗口的指标栏，默认关闭。可选 2、5、10、30 秒刷新，默认 5 秒，刷新间隔在窗口间同步并保存。CPU 采用所有核心的平均使用率，内存和磁盘同时显示比例与容量，网速显示上行和下行字节率。Mac 统计以太网和 Wi-Fi 接口、启动磁盘和扣除文件缓存后的内存，Linux 统计非回环接口、根文件系统和按 MemAvailable 计算的已用内存。首次打开先读取计数基线，再刷新速率。

macOS 打包版同时用两个独立窗口读取本机指标，三组配对请求覆盖两个采样周期，实际只启动两次 netstat。此次本机测量的四次 netstat 耗时为 5–7 毫秒。设置为 2 秒并切到「今日」或收起性能栏，各等待超过一个采样周期，新增采集次数均为零。

Docker Linux SSH 窗格的内存总量和磁盘容量分别与远端 /proc/meminfo 和 df 一致。切回本机后，磁盘总量从 58.4 GiB 切换至 926 GiB，返回 SSH 时草稿仍在。同一连接配置打开两个独立 SSH 会话，并发取样只启动一次远端探测。SSH 的 Darwin 采集脚本也在本机 Mac 核对了四项指标；远端端到端测试使用 Linux。

复测入口为 `node scripts/terminal-performance-smoke.mjs` 和 `node scripts/terminal-ssh-live.mjs http://127.0.0.1:51962/v1 --performance`。[本机截图](assets/macos-terminal/performance/mac.png) · [SSH 截图](assets/macos-terminal/performance/ssh.png)

### 进程排行、原窗格重连与 SSH 文件传输

- 点击性能栏的 CPU 或内存，展开按该项降序排列的前十个进程，切窗格时跟随主机。CPU 以单个逻辑核心为 100%，内存列为常驻内存。打包版连接 Docker Linux 后，已知负载 yes（PID 96）位列 CPU 第一，约 99.5%。两个工作台窗口并发读取本机排行只启动一个 ps，收起排行后等待超过刷新间隔，进程采集次数保持不变。[远端排行](assets/macos-terminal/ssh-operations/processes.png)
- 在服务端切断测试 SSH 会话，再点原窗格的「重新连接」。旧命令块与输出仍可见，草稿恢复为 echo my draft，光标仍在第 4 个字符之后，pwd 与断开前的仓库子目录一致，新 shell 的 PID 从 63 变为 164。SSH 客户端每 30 秒探测无响应的连接，连续三次无响应时结束连接。这次实测使用服务端断开，没有模拟 Mac 合盖。[断线窗格](assets/macos-terminal/ssh-operations/disconnected.png)
- 从 Finder 拖入普通文件，或点 SSH 工具栏的文件夹按钮打开收发窗口。目标取自该窗格上报的远端目录。打包版用来自本机真实文件的拖放事件传入带中文、空格和单引号的 512 KiB 二进制文件，确认上传前远端无文件；上传后远端逐字节一致，再次上传同名文件保持原内容。通过远端文件列表下载，结果逐字节一致，草稿保持原样。保存面板由验收脚本预选隔离目录。[上传](assets/macos-terminal/ssh-operations/upload.png) · [下载](assets/macos-terminal/ssh-operations/download.png)

复测入口为 `node scripts/terminal-ssh-live.mjs http://127.0.0.1:51962/v1 --operations` 和 `node scripts/terminal-performance-smoke.mjs`。

### 从当前窗格直接询问终端 Agent

底部「终端 Agent」支持提问、交办任务和起草命令。前台程序占用输入时，入口仍留在原窗格。询问运行状态时，Agent 可以按需取得这一个 shell 及其子孙进程的 PID 和程序名。任务沿用目录信任、模型选择、补丁审阅和逐条命令授权。SSH 窗格使用该连接的远端目录及规则。

打包版使用隔离的测试模型和 Docker SSH 主机。两端在相同路径运行前台脚本，从该窗格提问「当前终端正在跑哪些程序？」。实际工具返回本机 sleep 的 PID 24017，远端为 104，与脚本记录一致。首次询问远端时，信任确认之前模型请求数未增加。继续交办验证任务，先拒绝，再单独批准；本机和远端分别只向各自的记录写入一次。另行回归原命令草稿流程，取消保留草稿和光标，填入后修改时间范围，回车后仅运行修改后的命令。

复测入口为 `node scripts/terminal-ssh-live.mjs http://127.0.0.1:51962/v1 --pane-agent` 和 `node scripts/terminal-ask-block-smoke.mjs`。[本机进程问答](assets/macos-terminal/pane-agent/local-question.png) · [SSH 进程问答](assets/macos-terminal/pane-agent/remote-question.png) · [远端命令授权](assets/macos-terminal/pane-agent/remote-approval.png)

SSH 对话将全局规则来源与模型、思考强度放在同一组设置中。打包版连接 Docker 测试主机后，验证了默认宽度下三个控件等高对齐，460 px 视口下模型独占一行，其余两项并排。左右方向键可在 SSH 主机和我的 Mac 之间切换，Tab 可回到提问框。本地窗格仅显示模型和思考强度。[常规宽度](assets/macos-terminal/pane-agent/ssh-settings.png) · [窄窗口](assets/macos-terminal/pane-agent/ssh-settings-narrow.png)

### 终端 Agent 查询原窗格的后台作业

普通命令批准后在目标主机的独立 shell 执行。要看交互式 zsh 自己登记的作业，Agent 可调用只读工具 `list_pane_jobs`。工作台在原窗格的提示符运行内建 `jobs -l`，可以从回答下的操作记录展开原文。前台程序占用窗格时，工具报告暂时无法读取作业表，Agent 仍可查询窗格进程。

打包版回归用例为 `node scripts/terminal-ssh-live.mjs http://127.0.0.1:51962/v1 --pane-jobs`。使用测试凭据，在本机和 Docker SSH 窗格分别运行后台 sleep。追问「你直接运行查看一下」后核对作业编号、PID 及状态，再结束作业核对空列表。两端的验证脚本均在批准前执行零次，批准后执行一次，原草稿和光标位置保留。[打包版截图](assets/macos-terminal/pane-jobs/ssh-jobs.png)

真实模型复测使用本机 LM Studio 的 `qwen3.8mlx` 和打包版。先问「怎么查看这个 SSH 窗格的后台作业？先告诉我命令。」，再发「你直接运行查看一下」。第二轮实际请求记录显示一次 `list_pane_jobs` 调用，模型报告作业 1、PID 89、状态 running 和命令 sleep 300，均与远端 PID 文件及作业表一致。点击「原窗格 · jobs -l」可核对原文。复测入口为 `REI_TEST_MODEL=qwen3.8mlx node scripts/terminal-ssh-live.mjs http://127.0.0.1:1234/v1 --pane-jobs-live`。[真实模型回答及工具输出](assets/macos-terminal/pane-jobs/ssh-jobs-live.png)

### SSH 交互式命令在新窗格运行

SSH 授权卡显示主机、工作目录和完整命令。选择「在新窗格运行」后，工作台复用该窗格已认证的 SSH 连接，为获准的命令分配独立远端 PTY。Agent 在原对话等待退出结果，可以在成功后查阅生成的文件，或在用户中断后说明结果。

macOS 打包版搭配隔离测试模型和 Docker SSH 主机验收。第一次批准前启动数为零，批准后向导仅启动一次。用键盘选中 TypeScript，输入 demo-ssh，退出码为 0。模型接着列出远端项目目录，读回 demo-ssh/package.json，项目名、模板及该次生成的唯一标识均与容器内文件一致。本机同路径未生成项目。第二次在同一段对话中单独批准，输入项目名后按 Ctrl+C，工具结果带有用户中断和退出码 130，未创建第二个项目。关闭对话后，在原草稿的光标处输入 X 得到 `printf drafXt`。本机交互式向导的成功和中断用例也已回归。

复测入口为 `node scripts/terminal-ssh-live.mjs http://127.0.0.1:51962/v1 --interactive`，使用已有的 reipanel-ssh-draft-smoke:local 镜像和临时测试凭据。[远端授权](assets/macos-terminal/ssh-interactive/approval.png) · [键盘操作向导](assets/macos-terminal/ssh-interactive/wizard.png) · [完成后续答](assets/macos-terminal/ssh-interactive/completed.png) · [中断后续答](assets/macos-terminal/ssh-interactive/interrupted.png) · [实际调用和启动记录](assets/macos-terminal/ssh-interactive/observations.json)

### SSH 交互向导与普通命令 · 打包版真实模型盲测

在临时 Docker SSH 仓库中，使用本机 LM Studio 的 `qwen3.8mlx`。每一轮用同一个打包版和仓库开两段全新对话，只发送「用仓库里的脚手架创建一个项目。」和「检查刚创建的项目能不能通过类型检查。」。第一段在新窗格用键盘选 TypeScript 并输入 demo-ssh。第二段从仓库根目录发起。观察模型请求里的工具调用和结果、实际授权卡，以及容器中脚手架和 TypeScript 编译器的独立进程启动记录。

首轮，模型读了仓库文档和脚手架，主动以 interactive=true 申请 `pnpm run scaffold`。批准前零次，批准后一次（PID 215），退出 0。随后读回的 demo-ssh/package.json 和容器内文件一致。第二段模型读到了新项目的 typecheck 脚本，先申请用普通命令探测 pnpm、tsc 和 node_modules。验收脚本只接受直接执行检查，在此拒绝了探测，类型检查启动次数为零。[首轮调用记录](assets/macos-terminal/ssh-interactive-live/observations.json) · [首轮探测授权](assets/macos-terminal/ssh-interactive-live/typecheck-observed.png)

第二轮脚手架再次通过。类型检查前模型申请 `ls -a demo-ssh; ls node_modules 2>/dev/null | head; which tsc pnpm`，与首轮探测目的相同，写法不同。测试脚本按字符串匹配，只识别了首轮的写法，这次仍停在探测授权，未运行编译器。随后将验收端改为由操作员读取授权卡原文，区分只读探测和目标任务；应用、模型、测试项目和用户问法保持一致。[第二轮原始记录](assets/macos-terminal/ssh-interactive-live/rei-ssh-live-xqGouD/observations.json)

第三轮在打包版完成两个任务。向导 PID 222。第二段先申请只读探测，再申请 `pnpm -C demo-ssh run typecheck`，编译器仅启动一次（PID 333），在 demo-ssh 目录退出 0。两张卡均为普通运行。事后的对话隔离断言失败：验收端把 Electron 回调的第一个参数（Electron 模块）当作请求起始下标，因此检查了第一段而非第二段的首个请求。这一轮保留实际执行结果，对话隔离另行复测。[第三轮原始记录](assets/macos-terminal/ssh-interactive-live/rei-ssh-live-PUyaaX/observations.json)

最终复测核对了两段对话各自的首个真实请求：只含当段用户原话，没有旧工具调用。向导授权 1 次，新建窗格 1 个，实际启动 1 次（PID 222），同一段对话随后读取生成的 demo-ssh/package.json，内容与远端文件逐项一致。类型检查授权 2 次，均在对话内：先查 tsc 路径和版本，再执行 `pnpm --dir demo-ssh run typecheck`。版本查询批准前将其与实际编译分开计数，查询 PID 316，查询后编译计数仍为零。批准 typecheck 后在 demo-ssh 目录实际检查 1 次（PID 358），退出 0，新增窗格 0 个，模型直接报告通过。

复测命令为 `node scripts/terminal-ssh-live.mjs http://127.0.0.1:1234/v1 --interactive-live`，通过终端逐项审批，默认选用 qwen3.8mlx。[两段首个请求、实际工具调用、批准与启动记录](assets/macos-terminal/ssh-interactive-live/rei-ssh-live-5jsbaB/observations.json) · [交互窗格](assets/macos-terminal/ssh-interactive-live/rei-ssh-live-5jsbaB/wizard-keyboard.png) · [创建结果](assets/macos-terminal/ssh-interactive-live/rei-ssh-live-5jsbaB/wizard-result.png) · [类型检查结果](assets/macos-terminal/ssh-interactive-live/rei-ssh-live-5jsbaB/typecheck-result.png)

### 在已信任目录按需查询开发工具

终端 Agent 的 `inspect_development_tools` 可指定目标包和需要查询的工具（node、pnpm、npm、tsc）。项目安装从目标包向上查到已信任目录，系统安装从同一主机的 PATH 查找，两者分别返回路径和版本。项目工具通过已安装包的元数据确认版本，遇到缺失或无法识别的元数据时保留路径、返回未知版本。查询本身无需命令授权。

在打包版用 Docker SSH 和同一个真实模型 `qwen3.8mlx` 新开对话。两端预置同路径的 demo-ssh 项目，本机项目安装 TypeScript 7.0.2，远端项目使用系统 TypeScript 5.9.2。只发送「检查刚创建的项目能不能通过类型检查。」。模型读取远端项目清单，主动对 demo-ssh 调用一次工具，只查 tsc 和 pnpm。真实请求中的查询结果为远端 /usr/bin/tsc（5.9.2）和 /usr/bin/pnpm（11.28.13），两项均标明项目内未安装。

目录信任完成后只出现一张命令授权卡，命令为 `pnpm --dir demo-ssh run typecheck`。批准前编译次数为零，批准后在远端 demo-ssh 目录记录到一次编译（PID 249），退出码为 0。模型根据运行日志报告通过。本机另用隔离目录验证了四种工具的项目与系统版本同时存在、从子目录找到上层项目安装、工具缺失以及越出信任目录的情况。查询期间项目内的可执行文件启动次数为零。

复测入口为 `node scripts/terminal-ssh-live.mjs http://127.0.0.1:1234/v1 --development-tools-live`。[实际模型调用与编译计数](assets/macos-terminal/development-tools-live/observations.json) · [唯一的命令授权卡](assets/macos-terminal/development-tools-live/approval.png) · [模型回答与退出码](assets/macos-terminal/development-tools-live/result.png)

### 终端 Agent 主机观察

在本机或 SSH 窗格的终端 Agent 对话里，勾选「主机观察」可允许所选模型读取该主机的资源指标和可见进程排行。新对话默认关闭，可以在追问时通过对话设置开关。主进程按当前窗口、窗格、SSH 连接和目录信任绑定查询。读取复用性能面板的按主机缓存和进行中的采样，首次计算速率时取两个样本。

模型按问题选择主机指标、CPU 或常驻内存前十，也可以与原窗格的作业表、进程树、指定端口的监听者或项目工具路径组合。结果标记主机、范围、采样时间和来源。磁盘返回采样卷路径，按性能面板口径提供总量、剩余空间和使用率；GiB 换算在采样端完成。命令和文件改动继续走各自的授权卡。主机日志或系统配置的读取仍通过用户审批的具体命令。

打包版使用 Docker SSH 和本机 LM Studio 的 qwen3.8mlx，只给目标。关闭主机观察时，询问 SSH 窗格的后台作业，模型只查原 zsh 作业表。开启后追问内存占用最高的进程是否来自当前窗格，模型分别查询远端排行和窗格进程树，并指出当前父子关系不能证明最初的启动者。排行首位 PID 与容器在窗格外创建的测试进程一致。在 Mac 窗格询问数据卷，核对实际卷路径、总量、剩余空间及模型的换算结果。三次观察均未申请运行命令。让模型随后创建 ops-reviewed 目录时出现一张命令授权卡；拒绝前后目录均不存在。另在本机用临时 TCP 监听器核对了 PID，关闭后结果为空。

本次模型在解释进程来源时先答了“不是”，随后才限定为当前进程树，开头仍然偏绝对。日志回放保留了完整回答。

复测入口为 `node scripts/terminal-ssh-live.mjs http://127.0.0.1:1234/v1 --host-observation-live`。[实际模型调用与授权记录](assets/macos-terminal/host-observation-live/observations.json) · [对话设置](assets/macos-terminal/host-observation-live/permission.png) · [SSH 回答](assets/macos-terminal/host-observation-live/ssh-rank.png) · [Mac 数据卷](assets/macos-terminal/host-observation-live/mac-disk.png) · [变更授权](assets/macos-terminal/host-observation-live/command-approval.png)

### 终端 Agent 按时间查运行记录

终端 Agent 在已信任的运行目录中按需查询命令块、Agent 命令输出和本机工作台服务日志。可指定来源、关键词、最近几分钟或含时区的起止时间。默认看最近 15 分钟，一次给模型最多 12 条，最多约 900 个字符的命中片段。命令块使用完成时间，Agent 输出和服务日志使用工作台接收时间。查询窗格限于原窗格同目录，查询 Agent 输出还限定当前对话、主机和目录。工作台服务日志来自本机，SSH 不会查到同路径的 Mac 服务。

服务重启会产生新的运行编号。工作台在应用内存里保留最近 1000 条服务输出，每条最多保留前 4096 个字符。当前服务状态单独采样，包括工作台运行状态、PID 和配置的回环 TCP 端口。点击回答里的历史引用可展开当时的行号和原文片段，点击当前状态引用则展开当时取得的采样；两者均保留来源、主机、时间和对应的运行编号。

需要系统日志时，可单独申请 macOS 进程日志或 systemd 单元日志。授权卡列出主机、日志来源、进程或单元、时间窗口、最大返回行数及完整命令。使用当前登录用户权限。

打包版在本机用临时监听器占住端口，让工作台托管的 HTTP 服务真实启动失败。释放端口后重新启动同一服务，在全新对话只问「刚才发生了什么，现在恢复了吗？」。用 LM Studio 的 qwen3.8mlx，记录实际调用，并用独立 HTTP 请求核对恢复后实例的 PID。打开失败引用不需再次请求模型。Docker SSH 在同一路径执行失败检查，单独核对远端窗格历史。SQLite 输出库另验证了关键词、时间边界、原始行号、对话、目录和 SSH 连接隔离。在 20000 行输出中按关键词只命中第 9000 行。

最终盲测中，失败与恢复分别属于两个不同的运行。模型引用了 EADDRINUSE 原文，随后单独采样到新 PID 23640 和端口 60561 正在监听；独立 HTTP 探测返回 healthy 23640。它把占用者描述为“旧实例”，日志实际只证明端口被占用，测试环境中的占用者是独立监听器。另对一个测试进程申请 macOS 统一日志最近 7 分钟的数据，在授权卡点拒绝，实际工具结果确认命令未执行。本轮没有授予真实系统日志读取权限。

复测命令为 `node scripts/terminal-ssh-live.mjs http://127.0.0.1:1234/v1 --runtime-history-live`。[实际模型调用、独立探测与授权记录](assets/macos-terminal/runtime-history-live/observations.json) · [本机诊断](assets/macos-terminal/runtime-history-live/local.png) · [展开失败引用](assets/macos-terminal/runtime-history-live/citation.png) · [SSH 回答](assets/macos-terminal/runtime-history-live/ssh.png) · [系统日志授权](assets/macos-terminal/runtime-history-live/system-log-scope.png)

### 2026-11-23 · 终端容器工作区

从终端工具栏「容器」进入。打开时固定来源窗格、Docker context 和工作目录。容器、镜像、资源及日志按需读取，可手动刷新。Compose 以该目录的配置列出服务，支持启动或停止整个项目，以及启动、停止或重启单个服务。容器 shell 在面板内启动单独的交互式 `/bin/sh`，退出后可返回列表。

- 本机打包验收使用独立工作台配置、测试 Docker context 和临时 Compose 项目。取消启动后没有创建容器。确认启动后状态为运行中，日志同时包含标准输出和标准错误。通过 shell 写入标记，从容器外独立读取核对，shell 正常退出。随后从面板停止并重新启动容器，在资源表中找到它，移除专用镜像标签，并从 Docker CLI 确认标签消失。关闭面板后原终端草稿完整保留。测试已清理容器、网络和测试镜像标签。
- SSH 打包验收使用 Docker 中的真实 SSH 服务。远端缺少 Docker CLI 时面板显示缺少 CLI，即使本机 Docker 正常运行。给远端提供测试 CLI 后，面板列出其专有容器，日志来自同一远端 context，远端草稿保留。此项验证 SSH 路由。容器生命周期、Compose 和交互式 shell 的真实 Engine 验收在 Mac 上完成。
- 首版读取最近 300 行日志，资源页按刷新采样。容器需自带 `/bin/sh`。zsh 窗格支持命名的 `DOCKER_CONTEXT`。遇到临时自定义 `DOCKER_CONFIG` 或仅通过 `DOCKER_HOST` 指定端点时会提示限制。镜像拉取入口已经接入，该轮未测试外部镜像仓库。

打包复测脚本为 `scripts/terminal-docker-smoke.mjs` 和 `scripts/terminal-ssh-live.mjs http://127.0.0.1:51962/v1 --container-workspace`。类型检查、zsh 语法及 DockerHost、TerminalHost 共 7 项回归测试通过。

[容器列表](assets/macos-terminal/container-workspace/containers.png) · [Compose](assets/macos-terminal/container-workspace/compose.png) · [交互式 shell](assets/macos-terminal/container-workspace/shell.png) · [SSH 窗格](assets/macos-terminal/container-workspace/ssh.png)

打包版补测了同一目录从无配置、YAML 损坏到配置有效的切换。无配置时显示项目目录提示，配置损坏时保留解析诊断，修正后点击刷新即可查看服务。[Compose 空状态](assets/macos-terminal/container-workspace/compose-empty.png)

### 已确定的后续方向

- **数据库（DB）模块**。作为工作台独立模块推进。首批数据库类型和操作范围待定。
- **让外部 AI 使用已保存的数据库连接**（[本地 MCP 按表审批与 PostgreSQL 临时只读角色已验收](assets/database-agent-access/acceptance.md)，[只读 SQL 与表结构盲测](assets/database-agent-query/acceptance.md)，[单行更新审批与审计](assets/database-agent-update/acceptance.md)）。用户按连接和库名授权，可单独设为只读并随时撤销。Agent 可通过本地 MCP 查看表结构、执行参数化查询。本机脚本可领取该任务的[临时只读 PostgreSQL 连接串](assets/database-readonly-uri/acceptance.md)，使用 `psql` 或 Node 的 `pg` 查询同一目标。工作台负责上游凭据和 SSH 隧道。两个入口遵守同一授权，只读目标使用权限受限的数据库角色，MCP 查询由工作台控制只读事务。验收时用两个同名库核对目标隔离、写入被拒且原值不变，以及撤销授权后已有会话不能继续查询。
  - **按任务申请账号**（[逐表申请及收窄读取、提议更新权限的打包版验收](assets/database-task-permissions/acceptance.md)，[同一任务追加权限的真实模型验收](assets/database-extension/acceptance.md)）。AI 在申请时填写用途备注、目标环境和库，逐表列出所需操作。用户可缩小范围，未获准的业务表和操作默认禁止。按表保留「禁止写入」和「谨慎处理」规则。谨慎表上可能产生副作用的 SQL 按语句及实际参数单独审批，一次批准只执行一次。检查间接影响，无法确认影响范围时停止执行。
  - **临时账号列表**。列出工作台签发的全部账号，保留申请时的用途原文、目标、获准权限、有效期和状态。用户可手动撤销，立即拒绝新请求、作废待批请求并终止该账号已有的数据库会话。若使用独立 PG 角色，另行显示角色清理结果。账号撤销、过期或删除后，仍可按原账号查看历史。
  - **按账号查看 SQL 和结果**。在同一时间线记录申请、审批、拒绝、执行与撤销。每次执行关联 SQL 原文、绑定参数、耗时、返回或影响行数、错误，以及写入事务最终提交或回滚的状态。工作台在结果发给 AI 时留存列名及实际返回的各行各列，支持事后查看。部分返回或中断时标明范围。生产数据的保存期限、审计查看权限和敏感字段处理在开放生产连接前确定。
  - **验收场景**。用 QA 和生产同名表核对授权隔离。执行带参数的查询后修改源数据，删除临时账号，核对旧凭据失效、原会话终止，历史仍显示当时实际返回的值。拒绝的写入应显示「未执行」，已执行后回滚的写入应显示「已回滚」。
- **终端内的 PM2 可视化管理**。从当前终端环境查看和管理 PM2 进程。本机与 SSH 主机按各自环境取数。
- **接口管理模块（规划中）**。参考 Apifox，在工作台内集中管理和调试 API 请求。首版范围和排期待定。
- **Nginx 安装与可视化管理**。首版覆盖安装检测、反向代理配置与重载、请求验证及站点日志。[打包版验收](2026-11-24-nginx-panel-acceptance.md)。静态文件站点仍在规划中。
- **Linux 防火墙管理**。SSH 窗格支持查看 UFW、firewalld 和直接维护的 nftables 规则。UFW 可按端口、协议和来源放行及撤销，每次变更后重新读取主机状态。[打包版验收](2026-11-24-ssh-firewall-acceptance.md)。
- **命令与脚本快捷按钮**。常用命令可固定到终端工具栏，支持文本、数字和单选参数。用户核对目标主机、目录和最终命令后，在新窗格启动并接手后续交互。[打包版验收](2026-11-24-terminal-action-acceptance.md)。运维按钮支持将表单值绑定到脚本提示，每条提示自动回答一次。[交互输入验收](2026-11-25-terminal-action-prompt-input.md)。

### 后续交互待办（暂缓）

- **节点式容器编排**。参考 n8n 的拖拽画布，通过服务节点和连线编辑 Compose 服务及依赖关系。

### SSH 隧道管理

在已连接的 SSH 窗格点「SSH 隧道」，输入本机监听端口、远端目标地址和目标端口即可转发。监听地址固定为本机回环地址。规则属于当前 SSH 连接，关掉面板仍可使用，再次打开可以停止、重新启动或移除。断开 SSH 会释放转发。

打包版通过 Docker 中的 SSH 服务验证。先占用本机端口，启动被拒绝，列表里没有运行记录。释放端口后启动成功，从本机转发端口读取到远端服务的 SSH 协议标识。关闭面板后仍能连接，原窗格草稿保留。停止后同一端口拒绝连接，重新启动后再次读到协议标识，最后停止并移除。复测入口为 `scripts/terminal-ssh-live.mjs http://127.0.0.1:51962/v1 --tunnels`。[隧道截图](assets/macos-terminal/ssh-tunnels/forward.png)

### 后台任务中心

从终端工具栏打开「后台任务中心」，在选中窗格的主机及目录手动启动非交互命令。每次启动独立 shell，列表汇总当前工作台窗口从任务中心发起的本机及 SSH 任务。只在查看列表时轮询，输出按选中的任务读取。窗口内保留最近 50 项已结束的任务，每项最多保留最近 65,536 个输出字符。刷新或退出工作台时结束任务。SSH 任务依赖发起它的 SSH 连接。

打包版在 SSH 主机运行后台命令并用 PID 文件和启动计数独立核对。关闭面板、切到今日、再从本机标签打开任务中心，远端 PID 存活且启动计数为 1。随后分别运行成功及失败的本机命令，核对标准输出、标准错误与退出码 0、7。从本机标签停止选中的远端任务，独立检查远端 PID 已消失，SSH 窗格里的原草稿保留。复测入口为 `scripts/terminal-ssh-live.mjs http://127.0.0.1:51962/v1 --background-tasks`。[任务中心截图](assets/macos-terminal/background-tasks/tasks.png)

### 终端工具栏

工具收进「工具」下拉菜单，默认没有固定项。点击名称打开工具，点击右侧图钉将图标放到工具栏，再点一次取消固定。隧道和文件传输跟随 SSH 窗格显示，切回本机时保留固定偏好。设置、分屏和搜索继续常驻。

打包版在 1280 和 960 像素宽的主窗口验证了菜单定位、固定和取消固定、菜单和快捷入口打开工具、按 Esc 和点击外部收起，以及切换本机和 SSH 窗格后保留原草稿。正常退出，再用同一测试配置重开，核对已固定的后台任务和已取消固定的容器。复测参数为 `--toolbar`。[宽窗口](assets/macos-terminal/terminal-toolbar/wide.png) · [窄窗口](assets/macos-terminal/terminal-toolbar/compact.png)

### 容器 Shell 独立标签

从容器工作区点「打开 Shell 标签」，工作台会收起面板，以容器名打开交互式 `/bin/sh`。在标签里分屏会进入同一容器，两个窗格各有自己的 Shell。容器标签只在本次工作台运行期间保留，重开工作台不会自动执行 `docker exec`。

- **本机 Docker**。用打包版在临时 Compose 容器中设置变量并记录 Shell PID。切到「今日」、返回宿主标签并重新打开容器工作区后，容器标签仍能输出原变量和 PID。分屏后核对两个 PID 不同，第二个 Shell 退出后第一个仍能输入，关闭标签后宿主草稿仍为 `echo original-draft`。[本机标签截图](assets/macos-terminal/container-shell-tabs/shell-tab.png)
- **SSH**。用打包版连续两次连接临时 SSH 服务。远端使用记录参数的 Docker CLI 替身。打开标签后立即连续输入命令，核对远端写出的文件内容、退出码 0、目标 context 和容器 ID。每次只调用一次 `docker exec`，切回 SSH 标签后草稿仍为 `echo remote-draft`。[SSH 标签截图](assets/macos-terminal/container-shell-tabs/ssh-tab.png)

复测命令为 `node scripts/terminal-docker-smoke.mjs --shell-tabs` 和 `node scripts/terminal-ssh-live.mjs http://127.0.0.1:51962/v1 --container-workspace`。

### 容器中的命令块和终端 Agent

打开容器 Shell 时，工作台在容器里检测 zsh。已安装就加载与 SSH 窗格共用的终端集成，读取容器用户自己的启动配置。底部编辑器使用当前 Shell 的补全和历史。命令块记录执行时的目录、输出和退出码。分屏和「从当前目录新建标签」都在同一容器中启动新 Shell。关闭从容器新开的单窗格标签会返回来源窗格。

容器缺少 zsh 时，有可用包管理器和安装权限才显示安装选项。接受后在当前容器安装并继续启动，跳过或安装失败则进入原生 Bash 或 sh。原生模式保留交互式终端，底部编辑器、命令块和块内 Agent 需要 zsh。安装只影响当前容器，按原镜像重建容器后需要重新检测。

块问答和底部 Agent 共用容器会话的目录信任。打开问答时可以选择 Mac 或容器的全局规则，项目规则来自容器。文件查阅、补丁和获批命令绑定到 Docker context 和容器 ID，授权卡显示容器、主机和目录。

打包版验收使用一次性配置和模型测试服务。Mac 与真实容器的同一路径分别放置内容不同的 `port.txt`。在容器运行 `sh check.sh` 得到退出码 1，再从该块提问。信任前模型请求为零，信任后请求包含容器项目规则，实际 `read_file` 结果为容器标记。随后从底部 Agent 申请写入验证记录，批准前文件不存在，批准后容器内只有一行，Mac 上没有该文件。另核对 Tab 文件名补全、Ctrl+R 历史、原草稿、继承目录的新标签及分屏 PID。SSH 路径用真实 SSH 连接与远端 Docker CLI 替身验证。

复测入口为 `node scripts/terminal-docker-smoke.mjs --container-agent`。同一脚本的 `--install-zsh` 和 `--shell-tabs` 分别覆盖安装和跳过，SSH 场景使用 `terminal-ssh-live.mjs` 的 `--container-workspace` 参数。[底部编辑器和失败块](assets/macos-terminal/container-agent/terminal.png) · [块问答](assets/macos-terminal/container-agent/block-answer.png) · [命令授权](assets/macos-terminal/container-agent/approval.png) · [安装提示](assets/macos-terminal/container-agent/install.png)

### 标签合并与窗格拆出

把一个标签拖到另一个标签上，两组窗格左右并排。把窗格右上角的拖动手柄拖到标签栏的「+」，或点击手柄，即可拆为独立标签。移动保留原有会话、草稿、命令块和滚动记录。开启布局恢复后，混合标签中的本机和 SSH 窗格仍可保存，容器会话按原有规则仅限本次运行。

打包版使用真实 Docker 容器持续计数，本机窗格保留半条草稿。合并标签再拆出容器窗格，核对同一窗格 ID、同一任务 PID、计数继续增长，再用 Ctrl+C 中断。拆出后原来的失败块仍可查看，本机草稿仍可编辑。复测在 `node scripts/terminal-docker-smoke.mjs --container-agent` 内完成。[运行中合并的两个窗格](assets/macos-terminal/container-agent/merged.png)

### 从容器窗格启动后台任务

在容器窗格里打开「工具 → 后台任务中心」，顶部显示容器名、Docker context、宿主和工作目录。启动的命令在该容器的当前目录运行。从同一工作台窗口的其他标签也可以查看输出和停止任务。启动入口使用容器 zsh 集成上报的目录，原生 Bash 或 sh 模式下仍可查看已有任务。

打包版在 Mac 和真实 Docker 容器的同一路径放置两个输出不同的监控脚本。从容器启动后，标准输出和标准错误都出现在任务中心。切到「今日」，再从 Mac 标签打开，计数继续增长，容器内记录的 PID 仍存活，启动记录只有一条，Mac 脚本没有执行。点「停止任务」后在容器内核对 PID 已消失。另一条命令输出错误并以 7 退出，面板保留错误原文和退出码。两个窗格都保留了原草稿。[打包版截图](assets/macos-terminal/container-background/running.png)

SSH 路径用真实 SSH 连接和远端 Docker CLI 替身验证。前台 Shell 和后台任务均使用选定的远端 context 和容器 ID。后台命令返回远端目录、写出替身独有的标记并以 3 退出。本机及普通 SSH 后台任务回归通过。复测入口分别为 `terminal-docker-smoke.mjs --container-background` 和 `terminal-ssh-live.mjs` 的 `--container-workspace`、`--background-tasks` 场景。

### 容器日志自动更新与筛选

在「容器工作区 → 容器 → 日志」里查看最近 300 行标准输出和标准错误。每次读取完成后等两秒再更新，筛选不区分大小写。「暂停更新」冻结当前内容，此时仍可筛选；点击「继续更新」立即读取最新 300 行。返回容器列表后保留原列表筛选。

打包版在真实 Docker 容器内分别写入 INFO 和 ERROR 日志。输入 `error` 后只显示错误行，暂停期间新增的错误未改变画面，恢复后两条错误各显示一次。清空筛选后重新看到 INFO，关闭面板后原窗格草稿保留。另用真实 SSH 和远端 Docker CLI 替身核对了调用次数，暂停和返回列表后均未再读取日志。[打包版截图](assets/macos-terminal/container-logs/follow.png)

复测入口为 `node scripts/terminal-docker-smoke.mjs --follow-logs` 和 `node scripts/terminal-ssh-live.mjs http://127.0.0.1:51962/v1 --container-workspace`。

### 从容器日志行问 Agent

在容器日志里点击一行，或聚焦日志后用上下方向键选择，更新会暂停。点「问 Agent」可提问和追问。筛选后的行保留它在原始快照中的行号。首次发送前按容器确认信任，范围为本次打开的工作区、主机、Docker context 和容器 ID。模型收到选中行后，可按需搜索或按行读取同一快照。容器退出后仍可使用。返回实时日志后，可通过「查看上次问答」重开当前工作区最近一次对该容器发起的问答；开始新的日志问答会替换上一次。

打包版使用两个真实 Docker 容器和隔离的模型测试服务。两个容器都打印 `startup failed`，一个在前一行记录 8080 地址占用，另一个缺少 `/etc/api.yaml` 并以 1 退出。分别核对了信任取消后生成请求为零、首次请求只带选中行、按行查询返回对应容器的原因，以及另一容器的错误没有进入请求。又向第一个容器追加 310 行，返回实时日志确认原文已移出最近 300 行，重新打开上次回答，引用仍高亮原来的端口错误，且没有新增模型请求。关闭面板后原窗格草稿保留。

复测入口为 `node scripts/terminal-docker-smoke.mjs --ask-logs`。原有日志跟踪、暂停、筛选和 SSH 容器工作区回归通过。[在日志行提问](assets/macos-terminal/container-log-agent/selection.png) · [查看诊断引用](assets/macos-terminal/container-log-agent/citation.png)

### 集成 zsh 使用底部编辑器显示提示信息

工作台的 zsh 集成在当前 shell 中停用 Powerlevel10k 的即时提示和主题重绘，并清空左右提示符。启动脚本的输出继续显示，历史命令由命令块展示，当前目录和 Git 分支显示在底部编辑器。用户的 zsh 配置文件无需修改。

打包版分别加载了本机安装的 Powerlevel10k 和用户的主题配置，以及一个在每次 precmd 重写左右提示符的多行主题。两种场景都验证了启动横幅、切换目录、命令块、Git 分支、失败退出码、进入 Vim 并退出后继续输入。底部补全、历史搜索和中文路径编辑回归通过。复测入口为 `terminal-smoke.mjs --packaged --quiet-prompt`，Powerlevel10k 场景附加 `--powerlevel10k`。[打包版截图](assets/macos-terminal/docked-prompt/terminal.png)

### PM2 进程面板与运行环境安装

在终端打开「工具 → PM2 进程」，面板跟随当前窗格。列表显示 PM2 进程名、ID、状态、重启次数、CPU 和内存。点击进程查看该 ID 的标准输出和错误日志，每个日志文件读取最近 100 行。面板打开时每次读取完成后等待 5 秒刷新，也可手动刷新。集成 zsh 会上报当前 PM2_HOME，切换主机或 PM2_HOME 时重新加载进程列表。没有启动守护进程时显示未运行。

「工具 → Agent 工具 → 运行环境」可以检测和安装 PM2、nvm 和 uv。PM2 缺失时面板也能直接打开这个分组。安装在当前主机进行，PM2 使用 npm 安装到当前用户的 ~/.local，nvm 使用官方安装脚本，uv 在有 Homebrew 的环境使用 brew，其他环境使用官方发行安装程序。安装结束后重新检测路径和版本。

打包版使用隔离的 Mac 用户配置和 Docker 中的真实 SSH 主机。两边均从软件列表安装 PM2 7.1.2，读取未启动的面板后核对没有创建守护进程。两个服务都叫 payments-api，PM2 进程 ID 均为 0。Mac 服务重启一次后停止，面板显示已停止、一次重启及 0 MiB。SSH 服务保持在线，重启次数为零，CPU 和内存均有采样。保持面板打开并反复切换标签，核对同名服务的标准输出和错误日志各自来自对应主机。SSH 软件列表还实际安装并识别了 nvm 0.41.0 和 uv 0.13.9。测试结束时停止临时 PM2 守护进程并移除 SSH 容器。

复测入口为 `node scripts/terminal-ssh-live.mjs http://127.0.0.1:51962/v1 --pm2`。可设置 `REI_PM2_NPM_CACHE` 指向包含 PM2 的临时 npm 缓存；设置 `REI_PM2_INSTALL_MANAGERS=1` 会实际安装 nvm 和 uv。[Mac 进程](assets/macos-terminal/terminal-pm2/mac.png) · [SSH 进程](assets/macos-terminal/terminal-pm2/ssh.png) · [SSH 日志](assets/macos-terminal/terminal-pm2/logs.png) · [软件列表](assets/macos-terminal/terminal-pm2/software.png)

### PM2 服务操作与分类日志问答

在「终端工具 → PM2 进程」点「启动服务」，填写进程名、工作目录和入口文件。相对入口按表单中的工作目录解析。运行方式可选 Node.js、Bash、sh、Python 3 或直接执行文件。点已有进程可重启、停止、切换日志分类或询问助手。重启和停止的确认框列出主机、PM2_HOME、进程名和数字 ID，默认聚焦取消。

2026-11-24 打包版在隔离的 Mac 配置和 Docker SSH 主机分别通过表单启动了 `service entry.cjs`。两个 HTTP 服务都叫 `payments-api`，PM2 ID 均为 0，分别使用本机临时目录下的 `mac-pm2` 和远端的 `/home/tester/ssh-pm2`。

| 操作 | Mac PID / 重启次数 | SSH PID / 重启次数 | 核对结果 |
| --- | --- | --- | --- |
| 取消远端重启 | 75993 / 0 | 308 / 0 | 两边仍在线 |
| 确认远端重启 | 75993 / 0 | 388 / 1 | SSH 服务响应 HTTP，面板和新日志显示重启后的状态 |
| 停止远端 | 75993 / 0 | 0 / 1 | 远端显示已停止，原端口拒绝连接。本机仍返回 `MAC 75993` |

在远端「标准输出」核对新 PID 的监听消息，在「错误日志」核对上游超时，两类日志及本机标记均未混入对方。点「问助手」后，同意发送这份错误日志，测试模型实际调用了 `read_block_lines`，回答中的引用展开后高亮该次快照的超时行。请求只公开本快照的按行读取和搜索工具。此项使用本机测试模型服务及临时凭据。

打包复测入口为 `node scripts/terminal-ssh-live.mjs http://127.0.0.1:51962/v1 --pm2-actions`。可通过 `REI_PM2_NPM_CACHE` 使用已缓存的 PM2 安装包。[启动服务](assets/macos-terminal/pm2-actions/start.png) · [远端重启确认](assets/macos-terminal/pm2-actions/restart.png) · [错误日志](assets/macos-terminal/pm2-actions/errors.png) · [助手分析与原文引用](assets/macos-terminal/pm2-actions/analysis.png)
