# 文件表单中的 JSON 字段验收

2026-11-25，在 macOS arm64 打包版使用临时配置、本机回环接口及测试附件。两轮独立运行分别检验工作台发送和系统 cURL 发送。

| 操作 | 核对结果 |
| --- | --- |
| 导入含 JSON 字段和附件的 cURL | metadata 识别为 JSON，附件等待手动选择。可新增、移除 JSON 字段。 |
| 编辑和格式化 | 非法 JSON 显示语法位置。有效对象格式化后保留中文、双引号、分号、反斜杠及数字数组。 |
| 预览、复制 cURL、重新导入 | JSON 类型和格式化后的正文逐字一致。重新选择附件后，服务端请求数仍为 0。 |
| 点击发送 | 服务端仅收到 1 次 POST。metadata 的分段头声明 application/json，未携带 filename。表单解析得到完整对象，第二个字段为文件「库存 清单.bin」。 |
| 核对附件 | 收到的字节与测试文件的 SHA-256 均为 `3fa5ed2e6b69f220c212fbac9da7f2da46abc74f5de277c30df1f5ff46121f6e`。 |
| 独立运行系统 cURL | 从剪贴板取打包版生成的命令，使用测试环境变量填入含双引号、反斜杠的 api_key。命令中没有测试 Key 明文。执行前 0 次请求，执行后 1 次，服务端逐项核对对象和附件通过。 |

运行 `npm run typecheck`、`npm run package`、`node scripts/http-multipart-json-smoke.mjs` 与带 `--curl` 的独立场景通过。原有 `http-multipart-smoke.mjs` 的普通文本及同名双文件上传回归也通过。

[编辑与格式化](assets/http-multipart-json/editor.png) · [发送后的实际请求](assets/http-multipart-json/sent.png)
