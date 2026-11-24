# OAuth 2.0 客户端凭据鉴权验收

2026-11-25，macOS arm64 打包版。使用临时工作台配置，在两个回环地址分别启动 QA 和本机的 Token 服务及业务接口。测试服务使用不同的 Client ID 和 Secret，检查 HTTP Basic 凭据、授权类型和 Scope，并记录每次实际请求。

在「订单」文件夹选择 OAuth 2.0 客户端凭据，填写 Token URL `{{baseUrl}}/oauth/token`、Client ID 变量 `clientId`、Client Secret 变量 `orderCredential` 和权限 `orders.read orders.list`。子请求「查订单」继承文件夹设置。QA 首次签发的 Token 有效期为 5 秒。

| 完成的操作 | QA 取 Token / 业务 POST 累计次数 | 本机取 Token / 业务 POST 累计次数 | 核对结果 |
| --- | --- | --- | --- |
| 编辑配置、查看继承、复制 cURL | 0 / 0 | 0 / 0 | cURL 的 Bearer 值引用 shell 变量 ACCESS_TOKEN |
| QA 连续发送两次 | 1 / 2 | 0 / 0 | 两次携带同一个有效 Token |
| 切到本机并发送 | 1 / 2 | 1 / 1 | 本机凭据通过，使用本机签发的 Token |
| QA Token 到期后再发送 | 2 / 3 | 1 / 1 | 使用新 Token，第三次 POST 执行一次 |
| 导出集合和两个环境 | 2 / 3 | 1 / 1 | 集合保留客户端凭据变量引用，两个环境的 Secret 均留空 |
| 本机换成无效 Secret 再发送 | 2 / 3 | 2 / 1 | Token 接口返回 401，业务接口计数未增加 |

两个业务服务在响应中回显 Token 和测试 Secret。核对了四条成功历史的请求快照和响应正文，并在应用退出后扫描历史数据库。实际请求中显示 `Bearer ••••`，历史、剪贴板和三个 Postman 导出文件中均未发现签发的 Token 或测试 Secret。

本版使用 HTTP Basic 向 Token 服务进行客户端认证。访问令牌仅在主进程内存中复用。未声明有效期时仅用于当前请求。

[打包版验收脚本](../../scripts/http-oauth-smoke.mjs) · [文件夹鉴权设置](assets/http-oauth/folder-auth.png) · [QA 实际请求](assets/http-oauth/qa-request.png)
