# 请求文件夹改名与整组移动 · macOS 打包版验收

打包版使用临时配置。「业务接口 / 库存 / 归档」和「业务接口 / 订单」各有一条「查详情」请求，分别指向本地计数服务的 `/inventory/detail` 和 `/orders/detail`。测试离线预置两条不同正文的历史，整个验收过程可从零开始计数。

| 操作 | 实测结果 |
| --- | --- |
| 打开「库存」行末菜单，先改名为「订单」，再改为「库存服务」 | 同级重名时弹框提示冲突，继续编辑即可保存为「库存服务」。 |
| 选择「移动到…」 | 目标列表包含根目录和「供应链」，排除当前文件夹及「归档」。直接调用主进程接口尝试移动到自身或后代也被拒绝。 |
| 移到「供应链」并正常退出重开 | 搜索 `/inventory` 仅命中「供应链 / 库存服务 / 归档」。搜索「查详情」命中两条，另一条仍显示「业务接口 / 订单」。 |
| 查看库存请求原历史 | 原响应正文可读，历史详情与移动前逐字段一致。两个请求的 ID、参数和请求头均与原记录一致。服务器收到 **0 次请求**。 |

原多层分组脚本也已通过，覆盖从新菜单创建子文件夹、移动单条请求、重开和按名称或 URL 搜索。

复测运行 `npm run typecheck`、`npm run package`、`node scripts/http-folder-actions-smoke.mjs` 和 `node scripts/http-library-smoke.mjs`。

[文件夹菜单](assets/http-folder-actions/folder-menu.png) · [移动后的目录树](assets/http-folder-actions/moved-tree.png) · [重开后的搜索结果](assets/http-folder-actions/reopened-search.png)
