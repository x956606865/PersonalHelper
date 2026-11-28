# 外部 API 与库

## Electron 44.9.x

- 版本：`electron` 44.9.0（devDependency）。
- 窗口相关文档（2026-10-23 经 Context7 查证，v44.9.1）：
  - BaseWindow API：https://github.com/electron/electron/blob/v44.9.1/docs/api/base-window.md
  - 自定义窗口交互（点击穿透）：https://github.com/electron/electron/blob/v44.9.1/docs/tutorial/custom-window-interactions.md
- 已核实的要点：
  - `type: 'panel'`（macOS）：加上 NonactivatingPanel 样式，窗口可浮在全屏应用之上，并出现在所有 Space。
  - `setVisibleOnAllWorkspaces(visible, { visibleOnFullScreen, skipTransformProcessType })`：默认会切换进程类型，导致窗口和 Dock 短暂隐藏。
  - `setAlwaysOnTop(flag, level)`：默认 `floating`；`floating`～`status` 在 macOS Dock 之下，`pop-up-menu` 及以上在 Dock 之上。
  - `setIgnoreMouseEvents(true, { forward: true })`：点击穿透，同时把鼠标移动转发给页面，`mouseleave` 等事件仍可触发；`ignore=false` 时 forward 无效。
  - `setFocusable(false)` 在 macOS 上不会移除已有焦点。

## better-sqlite3 13.0.3

安装注意事项见 README 和 `docs/engineering/storage-spike.md`。

## anser 2.3.5（服务日志 ANSI 颜色）

- 文档：https://github.com/IonicaBizau/anser（Context7 `/ionicabizau/anser`）。devDependency，随渲染层一起打包。
- 用 `Anser.ansiToJson(text, { use_classes: true, remove_empty: true })` 得到分段数据，再用 React 渲染，不用 `ansiToHtml`：页面 CSP 是 `style-src 'self'`，HTML 字符串里的 `style` 属性会被拦截。
- 类名模式下 `fg`/`bg` 是 `ansi-red`、`ansi-bright-green`、`ansi-palette-208`、`ansi-truecolor`（实际颜色在 `fg_truecolor`）。类型声明写的是 `string`，没有颜色时运行时是 `null`。
- 封装在 `src/renderer/lib/log-format.ts`。

## Docker CLI（看板的 Docker 卡片）

- 文档：https://github.com/docker/cli/blob/master/docs/reference/commandline/container_ls.md（Context7 `/docker/cli`，2026-11-13 查证；本机实测 Docker 29.9.3）。
- `docker ps -a --format json`：每行一个 JSON 对象，字段都是字符串：`ID`（12 位短 ID）、`Names`、`Image`、`State`（`running`、`exited` 等）、`Status`（如 `Up 53 minutes (healthy)`）、`Ports`、`Labels`。
- 实测还有 `HealthStatus`（`healthy` / `unhealthy` / `starting` / `none`）；已停止的容器也可能带着 `unhealthy`，判断颜色时只在 `running` 下参考它。
- `Labels` 是一个 `key=value,key=value` 字符串，值里可能有逗号（如 `com.docker.compose.depends_on`）。取 compose 项目用 `com.docker.compose.project=` 前缀匹配，不要按逗号拆成键值对；注意它和 `com.docker.compose.project.working_dir=` 等是不同的键。
- 封装在 `src/main/docker-host.ts`，用 `execFile` 直接执行，不经过 shell。

## lsof 与 Homebrew services（看板的端口、Homebrew 卡片）

- 2026-11-13 以本机实测和命令自带帮助为准（macOS 的 `lsof`，Homebrew 的 `brew services --help`）。
- `lsof -nP -iTCP -sTCP:LISTEN -F pcLn`：每行一个字段，按进程分组：`p<pid>`、`c<命令名>`、`L<用户>`，之后每个监听 socket 一行 `n<地址>:<端口>`（`*:7000`、`127.0.0.1:3000`、`[::1]:3000`）。同一进程的 IPv4 和 IPv6 各占一行，需要按 PID 去重。没有任何监听时退出码是 1。不用 sudo 只能看到当前用户的进程。
- `brew services list --json`：数组，每项有 `name`、`status`（实测有 `started`、`none`，文档还有 `stopped`、`error`、`scheduled`、`unknown`）、`user`、`file`、`exit_code`。
- `brew services start` 会登记为登录时自启；`run` 才是只运行不登记。卡片用的是 `start`。
- 封装在 `src/main/local-tools-host.ts`。

