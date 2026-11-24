# 复制当前请求为 cURL

在 macOS arm64 打包版中建立「本机」和「QA」两个环境，分别指向独立监听的回环地址。QA 使用本次运行生成的 Bearer Token。先保存一个请求，再修改它的路径、两个同名参数和 JSON 正文，直接复制这份尚未保存的草稿。

| 核对项 | 打包版实测结果 |
| --- | --- |
| 点「复制为 cURL」 | 本机和 QA 的请求计数均为 0。系统剪贴板含 QA 地址和对 `API_TOKEN` 的引用，没有测试 Token 明文。 |
| 在工作台终端设置测试变量，再按 ⌘V | 底部编辑器内容与剪贴板逐字相同。回车前两个服务仍各收到 0 次请求。 |
| 按回车 | 只有 QA 收到一次 POST，路径和参数为 `/release?tag=beta&tag=stable`。服务端验证 Bearer Token 通过，返回 200；本机计数为 0。 |
| 核对原始请求体 | 服务端收到 `application/json`，正文 99 个 UTF-8 字节与草稿逐字节一致，包含中文、`O'Reilly`、字面量 `$HOME`、JSON 字符串内的转义换行，以及排版和末尾的实际换行。 |

复现命令为 `npm run package` 和 `node scripts/http-copy-curl-smoke.mjs`。

[复制后的 QA 草稿](assets/http-copy-curl/copied.png) · [终端执行结果](assets/http-copy-curl/executed.png)
