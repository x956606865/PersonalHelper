# HTTP 请求示例与集合导入验收

在 macOS arm64 打包版中使用临时配置和本机 HTTP 服务。脚本通过界面创建两组订单参数，再通过「导入请求 → 选择文件」导入三份按导出结构生成的 JSON 样本。测试数据和服务均位于本机。

| 来源 | 保存或导入的内容 | 服务端收到的手动请求 |
| --- | --- | --- |
| 工作台 | 一个「订单列表」接口，两个命名示例「待付款」「已完成」，默认状态为 all | 临时把「已完成」改为第 2 页，收到一次 GET /orders?status=completed&page=2。切回「待付款」仍是 pending、第 1 页，再选「已完成」也是已保存的第 1 页。 |
| Postman Collection v2.1 | 「财务 / Postman 发票」下的两个已保存示例，含原请求与静态响应 | 选择「已开票」，手动发送一次 POST /import/21?stage=issued。服务端核对 JSON 正文和 X-Team 请求头。 |
| Apifox 项目 JSON | 两个命名请求体示例和一个接口用例 | 选择「特殊商品」，收到一次 POST /product?sku=A+42，正文为 {"id":42}。禁用的查询参数未发出。 |
| Apifox 导出的 OpenAPI 3 格式 | 一组含两个命名示例的请求，按相同的示例键关联查询参数与 JSON 正文，「批量」的正文来自文档内引用 | 选择「批量」，收到一次 POST /stock?mode=many，qty 为 10。 |

保存、导入、退出重开以及第一次切换示例后，业务服务计数为零。在 Postman 示例上点「查看示例响应」，可以查看文件里的 200 OK、X-Source 响应头和正文。打开和关闭这个对话框，计数均停在上一次手动发送后的 1。

修改「订单列表」的共享路径并保存，再关闭标签、从接口库重开，默认参数与两组示例各保留自己的状态和页码，三者都使用新路径。整轮仅四次显式发送。

原有多格式导入回归通过，10 份样本保存了 12 条请求，手动发送前业务请求数为零。请求复制、另存为、删除和保留历史的打包版回归也通过。

## 格式依据与复测

Postman 将一个示例表示为请求与响应的配对，保存在所属请求的 response 数组，原请求来自 originalRequest。[Postman 示例说明](https://learning.postman.com/v11/docs/use/send-requests/response-data/examples)

Apifox 可导出项目 JSON 和 OpenAPI。OpenAPI 多示例使用 examples 映射，显示名称优先使用 summary。[Apifox 导出说明](https://docs.apifox.com/export-data) · [请求体多示例配置](https://docs.apifox.com/multi-example-request-body)

运行 `npm run typecheck`、`npm run package` 和 [打包版示例验收脚本](../../scripts/http-examples-smoke.mjs)。样本用于复现上述格式，同接口示例共享方法、目标地址和鉴权，文件上传需要重新选择本机文件。

[临时修改页码并发送](assets/http-examples/order.png) · [查看导入的静态响应](assets/http-examples/imported-response.png)
