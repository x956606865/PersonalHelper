# 按环境配置 HTTP 代理

2026-11-25，在 macOS arm64 打包版使用临时用户配置验收。运行 `npm run package` 后执行 `node scripts/http-environment-proxy-smoke.mjs`。本机、QA、HTTPS 探针和代理都只监听回环地址。TLS 探针使用仅测试进程信任的临时证书。

| 操作 | 结果 |
| --- | --- |
| 编辑 QA 环境，先输入无效地址，再保存有效代理，退出重开 | 无效地址显示校验提示。重开后保留 QA 的代理地址，本机环境仍为直连。 |
| 在本机预览并发送 POST /orders | 预览显示本机目标和「直连」，预览后服务端计数为 0。点击发送后本机收到 1 次，代理收到 0 次，界面显示 LOCAL OK。 |
| 切到 QA，预览并发送同一条请求 | 预览列出 QA 目标与代理地址。代理记录 1 次带完整目标 URL 的 POST，QA 收到 1 次。正文「订单 42」和请求头 X-Env 均与该环境一致，界面显示 QA OK。 |
| 在 QA 环境访问独立 HTTPS 探针 | 代理记录 1 次发往探针的 CONNECT。TLS 服务收到 1 次 POST，界面显示 TLS OK。 |
| 停掉代理，恢复原 QA 草稿，再点发送 | 响应区显示无法通过代理连接到目标，包含代理和目标地址。本机和 QA 的业务计数仍各为 1。 |

类型检查通过。另以打包版回归 OAuth 客户端凭据、PKCE 浏览器登录和实际请求快照，三个脚本均通过。

[QA 环境设置](assets/http-environment-proxy/settings.png) · [发送前预览](assets/http-environment-proxy/preview.png) · [代理停用后的响应区](assets/http-environment-proxy/unavailable.png)
