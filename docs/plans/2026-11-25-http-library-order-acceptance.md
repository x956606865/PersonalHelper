# 请求目录树拖拽排序验收

2026-11-25，macOS arm64 打包版，使用隔离配置和本机 HTTP 服务。手动顺序作为本机工作台中各项目的目录树显示偏好保存。跨目录拖放使用现有的请求和文件夹移动接口。

| 操作 | 实测结果 |
| --- | --- |
| 在「查订单」上发送一次 POST，再编辑正文 | 生成一条真实历史，草稿与已保存的正文不同。此时服务端收到 1 次请求。 |
| 在「待整理」内拖动三个请求 | 顺序为「登录 → 创建订单 → 查订单」。 |
| 把当前打开的「查订单」拖到折叠的「业务 / 订单」上 | 目标文件夹展开并显示请求。原标签保留未发送的正文，已保存正文仍为原值。预览中 X-Tenant-ID 为 orders-qa，来源为「业务 / 订单」。 |
| 切换到另一个项目并排序，正常退出后重开 | 两个项目使用相同的请求 ID。两边的目录、顺序均按各自项目恢复。原项目中的「查订单」仍在目标目录，草稿和原历史详情逐项一致。 |
| 把文件夹拖回根目录、再拖入另一文件夹 | 路径正确更新。尝试把父目录拖入子目录后，原层级保持完整。 |

服务端最终仍只收到最初用来建立历史的那次 POST。排序、移动、预览和恢复期间新增请求为零。

通过 `npm run typecheck`、`npm run package` 和 `node scripts/http-library-order-smoke.mjs`。使用同一打包版回归 `http-bulk-move-smoke.mjs` 和 `http-folder-actions-smoke.mjs` 均通过。

[拖拽后的顺序](assets/http-library-order/ordered.png) · [新目录的继承来源](assets/http-library-order/headers.png) · [重开后的目录和草稿](assets/http-library-order/restored.png)
