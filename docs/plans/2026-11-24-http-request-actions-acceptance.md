# 已保存请求的复制、另存为和删除

macOS arm64 打包版，临时工作台配置和回环 HTTP 服务。「订单」和「库存」各有一条名为「查详情」的 POST 请求。验收脚本离线写入两条历史记录，每条绑定不同的请求 ID。服务端独立计数。

| 操作 | 验收结果 |
| --- | --- |
| 在订单原标签里修改路径参数和 JSON 正文，从搜索结果菜单复制 | 副本位于订单目录，保留已保存的路径参数 42、原始正文、鉴权和停用的行；原标签继续保留 73 和编辑后的正文。副本有独立 ID，历史为空。 |
| 从编辑器另存为「查详情 草稿版」，选择库存目录 | 新标签中的请求保存了 73 和含中文的草稿正文、停用参数及鉴权。源模板与修改前逐项一致，原标签仍可继续编辑。 |
| 对「订单 / 查详情」先取消删除，再确认删除 | 取消后四条模板均在。确认后剩下三条；库存同名请求、列表副本和另存的新请求都可用。订单原标签转为独立草稿。 |
| 退出重开并核对历史 | 三条模板和未保存草稿恢复。两条预置历史仍归各自的原 ID，两份新请求的历史均为空。 |
| 核对本地服务 | 全程业务请求数为 0。 |

## 复现

运行 `npm run typecheck`、`npm run package` 和 `node scripts/http-request-actions-smoke.mjs`。目录搜索与移动可用 `node scripts/http-library-smoke.mjs` 回归验证。

[列表操作菜单](assets/http-request-actions/menu.png) · [另存为](assets/http-request-actions/save-as.png) · [确认删除](assets/http-request-actions/delete.png)
