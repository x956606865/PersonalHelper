# 从历史请求打开新草稿

macOS arm64 打包版，隔离工作台配置，两个回环 HTTP 服务分别模拟 QA 和本机。每个服务记录收到的方法、URL、请求头和正文。

| 操作 | 核对结果 |
| --- | --- |
| 向 QA 发送订单 42，随后把原标签切到本机，改成订单 73 和另一份 JSON，退出重开 | 原标签恢复为本机、73 和修改后的正文。QA 已收到 1 次，本机 0 次。 |
| 从 QA 历史点「在新标签编辑」 | 打开第二个独立标签。草稿保留 QA、POST、实际地址、两个同名 tag 的顺序和最初的 JSON。 |
| 清空了 QA 的 token 环境变量后检查新草稿 | 鉴权页保留 Bearer 和变量名 token。界面提示缺少 token，发送按钮禁用。 |
| 填入新的 QA Token，把地址中的 42 改成 43 | 手动发送前仍为 QA 1 次、本机 0 次。点击发送后 QA 收到第 2 次，核对地址、参数顺序、原正文、新 Token 和原会话 Cookie。 |
| 回到原标签，再清除环境中的会话 Cookie，从同一条历史打开草稿 | 原标签仍为本机、订单 73 和修改后的正文。新草稿提示补填 Cookie，发送按钮禁用。最终 QA 2 次，本机 0 次。 |

历史数据库的写入检查及字节检查均通过，历史中未出现测试 Token 或会话 Cookie 的明文。只有保留了发送快照的记录能打开新草稿。较早快照中无法还原的鉴权值需补填，文件上传需重新选择文件。

运行 `npm run typecheck`、`npm run package` 和 `node scripts/http-sent-request-smoke.mjs --edit-history`。

[历史详情](assets/http-history-draft/history.png) · [编辑后的新草稿](assets/http-history-draft/draft.png)
