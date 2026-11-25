# API、数据库与 SSH 运维修复验收

macOS arm64 打包版使用临时工作台配置、测试凭据、本地 HTTP 服务和一次性 Docker 主机。

| 场景 | 打包版实测 |
| --- | --- |
| HTTP 请求库与归档 | 一个请求文件和一个环境文件损坏时，两个有效请求仍可在 QA 环境中各发送一次。提示列明损坏文件，覆盖坏记录、删除内容无法核全的目录均被阻止。两条历史中的主机、JSON 数字、布尔值和普通 Cookie 偏好完整，`v=1` 不影响正文里的分页链接 `/items?v=10`，会话及 HttpOnly 凭据回显已遮罩。 |
| HTTP 输入 | 已定义的普通空变量发送为 `q=`。重复 `tag` 保持顺序，点击「添加参数」留下的空白行可以继续编辑，发送时不会多出一个空参数。含 `-sX POST`、`-v`、UTF-8 字节及 Unicode 转义的 cURL 在导入后显示「中文」，点击发送后服务收到的正文也是「中文」。 |
| PostgreSQL | 新建连接导入 `postgresql://alice@localhost` 时连接名和库名均为 `alice`。编辑同一目标时导入省略库名和密码的 URL 后，用户名、库名、密码、TLS 和 Schema 保留，实际连接成功。显式空密码可清除原密码，换目标不会沿用上一次导入时手填的密码。明确指定的 Schema 不存在或无访问权限时，测试指出原因。 |
| PostgreSQL TLS | 用禁用 TLS、启用测试 CA 证书和仅允许加密的实例配置验证连接。prefer 和 allow 在相应场景回退成功，require 遇到无 TLS 实例时失败。测试证书只匹配 localhost，verify-ca 经 IP 可连接，verify-full 经 IP 拒绝，经 localhost 成功。 |
| SSH 凭据 | 分别选择「仅保存私钥」和「保存私钥和证书」，核对托管副本。超过 256 KiB 的文件在读取内容前被拒绝。自动化控制原生确认框选择，使用临时文件验证保存路径。 |
| UFW | 两台隔离 Debian SSH 主机上，输错 sudo 密码可直接重试。与现有拒绝规则等价的 IPv4 网段或 IPv6 地址被拦下，保留原表单、规则列表及主机上的 DENY。 |
| Nginx | 普通 SSH 账号无法进入日志目录时可在面板授权，随后读到访问和错误日志。模拟遗留配置锁，提示显示锁路径、操作进程和站点，原配置备份保留。恢复后站点仍可用。 |

## 运行画面

[请求库提示](assets/http-library-recovery/partial-library.png) · [归档后的 JSON](assets/http-library-recovery/cookie-history.png) · [空白查询行](assets/review-repairs/query-rows.png) · [连接串与密码沿用](assets/connection-review/retained.png) · [防火墙密码重试](assets/2026-11-25-review-fixes/password-retry.png) · [规则冲突](assets/2026-11-25-review-fixes/rule-conflict.png) · [日志授权](assets/2026-11-25-review-fixes/sudo-log-prompt.png) · [授权后读取日志](assets/2026-11-25-review-fixes/sudo-log-read.png)

## 复测入口

打包后分别运行 `scripts/http-library-recovery-smoke.mjs`、`scripts/http-input-review-smoke.mjs`、`scripts/database-connection-review-smoke.mjs`、`scripts/terminal-firewall-smoke.mjs` 和 `scripts/terminal-nginx-smoke.mjs`。Nginx 普通账号场景使用 `--sudo`。

类型检查和 374 项契约测试通过。核心套件 401 项中通过 400 项；旧项目迁移断言的预期记录缺少 `directory` 和 `links_json` 两列，此项在此前的 [Nginx 验收](2026-11-24-nginx-panel-acceptance.md) 中也已复现。
