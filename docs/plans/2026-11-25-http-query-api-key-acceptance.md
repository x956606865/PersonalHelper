# API Key 查询参数鉴权验收

2026-11-25，在 macOS arm64 打包版使用临时配置。两个独立的本地 HTTP 服务分别模拟「本机」和「QA」，各自只接受自己的测试 Key，并在响应正文回显收到的 Key 和原始 URL。

| 操作 | 实测结果 |
| --- | --- |
| 导入 Postman Collection v2.1，在「订单」文件夹查看鉴权 | 查询参数名为 `access_key`，环境变量名为 `orderKey`。「查订单」显示继承自「订单」，缺少变量时无法发送。 |
| 在两个环境填入不同的 Key，各发送一次 | 填好后、发送前两边计数均为 0。两边各收到 1 次 GET，均返回 200，各自收到的值与对应环境逐字相同，包括中文、空格、单引号及 URL 保留字符。 |
| URL 预置两个旧凭据参数，核对服务端解析结果 | 两边收到的参数依次为 `tag=first`、`tag=second` 和一个 `access_key`。旧值被替换。 |
| 查看实际请求，读取两条历史并扫描关闭后的历史数据库 | 请求快照显示 `access_key=••••`。服务端回显的 Key 和 URL 中的编码值均已遮罩，历史文件中也未找到两个测试 Key 的唯一标记。 |
| 导出「订单」集合及两个环境，复制为 cURL | 集合保留文件夹鉴权和 `{{orderKey}}` 引用，子请求保留有序的两个 `tag`。两个环境文件的 `orderKey` 均标为 secret 且值为空，即使测试时未手动勾选「保密」。cURL 使用环境变量引用。最终两边请求计数仍各为 1。 |

类型检查和打包通过。另用独立配置回归了原有的 Bearer、请求头 API Key、请求级覆盖和 Postman 环境导入导出。

[打包版验收脚本](../../scripts/http-query-api-key-smoke.mjs) · [订单文件夹鉴权](assets/http-query-api-key/folder-auth.png) · [QA 实际请求](assets/http-query-api-key/qa-snapshot.png)
