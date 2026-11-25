# 请求库复制文件夹验收

macOS arm64 打包版，使用隔离配置和两个回环服务模拟订单 v1、v2。源目录「订单 v1 / 结算」含两个手动排序的 HTTP 请求和一个空目录「留档」。上级目录还保存了 WebSocket 请求、服务基址、鉴权和公共请求头。

| 操作 | 实际结果 |
| --- | --- |
| 从文件夹菜单选择「复制文件夹…」 | 名称预填「订单 v1 副本」。取消后请求和文件夹清单与操作前相同。输入已有名称会提示冲突，可以留在弹框里改名。 |
| 输入「订单 v2」并确认 | 同级出现新目录。逐项比对三层目录、手动排列的请求、WebSocket 定义、请求示例及其静态响应，内容一致。目录、请求和示例分配了各自的新 ID。 |
| 修改 v2 并退出重开 | v2 服务基址改用 `v2Url`，「测试订单」示例正文保存为 `{"version":2}`。重开后两个目录的排序仍相同。v1 预览指向 v1，示例仍为 `{"version":1}`。v2 预览指向 v2，示例为修改后的内容。 |
| 手动发送 v2 示例 | 此前两台服务收到的请求均为 0。点击发送后仅 v2 收到一次 POST，收到 `mode=trial`、继承的 `tenant=north`、公共请求头及测试鉴权，正文为版本 2。已停用的查询参数和请求头均未发送。 |

已运行 `npm run typecheck`、`npm run package`、`node scripts/http-folder-copy-smoke.mjs`。同一打包版通过 `http-library-order-smoke.mjs`，回归了拖动排序、跨目录移动以及重开后的草稿和历史。

[复制对话框](assets/http-folder-copy/copy.png) · [重开后的两组请求](assets/http-folder-copy/restored.png) · [v2 实际响应](assets/http-folder-copy/sent.png)
