# 表单字段逐行启停 · macOS 打包版验收

使用 macOS arm64 打包版、临时工作台配置和本地 HTTP 接口。接口逐项解析实际 POST 正文，对文件计算 SHA-256。[验收脚本](../../scripts/http-form-row-toggles-smoke.mjs)

| 场景 | 服务端实收 |
| --- | --- |
| 选择两个同名 `files` 附件，停用第二行并保存，第一次点发送 | 中文备注和 `部署 清单.txt` |
| 切换请求标签再回来，重新勾选第二行，直接发送 | 中文备注、`部署 清单.txt`、`payload.bin`，顺序和两个文件的 SHA-256 均与原文件一致 |
| URL 编码表单中按空格停用第二个 `tag`，点发送 | `tag=青 瓷`、`page=1` |
| 重新勾选第二个 `tag`，点发送 | `tag=青 瓷`、`tag=R&D + QA`、`page=1`，特殊字符和值逐项一致 |

两种表单各发送两次。切换开关、保存、切换标签和重开应用都没有增加请求计数。重开后从请求库打开已保存版本，两种表单都恢复了停用行和顺序。附件行保留文件名提示，再次上传时需重新选择文件。

类型检查与 374 项契约测试通过，已有的打包版 [curl -F 上传验收](../../scripts/http-multipart-smoke.mjs) 通过。另在契约层核对 Postman 集合导出再导入可保留两种表单的停用行，生成的 cURL 只包含启用的字段和文件。

[停用第二个附件](assets/http-form-row-toggles/file-paused.png) · [重新启用两个附件](assets/http-form-row-toggles/files-enabled.png) · [停用同名表单字段](assets/http-form-row-toggles/urlencoded-paused.png)
