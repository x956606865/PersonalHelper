# 接口请求树展开状态验收

2026-11-27，在独立配置中运行 macOS arm64 打包版。用同一脚本分别测试提交 `e20a4ab` 的打包版和修复版。

- **重开工作台**。把「业务接口」和「运维接口」全部收起后退出。旧版重开时「业务接口」再次展开，修复版中两个目录都保持收起。
- **嵌套状态**。重开后展开「业务接口」，子目录「订单」保留收起状态。再展开「订单」，「查订单」的示例保留之前手动展开的状态。
- **项目隔离**。「库存项目」有相同的目录名。来回切换并重开后，该项目的「业务接口」仍展开，「运维接口」仍收起。
- **搜索**。搜索期间切换结果的示例列表，清空搜索后保留原树状态。已有搜索回归也通过，选中搜索结果后清空搜索，原滚动位置恢复为 260 像素，未发出 API 请求。

验证命令为 `npm run typecheck`、`npm run package`、`node scripts/http-library-tree-state-smoke.mjs` 和 `node scripts/http-example-search-smoke.mjs`。

[重开时的目录](assets/http-library-tree-state/reopened.png) · [逐层展开](assets/http-library-tree-state/nested.png)
