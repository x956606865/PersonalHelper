# 按环境新增和编辑 Cookie 验收

macOS arm64 打包版，2026-11-25。使用隔离配置和随机测试值，将「本机」与「QA」指向同一个监听地址，两个环境的请求草稿均使用 `{{baseUrl}}/api/me`。

| 操作 | 结果 |
| --- | --- |
| 分别新增同名 `sid` | 域名预填为当前请求的主机，两个环境保存不同值。重复新增同域名、路径和名称的条目时提示编辑原条目。 |
| 编辑 QA | 取消编辑后原值仍在。保存新值并将路径从 `/draft` 改为 `/api` 后，仅保留新路径，到期时间和 HttpOnly 保持原值，编辑框遮罩测试凭据。 |
| 在 QA 新增会话 Cookie | 通过请求预览核对仅主机和包含子域名两种范围。开启 Secure 后仅匹配 HTTPS。预览未联网。 |
| 退出重开 | 两个环境各自保留持久化的 `sid`，QA 会话 Cookie 已过期。此时请求历史为空，本机接口请求数为零。 |
| 依次在本机和 QA 点发送 | 同一个接口共收到两次请求，每个环境一次。逐字核对 Cookie 头，本机携带自己的值，QA 只携带更新后的值。 |

类型检查和 374 项契约测试通过。原有服务端登录回归也已在打包版通过，包含接收 Set-Cookie、按路径发送、跨环境隔离、清除和退出重开。

[本次验收脚本](../../scripts/http-cookie-editor-smoke.mjs) · [登录回归脚本](../../scripts/http-cookies-smoke.mjs)

![编辑 QA Cookie](assets/http-cookie-editor/edit.png)

![QA Cookie 列表](assets/http-cookie-editor/list.png)
