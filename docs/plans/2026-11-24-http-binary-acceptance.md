# 用文件作为二进制请求体

在 macOS arm64 打包版中使用隔离配置和本地 HTTP 服务，将仓库的图标复制为 `工作台 图标.png`。服务端读取整个请求体并独立计算 SHA-256。

| 操作 | 实测结果 |
| --- | --- |
| 为 PUT 选择「二进制文件」并选中 PNG | 界面显示文件名和 479,165 字节，默认媒体类型为 image/png。手动填写 application/octet-stream 后保存请求。 |
| 新建标签后切回原标签，复制为 cURL | 原标签保留选中的文件和手动填写的 Content-Type。复制的命令使用 --data-binary 引用选中文件。服务端请求次数为 0。 |
| 点「发送」 | 服务端收到一次 PUT /objects/icon，Content-Type 为 application/octet-stream，正文为 479,165 字节。服务端与本地的 SHA-256 均为 `692c8f440eeaf54eb2ba6fc2c58779e141a7555ede246c29bbafbc289b63c053`。 |
| 查看「实际请求」，退出重开，再从历史打开新草稿 | 快照显示文件名和字节数。恢复的标签和历史新草稿均显示原文件名并要求重新选择，新草稿保留 PUT 和 Content-Type。重新选文件后可发送，服务端计数仍为 1。 |
| 回归 multipart 上传 | 同一 files 字段的两个文件顺序、名称和各自的哈希均正确，中文备注完整，服务端仅收到一次请求。 |

运行 `npm run typecheck`、`npm run package`、`node scripts/http-binary-smoke.mjs` 和 `node scripts/http-multipart-smoke.mjs`。

[发送前](assets/http-binary/ready.png) · [实际请求](assets/http-binary/sent.png) · [从历史打开](assets/http-binary/history-draft.png)
