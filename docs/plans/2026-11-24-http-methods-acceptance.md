# HTTP 方法、正文格式和响应头验收

使用 macOS arm64 打包版、隔离配置和回环 HTTP 服务测试。服务端保存收到的方法、查询串、Content-Type 和正文。七种方法各手动发送一次，最终恰好收到七次请求。

| 方法 | 操作与核对结果 |
| --- | --- |
| GET | 从 cURL 的 `-G --data-urlencode` 导入，服务端收到一个值为「库存 & API」的查询参数。 |
| POST | 导入两个同名的表单字段，修改第二项。服务端按顺序解出「中 文」和「已改 & +」，媒体类型为 application/x-www-form-urlencoded。 |
| PUT | 在编辑器选择 JSON，服务端收到 application/json 和完整中文正文。 |
| PATCH | 导入 cURL，修改 JSON，保存后退出重开。请求次数仍为三次；手动发送后收到一次 PATCH，方法、媒体类型和正文均匹配。 |
| DELETE | 在编辑器切换方法和纯文本格式，服务端收到中文正文并返回 204。 |
| HEAD | 从 `curl -sI` 导入。服务端收到空正文，响应区可以查阅 ETag 及两条分别遮罩的 Set-Cookie。 |
| OPTIONS | 从 `curl -XOPTIONS` 导入，核对响应中的 Allow 与服务端声明一致。 |

普通 GET/POST、cURL 编辑及命名保存后重开的原有打包版验收也已通过。响应头在当次响应中展示，历史仍沿用原有的状态、耗时和正文归档。

[PATCH 请求体与结果](assets/http-methods/patch.png) · [HEAD 响应头](assets/http-methods/head.png)

复验命令：

```sh
npm run typecheck
npm run package
node scripts/http-methods-smoke.mjs
REI_TEST_SCREENSHOTS=/private/tmp/rei-http-methods-regression node scripts/http-client-smoke.mjs
```
