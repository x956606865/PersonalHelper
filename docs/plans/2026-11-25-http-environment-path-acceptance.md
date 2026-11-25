# HTTP 接口路径按环境补全验收

macOS arm64 打包版使用临时工作台配置。两个本机回环服务分别模拟本机和 QA，各自记录收到的完整请求路径。

在没有选择环境时，从地址栏输入 `/orders?tag=a&tag=b`，保存为「查询订单」。退出并重开打包版，从请求库打开，地址栏仍显示原路径。切换环境后，编辑器的「实际地址」、请求预览与复制出的 cURL 均使用所选环境。

| 环境 | baseUrl 的路径部分 | 服务端收到的路径 | 请求次数 |
| --- | --- | --- | --- |
| 本机 | `/api` | `/api/orders?tag=a&tag=b` | 1 |
| QA | `/gateway/v2/` | `/gateway/v2/orders?tag=a&tag=b` | 1 |

保存、重开、切换环境、预览、复制和导出期间，两边合计收到 0 次请求。分别点击发送后才得到表中结果。查询参数的重复项和顺序均保留。

另核对了以下行为：

- 使用完整 URL 或显式的 `{{baseUrl}}/explicit`，预览和 cURL 保留原有解析方式。
- 路径参数包含中文、空格和斜杠时，预览将其编码为单个路径段。
- 环境没有可用的 baseUrl，或基址含查询串时，可以保存路径，发送、预览和复制按钮禁用。隐式基址支持 HTTP 或 HTTPS 的主机和路径前缀。
- 环境将 baseUrl 标记为保密时，cURL 使用变量引用。Postman Collection 导出保存 `{{baseUrl}}/orders?tag=a&tag=b`。
- TypeScript 类型检查和 374 项契约测试通过。

[打包版验收脚本](../../scripts/http-environment-path-smoke.mjs) · [QA 编辑器显示实际地址](assets/http-environment-path/qa-path.png) · [QA 服务端回显](assets/http-environment-path/qa-sent.png)
