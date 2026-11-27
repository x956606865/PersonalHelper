# `1d1d89a` 之后提交全量代码审查报告

- **审查基线**：`1d1d89a`（不含）至 `acbe255`（当前 `HEAD`，共 **16 个提交**）
- **审查日期**：2026-11-27
- **覆盖模块**：
  1. **终端、SSH 文件传输、运维按钮与 Docker Compose 编排**（`5a5b1df`、`42f2918`、`ad530e8`、`5f02877`、`68dd620`、`ac99108`、`45342cd`、`ecec107`）
  2. **工作台会话修复、数据库访问与 Git 本地改动策略**（`7aa30df`、`3228a18`）
  3. **HTTP 工作区、环境并排管理、统一导入与全局表单焦点**（`d81004d`、`c60902d`、`e20a4ab`、`a11aea8`、`b0b002a`）
  4. **离线 RSS / Atom 阅读器**（`acbe255`）
- **自动化检查与前序修复核对**：
  - `tsc --noEmit`：通过（0 错误）
  - 前序审查修复（`7aa30df`）：MCP SDK 内联打包、SSH 数据库隧道自定义 `stream` 保留 TLS SNI、`RemoteShell` 引用计数保活后台任务、cURL 敏感路径分段展开、`database.css` 滚动区焦点内边距等核心问题均已修复到位。
  - UI 规范（[AGENTS.md](file:///Users/natsurei/Documents/ChatGPT/reiPanel/AGENTS.md)）：增量样式无单边色条违规，统一输入框焦点边框 `--field-focus-border` 符合约定。

---

## 审查问题总表

| 编号 | 级别 | 模块 | 问题摘要 | 主要涉及文件 |
| --- | --- | --- | --- | --- |
| R-01 | P1 | RSS 解析 | RSS 2.0 遇前置 `<atom:link>` 丢失原文链接；Atom `xhtml` / `text/html` 未做 HTML 提取且外链空 `<content>` 遮蔽 `<summary>`；未知字符集未捕获 `RangeError` | [rss-feed.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/rss-feed.ts#L23)、[rss-feed.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/rss-feed.ts#L41-L51)、[rss-feed.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/rss-feed.ts#L70-L72) |
| R-02 | P1 | RSS 存储与网络 | 正常退出走 `app.exit()` 不触发 `will-quit`，`rss.sqlite` 从未关闭；`downloadFeed` 默认跟随 30x 重定向可探测本机回环/内网地址 | [rss.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/rss.ts#L88)、[app.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/app.ts#L497-L503)、[rss-feed.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/rss-feed.ts#L57-L59) |
| R-03 | P1 | Compose 编排 | 应用预演在过滤 `Container ` 与 `Working` 前强校验 `event.text`，遇镜像拉取等 `omitempty` 无 `text` 事件直接抛错阻断应用；缺少 `Restarted` 动作映射 | [terminal-compose-impact.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/terminal-compose-impact.ts#L3-L6)、[terminal-compose-impact.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/terminal-compose-impact.ts#L14-L22) |
| R-04 | P1 | Git 模块 | 放行本地改动后，多提交 `cherry-pick` 中途因未提交改动被拒绝时返回 `conflict` 且 `files=[]`，界面误提示“当前提交变为空，通常选择跳过”导致漏挑提交 | [git-runner.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/git-runner.ts#L197-L204)、[git.tsx](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/renderer/pages/git.tsx#L150)、[git.tsx](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/renderer/pages/git.tsx#L280) |
| R-05 | P1 | 终端 / SSH | 传输重连与运维按钮匹配漏检 `config` / `jump` 路由，改密重连被拒而无 `id` 旧配置可能跨环境误匹配；运维弹窗多主机模式被未就绪单机目录阻塞且同内网地址被去重吞并 | [terminal-ssh.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/terminal-ssh.ts#L100-L102)、[terminal.tsx](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/renderer/pages/terminal.tsx#L511-L513)、[terminal-action-dialog.tsx](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/renderer/pages/terminal-action-dialog.tsx#L24-L36)、[terminal-action-dialog.tsx](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/renderer/pages/terminal-action-dialog.tsx#L68-L78) |
| R-06 | P1 | HTTP 环境 | 命中 `credentialKeys` 的普通名变量在界面显示「保密」已勾选并禁用，但落盘仍保存 `secret: false`，脱离原鉴权上下文后按明文展开与导出 cURL | [http-environment.tsx](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/renderer/pages/http-environment.tsx#L30-L36)、[http-environment-manager.tsx](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/renderer/pages/http-environment-manager.tsx#L72-L83) |
| R-07 | P2 | HTTP 请求树 | 右键按下后移出窗口外松开会残留一次性 `mouseup` 监听，下次左键点击误弹旧菜单；搜索结果中的示例项缺少 `LibraryMenu` 无法右键操作 | [http-library.tsx](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/renderer/pages/http-library.tsx#L73-L94)、[http-library.tsx](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/renderer/pages/http-library.tsx#L354-L361) |
| R-08 | P2 | 全局 UI 浮层 | 图标按钮提示浮层测量尺寸前未清除上次靠右边缘残留的 `left` 坐标，长文案先被视口右缘挤压折行导致定位偏移 | [icon-button-hints.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/renderer/components/icon-button-hints.ts#L23-L26) |
| R-09 | P2 | HTTP 导入 | Apifox 相对路径拼为 `'{{key}}/path'` 遇末尾 `/` 产生双斜杠且空基址不报缺少变量；Hoppscotch 多环境含空变量环境时整份拒识，数值 `0` / `false` 被误判为空 | [collections.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/contracts/http-import/collections.ts#L194-L195)、[environments.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/contracts/http-import/environments.ts#L31-L32)、[environments.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/contracts/http-import/environments.ts#L44) |
| R-10 | P2 | SSH 后台传输 | 断线后点击「继续未完成项」未跳过原本标记同名冲突的文件，逐项串行派生无效 `ssh` 进程；`TransferJobs.jobs` 无历史条数淘汰上限 | [terminal-transfer-jobs.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/terminal-transfer-jobs.ts#L34)、[terminal-transfer-jobs.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/terminal-transfer-jobs.ts#L79) |
| R-11 | P2 | RSS 与工程规范 | 多窗口删除当前订阅后 `feedId` 未重置致列表空置；`build.mjs` 漏拷 `@xmldom/xmldom`（及内联 `parse5`）许可证；`ai-wiki/` 未同步新增的 RSS 模块与依赖 | [rss.tsx](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/renderer/pages/rss.tsx#L57-L91)、[build.mjs](file:///Users/natsurei/Documents/ChatGPT/reiPanel/scripts/build.mjs#L48-L59)、[ai-wiki/INDEX.md](file:///Users/natsurei/Documents/ChatGPT/reiPanel/ai-wiki/INDEX.md#L40) |

---

## 一、P1 中高优先级问题详解

### R-01：RSS / Atom 订阅解析在常见源格式下丢失原文链接、混入标签/脚本或遮蔽摘要
- **引入提交**：`acbe255`
- **位置**：
  - [rss-feed.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/rss-feed.ts#L23)
  - [rss-feed.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/rss-feed.ts#L41-L51)
  - [rss-feed.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/rss-feed.ts#L70-L72)
- **根因机制**：
  1. **RSS 2.0 `<atom:link>` 遮蔽 `<link>`**：`children(el, 'link')` 仅比较 `child.localName === 'link'`，忽略命名空间。WordPress、Ghost、Substack 等主流生成器常在 RSS 2.0 `<item>` 内放置 `<atom:link .../>`（自闭合标签，`textContent` 为空）。若其排在 `<link>` 之前，`atom === false` 分支取 `links[0]` 的 `value(linkElement)` 为 `''`；当 `<guid isPermaLink="false">` 时，`link` 直接变为 `null`，阅读页无法显示「打开原文」。
  2. **Atom `type="xhtml"` 与 `type="text/html"` 未走 `plainHtml`**：第 50 行仅当 `content?.getAttribute('type') === 'html'` 时调用 `plainHtml`，其余全部走 `value(content)`（即 `el.textContent`）。遇到符合 RFC 4287 §3.1.1.3 的 `type="xhtml"` 时，不仅所有 `<p>` / `<div>` 段落换行丢失，内嵌 `<style>` / `<script>` 节点的文本也会原样拼入正文；遇到常见的 `type="text/html"`（及 `<title type="xhtml">`）则会把原始 HTML 标签直接显示在界面上。
  3. **空 `<content src="..."/>` 阻断 `<summary>` 回退**：Atom 外链文章按规范使用空元素 `<content type="text/html" src="..."/>` 搭配 `<summary>` 提供摘要（部分 RSS 源也存在空的 `<content:encoded/>` 搭配非空 `<description>`）。由于 `children(entry, 'content')[0]` 返回的是存在的 `Element` 对象，`?? children(entry, 'summary')[0]` 不会执行，导致 `body` 为空串并显示“订阅源未提供正文。”。
  4. **字符集异常未兜底**：第 72 行 `new TextDecoder(charset)` 未包裹 `try/catch`，当响应头或 XML 声明携带非标准或 Node 不支持的编码名时，直接向前端抛出英文 `RangeError`。
- **修复建议**：
  1. 在 RSS 分支优先匹配无命名空间（或文本非空）的 `<link>`，必要时再回退读取 `href` 属性。
  2. Atom 对 `type` 为 `xhtml` 时序列化子元素再送入 `plainHtml`，对 `html` 与 `text/html` 统一走 `plainHtml`；若首选正文节点提取结果为空串，继续回退尝试 `summary` / `description`。
  3. 对 `new TextDecoder(charset)` 增加异常捕获，回退 `utf-8` 或抛出中文可读错误。

---

### R-02：正常退出时 `rss.sqlite` 从未关闭，且 `downloadFeed` 未限制跨网段重定向探测
- **引入提交**：`acbe255`
- **位置**：
  - [rss.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/rss.ts#L88)
  - [app.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/app.ts#L466-L503)
  - [rss-feed.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/rss-feed.ts#L57-L59)
- **根因机制**：
  1. **退出钩子失效**：[app.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/app.ts#L500-L503) 在 `before-quit` 中执行 `event.preventDefault()` 转入 `QuitCoordinator`，清理完成后调用 `app.exit(code)`。Electron 的 `app.exit()` 会直接终止进程而不派发 `will-quit` 事件，因此 [rss.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/rss.ts#L88) 的 `app.once('will-quit', () => store?.close())` 在正常退出流程中永远不会执行（对比 `pinboard.close()`、`database.shutdownAccess()` 等均位于 `quit.close` 回调内）。
  2. **30x 重定向探测本机/内网**：`downloadFeed` 直接调用默认 `fetch(url)`，外部公网订阅 URL 可通过 301/302 重定向跳转至 `http://127.0.0.1:<port>`、`[::1]` 或局域网地址探测本机服务，并通过错误提示回显响应状态码。
- **修复建议**：
  由 `registerRss` 返回 `{ close }` 并在 `quit.close` 中调用关闭连接；在 `downloadFeed` 中使用 `redirect: 'manual'` 逐跳校验目标协议，禁止从公网源重定向至回环、链路本地或私网地址。

---

### R-03：Compose 应用预演对所有 JSON 事件强要求 `text` 字段，遇镜像拉取或无文本事件即报错
- **引入提交**：`5a5b1df`
- **位置**：
  - [terminal-compose-impact.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/terminal-compose-impact.ts#L3-L6)
  - [terminal-compose-impact.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/terminal-compose-impact.ts#L14-L22)
- **根因机制**：
  Docker Compose v2（`pkg/progress/json.go`）中 `Event.Text` 定义为 `json:"text,omitempty"`。当 `--dry-run --progress json up -d` 触发镜像层拉取进度、部分网络/数据卷事件或无文本的 `Working` 事件（以及非 `warning` 级别的 `level: "info"` 日志行）时，JSON 对象不含 `text` 字段。当前实现在第 16–17 行判断 `Container (.+)` 与 `event.status === 'Working'` **之前**，先在第 15 行执行 `if (typeof event?.id !== 'string' || typeof event.text !== 'string') throw new Error('Compose 未返回可识别的预演结果。')`，导致预演直接失败，用户无法应用配置。同时 `actions` 映射未包含 `Restarted`，遇到容器重启会显示英文 `Restarted` 且优先级为 `0`。
- **修复建议**：
  先跳过带 `level` 的非 `warning` 日志对象，再匹配 `Container (.+)` 并忽略 `event.status === 'Working'`，仅对命中目标容器变更的事件校验 `typeof event.text === 'string'`；在 `actions` 中补充 `Restarted: { label: '重启', priority: 3 }`。

---

### R-04：Git 放行本地改动后，多提交 `cherry-pick` 中途因未提交改动停下时误导用户“提交变为空，建议跳过”
- **引入提交**：`3228a18`
- **位置**：
  - [git-runner.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/git-runner.ts#L197-L204)
  - [git.tsx](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/renderer/pages/git.tsx#L150)
  - [git.tsx](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/renderer/pages/git.tsx#L280)
- **根因机制**：
  `3228a18` 移除了写入前的 `dirty` 前置拦截，改由 Git 自行判断冲突。当工作区 `a.txt` 有未提交修改，且用户一次挑选多个提交 `[A, B]`（`A` 不涉及 `a.txt` 已成功提交，`B` 涉及 `a.txt` 被 Git 以 `Your local changes to the following files would be overwritten by merge` 拒绝）时，`.git/sequencer` 已经建立（`status.inProgress === 'cherry-pick'`），但尚未进入三方合并，因此索引无冲突文件（`status.conflicted` 为 `[]`）。
  `GitRunner.failed()` 在第 200 行优先命中 `status.inProgress !== 'none'`，返回 `{ kind: 'conflict', operation: 'cherry-pick', files: [] }`。前端 `RepoView` 与 `ConflictCard` 据 `files.length === 0` 提示「当前提交变为空，通常选择跳过」；若用户按界面建议点击「跳过这一个提交」，提交 `B` 会被静默丢弃。
- **修复建议**：
  当 `status.inProgress !== 'none' && status.conflicted.length === 0` 时，结合 `classifyGitFailure(run.output) === 'dirty'` 标记本地未提交改动阻塞原因，在 `ConflictCard` 中明确提示用户先处理工作区本地改动后再点击「继续」或「中止」，避免误导点击「跳过」。

---

### R-05：SSH 续传与运维按钮的主机匹配漏检 `config` / `jump` 路由，且运维多主机模式存在勾选与禁用缺陷
- **引入提交**：`45342cd`、`ecec107`
- **位置**：
  - [terminal-ssh.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/terminal-ssh.ts#L100-L102)
  - [terminal-host.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/terminal-host.ts#L168-L174)
  - [terminal.tsx](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/renderer/pages/terminal.tsx#L511-L513)
  - [terminal-action-dialog.tsx](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/renderer/pages/terminal-action-dialog.tsx#L24-L44)
  - [terminal-action-dialog.tsx](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/renderer/pages/terminal-action-dialog.tsx#L68-L78)
- **根因机制**：
  1. **主机身份比对偏差**：`SshConnection.transferEndpoint`（`[sshEndpoint(host), host.id, host.auth, host.jump?.auth]`）与 `openAction` 中的 `matches` 均未比对 `host.config` 以及 `host.jump` 的地址与配置（`sshEndpoint(host.jump)`、`host.jump?.config`）。若存在无 `id` 的旧配置或恢复窗格（`!p.ssh.id`），同名 SSH alias 通过不同 `-F` 配置文件或不同跳板机指向测试与生产环境时，可能将文件续传或运维命令发往错误主机；反之，同一已保存主机（相同 `id` 与端点）在轮换密码或更换密钥重连后，又会因 `auth` 变化导致 `reconnectedTransfer` 匹配失败，无法继续未完成传输。
  2. **多主机模式三处耦合问题**：
     - 点击绑定到未连接主机的运维按钮自动发起连接时，弹窗首次渲染 `cwd` 为 `undefined`，第 31 行将 `targets` 初始化为空对象 `{}`；待连接完成后切到「选择多台主机」，该绑定主机自身未被勾选。
     - 第 68 行与第 78 行在 `batch === true` 时仍检查单机窗格的 `!knownDirectory` / `!directory`；若初始窗格未上报远端目录，即使用户取消该主机并勾选其他已就绪主机，「运行所选主机」按钮仍处于禁用状态。
     - 第 24–29 行 `profiles` 以 `sshEndpoint(profile)` 去重，经由不同跳板机访问相同私网地址（如两套环境均为 `root@10.0.0.5:22`）的多台主机会被合并丢失。
- **修复建议**：
  统一提取基于路由拓扑（`id`、`sshEndpoint(host)`、`config`、跳板机路由）的主机匹配函数，将可变凭据引用从续传匹配中解耦；`TerminalActionDialog` 改用 `actionHostKey(profile)` 作为 `profiles` 与 `targets` 的键，初始化时保留绑定主机的 `pane` 并在 `batch` 模式下仅校验 `ready` 而不依赖单机 `knownDirectory`。

---

### R-06：HTTP 环境变量因 `credentialKeys` 显示「保密」已勾选锁定，但实际仍以 `secret: false` 落盘
- **引入提交**：`c60902d`、`e20a4ab`
- **位置**：
  - [http-environment.tsx](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/renderer/pages/http-environment.tsx#L30-L36)
  - [http-environment-manager.tsx](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/renderer/pages/http-environment-manager.tsx#L72-L83)
- **根因机制**：
  当变量名本身不含 `token`/`secret` 等敏感词（如 `client_code`），但被项目或文件夹的鉴权策略引用（命中 `credentialKeys`）时，`EnvironmentFields` 将该行值输入框渲染为 `type="password"`，且「保密」复选框渲染为 `checked={v.secret || confidential} disabled={confidential}`（界面呈现为已勾选且锁死）。然而 `EnvironmentManager.save()` 直接保存 `draft` 原对象，`v.secret` 仍为 `false`。若该变量同时出现在 URL 路径、普通请求头或请求体中，或后续修改了原鉴权绑定，`resolveHttpDraft` 与 `copyableCurl` 会因 `v.secret === false` 将其当作非保密明文处理。
- **修复建议**：
  在 `EnvironmentManager.save()` 落盘前，将命中 `sensitiveKey(v.key) || credentialKeys.has(v.key)` 的变量统一写回 `secret: true`。

---

## 二、P2 低优先级、交互细节与项目规范项

### R-07：HTTP 请求树右键菜单的窗外松开残留与搜索示例项缺失
- **引入提交**：`b0b002a`
- **位置**：[http-library.tsx](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/renderer/pages/http-library.tsx#L73-L94)、[http-library.tsx](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/renderer/pages/http-library.tsx#L354-L361)
- **说明与建议**：
  1. `openRowContextMenu` 在 `event.buttons` 非 `0` 时注册 `window.addEventListener('mouseup', show, { once: true })`。若用户按住右键拖出窗口外松开，`mouseup` 不会触发，导致后续任意一次左键点击在旧坐标弹出上一次的菜单；且菜单已打开时再次右键未先清除旧 `left`/`top` 再测量 `offsetWidth`。建议在 `blur`、`keydown(Escape)` 及新的 `pointerdown` 时取消挂起回调，并在测量前重置坐标。
  2. 搜索状态下的示例命中项 `exampleResult` 未挂载 `LibraryMenu`，导致无法像常规请求树中的示例行一样右键打开操作菜单。

### R-08：图标按钮提示浮层测量前未清除旧坐标导致右缘挤压偏移
- **引入提交**：`e20a4ab`
- **位置**：[icon-button-hints.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/renderer/components/icon-button-hints.ts#L23-L26)
- **说明与建议**：
  当先悬停靠窗口右侧边缘的图标按钮后，`hint.style.left` 保留了接近 `innerWidth` 的坐标，隐藏时未清除。下次悬停文案较长的按钮时，`hint.showPopover()` 会先在右侧极窄剩余空间内折行排版，`getBoundingClientRect()` 测得错误的窄宽与多行高度，造成气泡水平偏离中心或误翻到按钮上方。每次 `showPopover()` 测量前先设置 `hint.style.left = '0px'; hint.style.top = '0px'` 即可。

### R-09：Apifox 与 Hoppscotch 导入细节边界
- **引入提交**：`c60902d`
- **位置**：[collections.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/contracts/http-import/collections.ts#L194-L195)、[environments.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/contracts/http-import/environments.ts#L31-L32)、[environments.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/contracts/http-import/environments.ts#L44)
- **说明与建议**：
  1. `readApifox` 将 `/` 开头的接口路径拼为 `'{{' + key + '}}' + route`，若环境 `baseUrl` 以 `/` 结尾会产生双斜杠 `//`，且多服务环境缺少某服务地址（空串）时不会提示「缺少变量」而是提示「请填写有效的 HTTP 或 HTTPS 地址」；建议改为保留 `/route` 相对路径并设置请求的 `baseUrlVariable: key`。
  2. `standaloneEnvironments` 识别无 `v` 字段的 Hoppscotch 数组时要求**每一项** `rows(e.variables).length > 0`，数组内只要含有一个空变量环境就会整份拒识；且第 44 行 `literal(v.currentValue || v.initialValue || v.value)` 会把数值 `0` 或布尔 `false` 当作空值跳过，建议改为 `literal(v.currentValue) || literal(v.initialValue) || literal(v.value)`。

### R-10：SSH 后台文件传输重连全量重试未跳过同名冲突项，且历史任务无淘汰上限
- **引入提交**：`68dd620`、`ac99108`、`45342cd`
- **位置**：[terminal-transfer-jobs.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/terminal-transfer-jobs.ts#L34)、[terminal-transfer-jobs.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/terminal-transfer-jobs.ts#L79)
- **说明与建议**：
  `TransferJobs.start()` 会跳过带 `conflict` 的同名冲突项，但断线后点击「继续未完成项」（`retry` 未指定单文件 `item`）会对 `job.pending` 全量逐项拉起 `ssh` 进程。若目录传输中本就存在大量选择跳过的同名文件，重连续传会产生大量必败的串行 SSH 调用。建议区分“传输前已跳过的同名冲突”与“传输中断待续传项”，并为 `TransferJobs.jobs` 增加类似 `TerminalHost.trimBackground` 的已完成任务容量裁剪。

### R-11：RSS 多窗口状态同步、打包许可证与 `ai-wiki/` 规范同步
- **引入提交**：`acbe255`
- **位置**：
  - [rss.tsx](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/renderer/pages/rss.tsx#L57-L91)：当前选中的 `feedId` 若在另一窗口被删除，`current` 变为 `undefined`，页面标题回退显示“全部文章”，但列表仍按已删除的 `feedId` 查询而显示为空。建议在 `feedId && view.data && !current` 时将 `feedId` 重置为 `null`。
  - [build.mjs](file:///Users/natsurei/Documents/ChatGPT/reiPanel/scripts/build.mjs#L48-L59)：`acbe255` 新增并由 esbuild 内联进 `dist/main/index.cjs`（含 `.reiupdate` 离线包）的 `@xmldom/xmldom`（及同被内联的 `parse5`）未同步复制许可证到 `dist/third-party/`。
  - [ai-wiki/INDEX.md](file:///Users/natsurei/Documents/ChatGPT/reiPanel/ai-wiki/INDEX.md#L40)：新增的 `RSS` 模块、`rss:*` 通道、`rss.sqlite` 存储文件及第三方依赖 `@xmldom/xmldom` 尚未同步更新至 `ai-wiki/` 下的项目结构、能力清单、配置和外部依赖文档。
