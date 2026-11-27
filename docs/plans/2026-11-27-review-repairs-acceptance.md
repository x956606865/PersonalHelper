# 11 月 27 日代码审查修复验收

在 macOS arm64 的 Rei 工作台 0.0.19 打包版上实测。应用使用临时配置和测试凭据，远端场景使用 Docker。审查基线为 `42f2918`。[原始报告](2026-11-27-code-review-after-ea0d177.md)

## 数据库

| 场景 | 独立核对结果 |
| --- | --- |
| 批准已有账号和更新字段 | 审批按钮明确包含账号读取和允许提议更新的范围。批准范围后服务端写入数为 0，逐行批准后为 1。未批准的手机号字段被拒绝。手动签发面板也能处理自己的审批卡。 |
| 已批准的写入遇到客户端断连 | 用另一事务持有行锁，让更新处于执行阶段，再断开客户端。释放行锁后数据库保留原值，查询记录显示回滚，待审批卡为 0。 |
| 网关与页面生命周期 | 外部客户端在主窗口重新加载后，仍可用原来的 MCP 授权和已打开的 PostgreSQL 会话查询。 |
| SSH 数据库 TLS | 远端代理记录了预期域名。正确证书连接成功，错误证书被拒，TLS 已建立后返回认证错误时明文重试次数为 0。 |
| 归档、角色和脚本 | 成功与取消的查询均可重开分页，旧版归档可读。注入第二批留档失败后，已交付的 64 行可回查。确认创建失败且数据库中无角色后，界面没有待清理提示。脚本审批列出本机执行身份和入口校验范围，停止后即使测试子进程仍持有输出管道，审批界面也能结束等待。 |
| 键盘焦点 | 用 Tab 实测报告列出的四处滚动区域，修正凭据列表中被裁切的焦点环，并复测轮廓所需的 3px 均在视口内。 |

[数据库场景、复测命令与截图](assets/review-2026-11-27/database/acceptance.md) · [数据库实测数据](assets/review-2026-11-27/database/verification.json)

## SSH 和主机运维

| 场景 | 独立核对结果 |
| --- | --- |
| 关掉后台任务的来源标签 | 关标签前后远端 PID 相同，脚本只启动一次，关窗后继续收到新输出。点停止后在远端确认进程消失。[任务截图](assets/review-2026-11-27/ssh-background/after-tab-close.png) · [进程核对](assets/review-2026-11-27/ssh-background/verification.json) |
| 容器与宿主窗格分别关闭 | 关闭来源 SSH 标签后仍能在容器窗格输入。再关闭容器窗格，任务中心继续收到输出，PID 不变，停止后远端进程消失。该场景使用真实 SSH 和隔离的 Docker CLI 测试替身。本机另用真实 Docker Engine 验证容器后台任务、停止与退出码。[关窗截图](assets/review-2026-11-27/ssh-container/after-closing-both.png) · [实测数据](assets/review-2026-11-27/ssh-container/verification.json) · [本机容器](assets/review-2026-11-27/local-container/stopped.png) |
| IPv6 跳板、密码认证和窗格端口转发 | 连接带方括号的私网 IPv6 目标。轮换目标和跳板的密码后关闭源窗格，后台任务继续输出，原端口转发关闭。停止任务后远端 PID 消失。[IPv6 截图](assets/review-2026-11-27/ssh-jump/ipv6-target.png) · [实测数据](assets/review-2026-11-27/ssh-jump/password-job.json) |
| 两台主机批量执行 | A 保留 `/srv/services`，刚连接的 B 显示自己的 `/root`。手动将 B 改为 `/srv/qa logs` 后，按预览目录执行，仅重试 B 时 A 的 PID 保持相同。[工作目录](assets/review-2026-11-27/ssh-batch/host-directories.png) · [实测数据](assets/review-2026-11-27/ssh-batch/verification.json) |
| 多文件上传遇到重名 | 已完成项移出队列，失败项仍可直接重试。解决重名后上传成功，65,536 字节文件逐字节一致。[重试截图](assets/review-2026-11-27/ssh-files/upload-retry.png) |
| Cron、systemd、磁盘、监听端口 | 未知时区可保存合法任务，非法分钟仍被拒绝。能从面板停止处于自动重启循环的服务。df 部分失败仍显示有效挂载。通过两个真实监听分别核对 IPv4 和带接口的 IPv6 隧道响应。 |
| Nginx 证书 | 普通 SSH 用户在受限 sudo PATH 下完成私有 CA 申请、绑定、续期和轮换，核对 HTTPS 实际提供的新证书。 |
| Compose 与终端提示 | 混合退出副本显示实际失败副本及退出码。非法端口与合法镜像改动并存时，仍能看到禁用保存的原因。配置的 `/data/` 和运行时 `/data` 显示为同一挂载。窄窗格中的中英文交互提示折行正确。 |

[运维复测命令、环境和九张截图](assets/review-2026-11-27/ops/acceptance.md)

## HTTP 与发布物

- 在 QA 请求里配置带版本前缀的敏感路径、动态 UUID，以及同时包含私密字面量和时间戳的路径。点击复制时本地服务收到 0 个请求，剪贴板内没有密钥原值。用测试环境变量执行 cURL 后服务只收到 1 次，解码后的中文、斜线、版本前缀、UUID、时间戳和继承查询参数均符合预期。随后删除含公共参数的文件夹、从同一文件重新导入已打开的 OpenAPI 请求，过期空白参数行被清除，请求次数仍是 1。[界面截图](assets/review-2026-11-27/http/curl-path.png) · [复测脚本](../../scripts/http-review-paths-smoke.mjs)
- 使用 0.0.18 Windows 便携版的真实启动器、临时签名密钥和 0.0.19 离线更新包，走签名验证、解包和槽位激活。确认槽位无法从外部解析 MCP SDK，仍可在本机 Electron 加载新主进程并打开数据库页面。逐份核对了 18 个新增或相关依赖的通知，也检查了 pg-gateway 内嵌代码的署名。macOS 交付包通过深度签名校验。[复测脚本](../../scripts/portable-slot-review-smoke.mjs)

## 自动化核对

- `npm run typecheck`、`git diff --check` 通过。契约测试 384/384 通过，核心测试 401/402 通过。
- macOS 包通过 `codesign --verify --deep --strict`。从 app.asar 读回的主进程、渲染脚本、样式和 pg-gateway 许可证与本次构建产物逐字节一致。
- `node scripts/http-review-paths-smoke.mjs` 可复测 HTTP。离线槽位测试可运行 `node scripts/portable-slot-review-smoke.mjs "/path/to/old/resources/app.asar"`，需提供版本较低且未内置 MCP SDK 的真实 Windows 便携版。该脚本在临时目录生成独立测试密钥。

## 验证边界

- Windows 更新包的实际签名、安装、激活和 JavaScript 启动路径在 Mac 已验证。Windows 原生系统启动及 Win64 原生模块加载仍需在 Windows 上实测。
- 数据库留档错误由临时 SQLite 注入，没有写满用户磁盘。断连回滚测试针对提交事务之前，未模拟服务器收到 COMMIT 后立即断网。
- 证书申请与轮换使用本地 Pebble 私有 CA。带网卡后缀的 ss 输入来自固定样本，监听、SSH 转发及 HTTP 响应经过真实连接。
- 完整核心测试中有一项既有失败。子任务迁移测试的旧项目预期缺少现存的 `directory` 和 `links_json` 两列，已在干净的 `42f2918` 源码上单独复现同一差异。
