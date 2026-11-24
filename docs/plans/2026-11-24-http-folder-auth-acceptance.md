# 文件夹级鉴权继承验收

macOS arm64 打包版。脚本用旧版 SQLite 文件夹表启动工作台，以两个独立的回环 HTTP 服务模拟本机和 QA，使用临时配置、模拟钥匙串和测试凭据。服务端逐次记录 Authorization 与自定义鉴权头。

| 操作 | 实际结果 |
| --- | --- |
| 给「订单」配置 Bearer Token，引用环境变量 token | 保存配置时业务请求为 0。「订单 / 明细 / 查订单」的鉴权页显示来源为「订单」。 |
| 本机、QA 各发送一次「查订单」 | 两边分别收到一次 GET /orders，Authorization 各自使用当前环境的 Token。 |
| 把「健康检查」保存为「无需鉴权」，退出重开再发送 | 重开时总请求数仍为 2。QA 只收到一次 GET /health，两个鉴权头都不存在。 |
| 给「订单 / 明细」设置 API Key | 原先打开的「查订单」立即显示来自子文件夹；QA 收到 X-Access-Id，Authorization 不存在。 |
| 复制该请求为 cURL，读取请求历史 | cURL 引用 CLIENT 环境变量，剪贴板中没有凭据原文；历史中服务端回显的凭据已遮罩。 |
| 从 QA 发起跨源重定向到本机 | QA 的第一跳带 X-Access-Id，本机的第二跳没有收到鉴权头。 |
| 在「查订单」单独覆盖为 Bearer Token | 引用未定义变量时发送按钮禁用，改为 token 后 QA 收到 Bearer，自定义 API Key 头不存在。 |

共收到 7 次 HTTP 请求，其中 1 次为跟随重定向。文件夹和请求的鉴权配置只保存变量名，API Key 通过自定义请求头发送。Cookie 继续使用独立的环境 Cookie 设置。

## 复现

运行 `npm run typecheck`、`npm run package`，再运行 `node scripts/http-auth-smoke.mjs`。

[文件夹鉴权设置](assets/http-auth/folder.png) · [QA 请求及其鉴权来源](assets/http-auth/inherited.png)
