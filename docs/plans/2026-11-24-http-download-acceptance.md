# 发送并下载响应文件 · macOS 打包版验收

2026-11-24，使用隔离配置运行 Rei 工作台打包版。本机和 QA 分别指向两个独立计数的回环 HTTP 服务。QA 接口要求测试 Bearer Token，并返回固定内容的 ZIP。

| 操作 | 实测结果 |
| --- | --- |
| 在 QA 点「发送并下载」，取消保存 | 两个服务请求数均为 0，历史为空，草稿保留。 |
| 再次下载，选择「QA 报表.zip」 | QA 收到一次已鉴权的 `GET /report.zip?kind=weekly`，本机收到零次。面板显示 200 OK、文件名和 8,388,608 字节，历史新增一条。 |
| 比较服务端文件与下载文件 | 长度与 SHA-256 一致，`unzip -tq` 通过。两份文件的 SHA-256 均为 `102fd970dc5ad878b63517e3b1d31523ee0f6bea4b81f7cfd76fd7aecff6df0e`。 |
| 另发一条分段响应，以已有文件为目标，中途点「取消请求」 | 服务端观察到连接关闭，目标文件保留原内容，临时下载文件已清理。 |

另行确认打包版能唤起 macOS 原生保存面板。辅助功能自动化未能稳定操作面板内的按钮。可重复验收脚本模拟取消和所选路径，从页面发起真实请求，再检查服务端计数和落盘文件。

复测依次运行 `npm run typecheck`、`npm run package` 和 `node scripts/http-download-smoke.mjs`。

[取消后](assets/http-download/cancel-before-send.png) · [下载完成](assets/http-download/saved.png)