## Google 日历 iCal（作品发售）

见 `docs/engineering/releases-core.md`。

## 滴答清单 Open API（国内版 dida365）

- 用途：TODO-R66～R70 单向导入，代码在 `src/main/dida-import-host.ts`、`src/core/dida-import-rules.ts`。
- 官方文档：https://developer.dida365.com/docs#/openapi（单页应用，WebFetch 读不到；Context7 未收录）。2026-10-23 的要点以真实接口返回为准，见 `workstreams/archive/2026/FTR-2026-10-23-dida-import/NOTES.md`。
- 授权：`https://dida365.com/oauth/authorize` → POST `https://dida365.com/oauth/token`（form 编码，`grant_type=authorization_code`）。token 约 180 天，无 refresh token。
- 接口：`GET https://api.dida365.com/open/v1/project`、`GET /open/v1/project/{id}/data`（只含未完成任务）。返回字段多于文档，解析时只取需要的字段。
- `repeatFlag`：标准 `RRULE:...`，农历为私有的 `LUNAR:FREQ=YEARLY;BYMONTH=m;BYMONTHDAY=d`。`startDate` 为 UTC 时刻，需按任务 `timeZone` 换算。

## 农历换算（ICU 中国历）

- CALENDAR-R29 的农历每年重复用 `Intl.DateTimeFormat('en-u-ca-chinese')` 换算（`src/core/calendar-event-recurrence-dates.ts`）。
- 不要用 `@js-temporal/polyfill` 0.5.1 的 `chinese` 日历：在 Electron 44（ICU 78.2）下会抛 `Unexpected leap month suffix`（2026-10-23 实测）。Node 下能跑通不代表 Electron 可用，相关测试需同时在 test:core（Electron）中运行。

## `@xmldom/xmldom` 0.9.12 与 `parse5` 8.1.1（通用 RSS 阅读器）

- 2026-11-27 经 Context7 查证（`/xmldom/xmldom` 0.9.12、`/inikulin/parse5` 8.1.1）：
  - xmldom 文档：https://github.com/xmldom/xmldom/blob/0.9.12/readme.md
  - parse5 仓库：https://github.com/inikulin/parse5/tree/v8.1.1
- `@xmldom/xmldom`：`new DOMParser({ onError })` 支持自定义错误回调拦截畸形 XML；`new XMLSerializer().serializeToString(node)` 用于 Atom `xhtml` 子树与 OPML XML 序列化。
- `parse5`：`parseFragment(html)` 按 WHATWG HTML 标准解析片段为默认树结构（`DefaultTreeAdapterTypes.ChildNode` / `Element`），用于 RSS/Atom 正文 HTML 清洗与文本提取。渲染层 CSP 禁内联 `style` 属性且 `connect-src 'none'`，清洗时不可保留 `style` 属性或外链脚本。
- 打包注意：`@xmldom/xmldom` 与 `parse5`（含间接依赖 `entities`）随主进程 bundle 内联时，`scripts/build.mjs` 需同步收集其许可证。

## `diff`（jsdiff）9.0.0（Git Diff 与冲突辅助）

- 2026-11-28 经 Context7 查证（`/kpdecker/jsdiff`）：
  - 仓库文档：https://github.com/kpdecker/jsdiff
- devDependency（`9.0.0`，BSD-3-Clause），自带完整 TypeScript 类型声明（`libesm/index.d.ts`）且无 Node 专有依赖，可同时在主进程、`src/core/` 与浏览器渲染端打包运行。
- 常用接口：`structuredPatch`（生成带行列范围的结构化 Hunk）、`diffLines`（按行比对用于三路合并对齐）、`diffWordsWithSpace`（替换行的词级差异高亮）、`parsePatch`（解析 Git 方言 unified diff）。
