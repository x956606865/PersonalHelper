# `ea0d177` 之后提交全量代码审查报告

- **审查基线**：`ea0d177`（不含）至 `1d1d89a`（当前 `HEAD`，共 **90 个提交**）
- **审查日期**：2026-11-27
- **覆盖模块**：
  1. **HTTP 客户端与通用底座**（`12fbe13`、`3d8986b`、`2471728` 及构建/打包/预加载/通用 UI）
  2. **终端、SSH、主机运维与 Docker Compose 编排**（`0690c5e`、`a9a20eb`..`afa9759`、`18b310b`..`1d1d89a`）
  3. **数据库 PostgreSQL 连接、本地 MCP 网关、临时角色与线协议代理**（`6759024`..`55ec07b`）
- **自动化检查现状**：
  - `tsc --noEmit`：通过（0 错误）
  - `node scripts/test-contracts.mjs`：通过（374 / 374）

---

## 审查问题总表

| 编号 | 级别 | 模块 | 问题摘要 | 主要涉及文件 |
| --- | --- | --- | --- | --- |
| R-01 | P0 | 构建与打包 | `@modelcontextprotocol/sdk/*` 设为 esbuild `external`，导致 Win64 便携版离线升级（`.reiupdate`）启动即崩溃 | [build.mjs](file:///Users/natsurei/Documents/ChatGPT/reiPanel/scripts/build.mjs#L25)、[portable-package.mjs](file:///Users/natsurei/Documents/ChatGPT/reiPanel/scripts/portable-package.mjs#L26-L51) |
| R-02 | P0 | 数据库 MCP | `request_update_connection` / `issueReviewedAccount` 绕过 `aiReadonlyAccount=false`，使单字段更新申请意外获得主账号整库读取权限 | [database-access.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/database-access.ts#L70-L74)、[database-access.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/database-access.ts#L353-L358) |
| R-03 | P0 | 终端 / SSH | “独立”SSH 后台任务仍复用来源窗格 ControlMaster，关闭来源标签即断连失败，且在远端永久泄漏 `setsid` 孤儿进程组 | [terminal-host.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/terminal-host.ts#L500-L503)、[remote-job.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/remote-job.ts#L7-L19) |
| R-04 | P0 | 数据库连接 | SSH 隧道（Unix Socket）+ TLS 组合下，`pg@8.23.1` 将 `options.servername` 覆写为 `undefined`，导致云数据库 TLS SNI 握手失败 | [database.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/database.ts#L29-L36)、[database.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/database.ts#L127-L135) |
| R-05 | P0 | 数据库脚本 | 仓库脚本审批仅校验入口文件字节哈希，未覆盖本地 `import`/`require` 子模块与 `package.json` 映射（跨模块 TOCTOU） | [database-access-script.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/database-access-script.ts#L28-L41) |
| R-06 | P1 | SSH 跳板机 | 跳板机 `via-jump` 对带方括号的 IPv6 目标生成 `[[ipv6]]:port`，且将本地参数错误误报为“无法连接跳板机” | [terminal-ssh.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/terminal-ssh.ts#L38-L62) |
| R-07 | P1 | SSH Cron | 远端无法解析出 IANA 时区名或含 POSIX `CRON_TZ` 时彻底锁死保存；拒绝 `start/step` 语法及未 `trim` 的 `@` 别名 | [terminal-cron.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/contracts/terminal-cron.ts#L17-L34)、[terminal-cron.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/terminal-cron.ts#L89-L91) |
| R-08 | P1 | Nginx 证书 | `sudo` 执行重置 `PATH`，导致 `/opt/homebrew/bin` 或 `/usr/local/bin` 下的 `certbot` / `nginx` 报 `command not found` | [terminal-nginx-certificate.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/terminal-nginx-certificate.ts#L21-L25)、[terminal-nginx-certificate.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/terminal-nginx-certificate.ts#L78-L90) |
| R-09 | P1 | 端口与隧道 | 监听端口未剥离 Linux `ss` 输出的网卡作用域后缀（如 `127.0.0.53%lo`），点击“转发到本机”后校验必败 | [listening-ports.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/listening-ports.ts#L6-L12)、[terminal-tunnels.tsx](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/renderer/pages/terminal-tunnels.tsx#L9-L13) |
| R-10 | P1 | 批量运维 | 多主机批量运行把来源主机目录固化到未连接/`starting` 的目标主机，远端回退 `$HOME` 后不更新 `target.cwd` | [terminal-action-dialog.tsx](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/renderer/pages/terminal-action-dialog.tsx#L29-L40) |
| R-11 | P1 | 文件传输 | SSH 上传在传输完成前删除一次性令牌与待传列表项，失败无法重试且多文件上传会静默漏传并提示成功 | [terminal-files.tsx](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/renderer/pages/terminal-files.tsx#L76-L88)、[terminal-file-transfer.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/terminal-file-transfer.ts#L34-L41) |
| R-12 | P1 | 服务与磁盘 | Systemd 处于 `activating · auto-restart` 崩溃循环时不显示“停止”按钮；`diskMounts` 因单个无权限挂载点 `df` 退出码 `1` 丢弃整表 | [terminal-system-services.tsx](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/renderer/pages/terminal-system-services.tsx#L95-L112)、[terminal-disk.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/terminal-disk.ts#L8-L19) |
| R-13 | P1 | 数据库安全 | 外部单行更新在 `executing` 阶段忽略客户端断连/取消导致幻影提交或孤儿重审卡片；`sslmode=prefer` 遇 `28000` 认证报错会降级明文重连 | [database-access.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/database-access.ts#L614-L635)、[database.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/database.ts#L133-L145) |
| R-14 | P1 | HTTP 客户端 | 「复制为 cURL」在敏感名路径参数（如 `{token}`）含 `{{变量}}` 或 `{{$guid}}` 时二次覆盖标记，丢失前后缀与动态变量 | [http-environment.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/contracts/http-environment.ts#L129-L135)、[http-copy-curl.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/contracts/http-copy-curl.ts#L43-L46) |
| R-15 | P2 | 主进程与脚本 | 主窗口 `Cmd+R` 重载关闭已设自动开启的数据库 MCP 且不恢复；`stopScript` 遇继承管道的脱离进程组孙进程会卡死弹窗 | [app.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/app.ts#L527-L542)、[database-access-script.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/database-access-script.ts#L57-L79) |
| R-16 | P2 | 数据库存储 | SQLite 明文存储 MCP Bearer Token；Wire 流式读取无容量上限地同步写入 `read_batches`；保存账号更新无整行 `xmin` 校验 | [database-access-store.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/database-access-store.ts#L21-L26)、[database-access.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/database-access.ts#L896-L924) |
| R-17 | P2 | Compose 编排 | 多副本 `service_completed_successfully` 误用 `.some()`；多项草稿并存时 `hint` 覆盖校验错误；挂载路径末尾 `/` 未归一化；项目日志时间戳正则过严 | [terminal-compose-health.tsx](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/renderer/pages/terminal-compose-health.tsx#L29)、[terminal-compose-graph.tsx](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/renderer/pages/terminal-compose-graph.tsx#L162-L166)、[terminal-compose-logs.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/terminal-compose-logs.ts#L23) |
| R-18 | P2 | 规范与质量 | `ai-wiki/` 未随新依赖和新 IPC 更新；`database.css` 4 处滚动容器裁切键盘焦点轮廓；`dependencies` 重复打入 `app.asar` 且部分新依赖缺 `LICENSE` 复制；新增逻辑缺 `tests/` 单测 | [ai-wiki/INDEX.md](file:///Users/natsurei/Documents/ChatGPT/reiPanel/ai-wiki/INDEX.md#L40)、[database.css](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/renderer/pages/database.css#L225)、[package.json](file:///Users/natsurei/Documents/ChatGPT/reiPanel/package.json#L51-L60) |

---

## 一、P0 高优先级问题详解

### R-01：`@modelcontextprotocol/sdk/*` 设为 esbuild `external` 破坏 Win64 便携版离线升级
- **引入提交**：`6759024`
- **位置**：
  - [build.mjs](file:///Users/natsurei/Documents/ChatGPT/reiPanel/scripts/build.mjs#L25)
  - [package.mjs](file:///Users/natsurei/Documents/ChatGPT/reiPanel/scripts/package.mjs#L55)
  - [portable-package.mjs](file:///Users/natsurei/Documents/ChatGPT/reiPanel/scripts/portable-package.mjs#L26-L51)
  - [portable-launcher.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/portable-launcher.ts#L7)
  - [portable-layout.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/portable-layout.ts#L23-L24)
- **根因机制**：
  主进程入口 `dist/main/index.cjs` 在所有平台启动时都会顶层同步加载 `DatabaseHost -> DatabaseAccess -> listenDatabaseMcp`，进而执行 `require("@modelcontextprotocol/sdk/server/mcp.js")`。将其列入 `external` 导致两条必现崩溃链路：
  1. **旧底座应用 `0.0.19` `.reiupdate` 崩溃**：`portable-package.mjs` 的 `runtime` 指纹仅包含 Electron 版本与 `better-sqlite3` 指纹，且 `packagePortableUpdate()` 只打包 `dist/{main,core,preload,renderer,web,third-party}`，不包含 `node_modules`。旧版通过校验激活升级槽位后，下次启动因缺少 `@modelcontextprotocol/sdk` 直接抛 `MODULE_NOT_FOUND`。
  2. **新底座未来应用 `0.0.20+` `.reiupdate` 同样崩溃**：升级槽位运行在 `<resources>/app.asar.unpacked/rei-updates/<slot>/dist/main/index.cjs`，其 Node 祖先查找链只会搜索 `app.asar.unpacked/node_modules`（仅解包了 `better-sqlite3`），不会搜索兄弟路径 `app.asar/node_modules`。
- **修复建议**：
  从 [build.mjs](file:///Users/natsurei/Documents/ChatGPT/reiPanel/scripts/build.mjs#L25) 的 `external` 数组中移除 `'@modelcontextprotocol/sdk/*'`，由 esbuild 直接打包进 `dist/main/index.cjs`（如遇可选 peer 依赖 `@cfworker/json-schema` 解析问题，仅将 `'@cfworker/json-schema'` 标为 `external`）。

---

### R-02：数据库 `request_update_connection` 绕过 `aiReadonlyAccount=false` 授予主账号整库读取权限
- **引入提交**：`d94a89a`、`819b8b9`
- **位置**：
  - [database-access.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/database-access.ts#L70-L74)（`readScope`）
  - [database-access.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/database-access.ts#L201-L212)（`validateUpdateScope`）
  - [database-access.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/database-access.ts#L353-L358)（`requestUpdateConnection`）
  - [database-access.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/database-access.ts#L1119-L1127)（`approveUpdateScope`）
  - [database-access.tsx](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/renderer/pages/database-access.tsx#L165-L168)（`GrantCard`）
- **根因机制**：
  当保存的连接未开启 `aiReadonlyAccount`（如高权限应用主账号）时，`target.account` 为 `undefined`，常规 `request_access` 强制创建临时角色做表级/列级隔离。但只要该连接下任意一张表启用了写入策略（`writePolicy = confirm`），客户端即可调用 `request_update_connection` 申请修改某张普通表的单个字段。`requestUpdateConnection` 将 `grant.account` 设为 `target.config.user`。
  在 UI 审批卡片中，「查看读取范围」默认折叠，主按钮文案为「批准所选字段」。用户点击批准后，`readScope()` 仅检查 `if (!lease.grant.account)`，完全忽略 `grant.approved`，将 `target.config.user` 在整库所有非系统 Schema 下的全部表、视图、物化视图和外部表全部开放给 `query_sql`、`read_rows`、`list_tables` 和临时连接串。
- **复现步骤**：
  1. 配置一个 `aiReadonlyAccount = false` 的读写连接（库内含 `orders` 表和敏感表 `users`），仅对 `orders` 开启「写入需确认」。
  2. MCP 客户端调用 `request_update_connection` 申请 `orders.note`，用户在弹窗点击「批准所选字段」。
  3. 客户端使用同一个任务 `id` 调用 `query_sql` 执行 `SELECT * FROM users`，可直接读取整张 `users` 表全部敏感数据。
- **修复建议**：
  对 `grant.requestedUpdates`（及手动签发的 `issueReviewedAccount`）严格收敛读取范围至 `grant.approved` 中的表（若需限制列，须在 `compileAccessSelect` 与 `read()` 中同步增加 AST 列级校验并禁止 `*` 及整表行引用）；若设计意图确实是复用主账号全部读权限，则必须要求连接显式开启账号级只读共享，并在审批卡片默认展开整库可读对象警告。

---

### R-03：关闭来源 SSH 窗格会掐断“独立”后台任务，并在远端永久残留孤儿进程组
- **引入提交**：`18b310b`、`fd3582e`
- **位置**：
  - [terminal-host.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/terminal-host.ts#L261-L285)、[terminal-host.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/terminal-host.ts#L500-L503)
  - [terminal-ssh.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/terminal-ssh.ts#L91-L95)、[terminal-ssh.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/terminal-ssh.ts#L134-L137)
  - [remote-job.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/remote-job.ts#L7-L19)
- **根因机制**：
  1. `startBackground` / `startBackgroundBatch` 底层通过 `SshConnection.channel(..., true)` 复用来源交互窗格的 ControlMaster 套接字 `this.socket`（`ControlPersist=no`），并未建立独立的 SSH 会话。
  2. 关闭来源 SSH 窗格时，`TerminalHost.close()` 直接终止该窗格并执行 `remote.close()` 删除 `mux` 套接字，正在运行的后台任务立即以退出码 `255` 变更为失败状态。
  3. 同时，`launchRemoteJob` 使用 `setsid` 让实际任务脱离了 SSH PTY 控制终端，而外层包装 `sh` 只设置了 `trap 'rm -f "$dir/group"; rmdir "$dir"' EXIT`，未捕获 `HUP`/`TERM` 转发给 `-$group`。Master 断开时只有外层 `sh` 退出并删掉 PID 文件，业务子进程组在远端成为 `PPID=1` 且无法再通过面板停止的永久孤儿进程。
- **修复建议**：
  为 SSH 后台任务创建独立于交互窗格生命周期的专用连接（或开启受控的 `ControlPersist` 并在所有关联后台任务结束后回收），同时在 [remote-job.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/remote-job.ts#L8) 外层监控 shell 中补充 `HUP`/`INT`/`TERM` 信号转发逻辑。

---

### R-04：数据库 SSH 隧道（Unix Socket）+ TLS 组合下 `pg` 抹除 `servername` 导致 TLS SNI 丢失
- **引入提交**：`0690c5e`
- **位置**：
  - [database.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/database.ts#L29-L36)
  - [database.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/database.ts#L112-L135)
- **根因机制**：
  `sslOptions()` 构造了 `{ host: profile.host, servername: profile.host, ... }`，但在启用 SSH 隧道时 `config.host` 被替换为本地 Unix Socket 目录 `/tmp/reipanel-ssh-xxxx`。`pg@8.23.1` 的 `Client.connect()` 检测到 `this.host.indexOf('/') === 0` 时调用 `con.connect(socketPath)`（未传第二个参数 `host`），随后 `Connection.upgradeToSSL(host)` 中 `host === undefined`，`net.isIP(undefined) === 0` 为真，执行 `options.servername = undefined` 将 `sslOptions` 设置的 `servername` 强制覆写清空。Node `tls.connect` 在复用已有 `socket` 且 `servername === undefined` 时不会发送 TLS SNI 扩展，导致连接 Neon、Supabase、RDS Proxy 等强依赖 SNI 的云数据库时握手失败。
- **修复建议**：
  SSH 数据库端口转发改为监听本机 `127.0.0.1` 随机端口，或提供自定义 `stream` 避免触发 `pg` Unix Socket 分支对 `servername` 的覆盖。

---

### R-05：仓库脚本审批仅校验入口文件字节，未覆盖本地依赖模块（跨模块 TOCTOU）
- **引入提交**：`7be66d0`、`cc32bbb`
- **位置**：
  - [database-access-script.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/database-access-script.ts#L20-L41)
  - [database-access.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/database-access.ts#L794-L805)
  - [database-access.tsx](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/renderer/pages/database-access.tsx#L217-L223)
- **根因机制**：
  `verifyEntryModule` 在首个入口模块加载校验通过后立即执行 `hook.deregister()`。由于脚本以本机当前用户权限直接运行（可读写本机文件、访问外网并持有 `DATABASE_URL`），若入口脚本 `import './helper.mjs'` 或通过 `package.json` `"imports"` 引用其他本地文件，Agent 可将恶意逻辑放在子模块中，或在发起申请后、用户点击批准前篡改子模块，既不展示在审批源码视图中，也不会触发 `revision` 变更或运行时阻断。
- **修复建议**：
  保留 `registerHooks` 不提前注销，在快照阶段递归解析或拦截所有非 `node_modules`（或工作目录内全部）本地模块文件并纳入哈希锁定与源码审阅；若只锁定入口文件，须在审批卡片显著位置提示该安全边界。

---

## 二、P1 中优先级问题详解

### R-06：SSH 跳板机对带方括号的 IPv6 目标生成 `[[ipv6]]:port` 且误报故障阶段
- **引入提交**：`afa9759`
- **位置**：[ssh.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/contracts/ssh.ts#L6)、[terminal-ssh.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/terminal-ssh.ts#L38-L62)
- **机制与建议**：`sshHostSchema` 允许 `root@[fd00::10]`，OpenSSH 展开 `ProxyCommand` 的 `%h` 时保留方括号，`via-jump` 第 58 行 `-W "[$1]:$2"` 会拼出 `[[fd00::10]]:22`，OpenSSH 直接报 `Bad stdio forwarding specification` 退出；第 61 行因不匹配 `"stdio forwarding failed|open failed:"` 将失败归因为 `jump`，前端误报“无法连接跳板机”。建议先剥离 `$1` 外层 `[` `]` 后再按需包裹。

### R-07：Cron 面板在无法识别 IANA 时区的主机上锁死保存，且表达式校验过窄
- **引入提交**：`b18c2c8`
- **位置**：[terminal-cron.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/contracts/terminal-cron.ts#L17-L34)、[terminal-cron.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/terminal-cron.ts#L38-L43)、[terminal-cron.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/terminal-cron.ts#L89-L91)、[terminal-cron.tsx](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/renderer/pages/terminal-cron.tsx#L44-L53)
- **机制与建议**：
  1. 当远端 `/etc/localtime` 为普通拷贝文件而非软链，且无 `/etc/timezone` 与 `timedatectl`（如 Alpine/Rocky/容器环境）时，探测返回 `zone = ''`（或遇到已有 POSIX `CRON_TZ=UTC-8`）。`nextCronRuns` 在此时直接抛错，前端 `disabled={... || !!next?.error}` 与后端 `save` 同步调用 `nextCronRuns` 共同导致除 `@reboot` 外无法新增或修改任何定时任务。建议将“语法校验”与“时区预览计算”解耦：无法识别时区时仅降级提示无法预览未来时间，不应阻止合法五段表达式保存。
  2. `nextCronRuns` 应先对 `schedule` 执行 `.trim().toLowerCase()` 再匹配 `@reboot` 与 `aliases`；字段正则 `range` 应放行标准 `start/step`（如 `5/15`）。

### R-08：Nginx 证书签发与续期在 `sudo` 下丢失 `PATH`
- **引入提交**：`a9a20eb`
- **位置**：[terminal-nginx-certificate.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/terminal-nginx-certificate.ts#L12-L25)、[terminal-nginx-certificate.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/terminal-nginx-certificate.ts#L78-L90)
- **机制与建议**：普通用户态拼入 `/opt/homebrew/bin:/usr/local/bin:...` 后检测到 `certbot` 可用，但 `admin certbot ...` 与 `admin nginx -t` 经 `sudo -- "$@"` 执行时被 `sudo` 重置 `PATH`，在 Apple Silicon Homebrew 或 RHEL 系主机上报 `command not found`。应先在脚本顶部用 `certbot_bin=$(command -v certbot || true)` 和 `nginx_bin=$(command -v nginx || true)` 取绝对路径再传给 `admin`。

### R-09：监听端口一键转发未剥离 Linux `ss` 的 `%<iface>` 作用域后缀
- **引入提交**：`bed03f8`、`e0f4531`
- **位置**：[listening-ports.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/listening-ports.ts#L6-L12)、[terminal-tunnels.tsx](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/renderer/pages/terminal-tunnels.tsx#L9-L13)
- **机制与建议**：Ubuntu `systemd-resolved` 等服务常监听 `127.0.0.53%lo:53`（或 IPv6 `fe80::1%eth0`）。`tunnelDestination()` 将 `127.0.0.53%lo` 原样填入目标主机，被 `tunnelRuleSchema` 拦截报错。应在解析地址或生成隧道目标时剥离 `%` 接口后缀（对纯 `fe80::` 链路本地地址可回退 `127.0.0.1` 或禁用一键转发）。

### R-10：多主机批量执行将当前目录固化到尚未就绪的目标主机
- **引入提交**：`fd3582e`
- **位置**：[terminal-action-dialog.tsx](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/renderer/pages/terminal-action-dialog.tsx#L29-L40)
- **机制与建议**：勾选未打开或处于 `starting` 的主机 B 时，`toggleTarget` 用当前主机 A 的 `directory`（如 `/home/ubuntu/app`）初始化了 `targets[key].cwd`。当主机 B 因不存在该目录自动回退 `$HOME`（如 `/root`）并上报 `remoteDirectory` 后，`targets[key].cwd` 未跟随更新，点击运行后在主机 B 执行 `cd "/home/ubuntu/app"` 报错失败。建议对新建连接不预设异机路径，或在连接就绪首次上报 `remoteDirectory` 时同步更新 `target.cwd`。

### R-11：SSH 文件上传在传输完成前提前消费令牌并移除列表项
- **引入提交**：`6267938`
- **位置**：[terminal-files.tsx](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/renderer/pages/terminal-files.tsx#L76-L88)、[terminal-file-transfer.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/terminal-file-transfer.ts#L34-L41)
- **机制与建议**：前端在 `await client.uploadFile(...)` 前就执行了 `setPaths` 删除当前文件，后端也在 `uploadRemote` 完成前从 `UploadSelections` 中 `delete` 了令牌。若远端存在同名文件导致报错，单文件无法重试，多文件再次点击上传会漏掉失败项并报“已上传”关闭弹窗。应在单个文件 `uploadRemote` 成功后才消费令牌并从前端待传列表中移除。

### R-12：Systemd 崩溃重启循环隐藏“停止”按钮，且 `diskMounts` 未容忍 `df` 部分挂载点权限错误
- **引入提交**：`1bff9db`、`1d6888d`
- **位置**：[terminal-system-services.tsx](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/renderer/pages/terminal-system-services.tsx#L95-L112)、[terminal-disk.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/terminal-disk.ts#L8-L19)
- **机制与建议**：
  1. Systemd 服务处于 `activating`（如 `Restart=always` 崩溃循环 `auto-restart`）或 `reloading` 时，面板只显示被禁用的「启动」按钮，建议对 `active`、`activating`、`reloading` 状态均开放可用的「停止」（及「重启」）按钮。
  2. Linux 非 root 账号下 `df -Pk` 遇到 `/run/user/*/doc` 等不可访问挂载点时会返回退出码 `1`，但 `stdout` 已包含全部正常挂载点。`diskMounts` 应参考 `startDiskScan` 在 `code === 1` 且解析出有效挂载行时正常返回结果。

### R-13：数据库外部单行更新 `executing` 阶段取消竞态 & `sslmode=prefer` 对 `28000` 降级明文
- **引入提交**：`0690c5e`、`7fccb20`
- **位置**：[database-access.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/database-access.ts#L608-L651)、[database-access.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/database-access.ts#L708-L724)、[database.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/database.ts#L133-L145)
- **机制与建议**：
  1. 用户点击批准更新后 `u.status` 立即变为 `'executing'`，异步建连期间客户端若断连或发 `CancelRequest`，`cancel()` 因只处理 `u.status === 'pending'` 而静默失效，导致已断连会话的修改仍被提交，或在原值变化回退 `revision + 1` 时留下孤儿待审卡片并悬挂 Promise。应在 `COMMIT` 前及回退 `pending` 前检查客户端 `signal.aborted`。
  2. `database.ts` 在连接重试循环中未区分 `allow`（`[false, tls]`）与 `prefer`（`[tls, false]`）：在 `prefer` 首轮 TLS 握手成功但收到 SQLSTATE `28000` 时不应回退到 `ssl = false` 明文重连发密码。

### R-14：HTTP「复制为 cURL」对敏感名路径参数二次覆盖已展开变量标记
- **引入提交**：`12fbe13`、`3d8986b`
- **位置**：[http-environment.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/contracts/http-environment.ts#L129-L135)、[http-copy-curl.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/contracts/http-copy-curl.ts#L43-L46)
- **机制与建议**：当路径参数名为 `{token}` 等敏感词且值为 `v1-{{reset_secret}}` 或 `{{$guid}}` 时，第 129 行 `expand()` 已生成 `reicurl...` / `reidynamic...` 标记并记入 `bindings`，但第 134 行因 `sensitiveKey(key)` 再次触发 `format`，`copyableCurl` 未检查 `v.value` 是否已含内部标记，直接用 `API_TOKEN` 覆盖整段值，造成字面量前后缀丢失、动态变量失效且提示多余的环境变量名。在 `format` 回调中补充 `v.value.includes(prefix) || v.value.includes('reidynamic' + ...)` 跳过二次替换即可。

---

## 三、P2 低优先级、增量提交细节与项目规范项

### R-15：主窗口重载后数据库 MCP 未自动恢复 & 停止脚本遇管道继承孙进程阻塞
- **位置**：[app.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/app.ts#L527-L542)、[database-access-script.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/database-access-script.ts#L57-L79)
- **说明**：
  1. 主窗口按 `Cmd+R` 触发 `did-start-navigation` 时调用 `database.release(window.id)` 关闭了本地 MCP，但 `database.restoreAccess(window.id)` 仅在 `createWindow()` 首次 `loadFile` 后调用一次，页面刷新后已勾选自动开启的 MCP 不会恢复（且 `app.ts` 在非 macOS 平台也无条件实例化并调用了 `restoreAccess`，与 `darwin` 限定的 IPC 注册不一致）。
  2. `runDatabaseScript` 监听 `child.once('close')`，若脚本内派生了脱离进程组且继承 `stdout`/`stderr` 的孙进程，`stopScript` 杀掉子进程组后管道仍不关闭，`await entry.completion` 会让前端弹窗 `busy` 永久锁死。`kill()` 时应同步调用 `child.stdout.destroy(); child.stderr.destroy()`。

### R-16：SQLite 明文凭据、Wire 流式归档无上限与手动连接更新卡片可见性
- **位置**：[database-access-store.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/database-access-store.ts#L21-L26)、[database-access.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/database-access.ts#L440-L447)、[database-access.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/database-access.ts#L896-L924)、[database-access.tsx](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/renderer/pages/database-access.tsx#L435-L436)
- **说明**：
  1. `mcp_credentials.token` 在 `database-agent-access.sqlite` 中明文存储；外部客户端通过 `pg-gateway` 流式拉取大表时无总行数/总字节上限，每批同步写入 `read_batches` 且无清理机制。
  2. 保存账号更新模式（`useVersion = false`）即使账号具备整表 `SELECT` 权限也未启用 `xmin` 整行乐观锁。
  3. `approveReadScope` 在 `grantAccessTables` 之前预设了 `roleState = 'cleanupPending'`，若 PG 事务回滚失败，UI 仍残留“待清理角色”按钮。
  4. 手动签发面板（`manualProfile` 非空）过滤掉了 `state.updates` 渲染，导致手动签发的审批更新连接在当前弹窗内看不到待确认的 `UpdateCard`。

### R-17：Docker Compose 可视化编排与日志细节（含最新提交至 `1d1d89a`）
- **位置**：
  - [terminal-compose-health.tsx](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/renderer/pages/terminal-compose-health.tsx#L29)：`service_completed_successfully` 在多副本下使用了 `!parents.some(...)`，应与 Docker Compose 行为一致改为 `!parents.every(...)`。
  - [terminal-compose-graph.tsx](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/renderer/pages/terminal-compose-graph.tsx#L161-L166)：`links`、`ports`、`images`、`replicaEntries` 四段 `if` 顺序覆盖 `hint`；若用户填了非法端口（如 `99999`）同时改了合法镜像标签或副本数，错误文案会被后面的待保存提示覆盖，导致「保存」按钮禁用却看不到报错原因。
  - [terminal-compose-mounts.tsx](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/renderer/pages/terminal-compose-mounts.tsx#L20)：挂载 `target` 未做末尾 `/` 归一化（如配置写 `/data/` 而容器 `Destination` 为 `/data`），会拆成两张表分别报“未挂载”和“未声明”。
  - [terminal-compose-logs.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/terminal-compose-logs.ts#L23)：时间戳校验固定要求 9 位纳秒且 `Z` 结尾（`/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{9}Z$/`），在兼容引擎（如 Podman / rootless 带时区偏移或可变小数位 RFC3339Nano）下会静默丢弃日志行，建议放宽为 `/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/`。
  - [terminal-compose-projects.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/terminal-compose-projects.ts#L18) & [terminal-compose-graph.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/main/terminal-compose-graph.ts#L71)：在 SSH 远端 Linux 场景下复用了本机 Node `path`（macOS 下同为 POSIX 无碍，但若跨平台至 Windows 主进程处理远端路径需改用 `path.posix`）。
  - 另有两个轻量小边界：[terminal-program-prompt.ts](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/renderer/pages/terminal-program-prompt.ts#L84-L85) 分屏折行拼接前 `translateToString(true)` 会吞掉行尾空格导致交互提示失配；[http.tsx](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/renderer/pages/http.tsx#L572) 重新导入或删除父目录固化查询参数时未重置 `blankQueryRows`。

### R-18：项目约定与工程规范检查
1. **`ai-wiki/` 滞后（违反维护规则）**：新增了 5 个第三方库（`@modelcontextprotocol/sdk`、`cron-parser`、`pg-gateway`、`diff`、`pgsql-ast-parser`）及大量跨进程 IPC 通道，但 `ai-wiki/` 下无任何更新记录。
2. **UI 规范（[AGENTS.md](file:///Users/natsurei/Documents/ChatGPT/reiPanel/AGENTS.md)）**：全量 CSS 无单边色条违规；但 [database.css](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/renderer/pages/database.css#L225)、[database.css](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/renderer/pages/database.css#L254)、[database.css](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/renderer/pages/database.css#L284)、[database.css](file:///Users/natsurei/Documents/ChatGPT/reiPanel/src/renderer/pages/database.css#L339) 四处滚动容器 `padding` 小于 `3px`，贴边控件的 `:focus-visible` 外轮廓会被滚动视口轻微裁切。
3. **打包依赖与许可证一致性**：`cron-parser` 与 `pg-gateway` 已被 esbuild 内联进 `dist/main/index.cjs`，但放在 `dependencies` 中使 `app.asar/node_modules` 重复打包；同时 [build.mjs](file:///Users/natsurei/Documents/ChatGPT/reiPanel/scripts/build.mjs#L48-L51) 仅复制了 `cron-parser` 与 `luxon` 的许可证，漏掉了同批新增分发的其余依赖。
4. **单元测试覆盖度**：6500+ 行新增业务与安全核心代码几乎全部依赖桌面 smoke 脚本验收，`tests/` 仅新增 15 行；建议为 `compileAccessSelect`、`parseReviewedUpdate`、`nextCronRuns`、`copyableCurl`、`portSpans`、`replicaEdits` 补充纯函数单元测试。
