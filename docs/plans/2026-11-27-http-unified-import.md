# 环境管理与统一导入验收

在 macOS arm64 打包版以临时配置运行 `scripts/http-unified-import-smoke.mjs`。所有请求均指向本机测试服务。

| 操作 | 实测结果 |
| --- | --- |
| 打开环境管理，再从顶部「导入」选择含接口和环境的 Apifox 项目 | 管理面板没有导入入口。预览中取消「全选请求」，确认后只保存一个环境，已保存请求仍为零。 |
| 从顶部「导入」同时选择一个 Postman Collection 和一个独立环境文件，两者扩展名均为 .txt | 根据内容识别出一条请求和一个环境，确认后各保存一次。 |
| 一起导入 Bruno 多环境和 Hoppscotch 环境 | 导入前可分别勾选。Bruno 子环境保留父环境变量和已停用的变量，Hoppscotch 空当前值回落到初始值。 |
| 粘贴 Insomnia v5 环境 YAML，再选择 v4 JSON 文件 | 两种格式均识别为环境。子环境继承基础变量并可覆盖同名变量，保密字段的值留空。 |
| 再次选择同名环境后取消，退出重开 | 九个环境和一条请求保留。选择器只有「无环境」和环境名称。取消未增加副本。 |
| 从 QA 打开双栏管理面板，更改 region，切换时选择继续编辑，保存后再编辑另一环境并保存关闭 | 两次修改各自落盘。当前请求保持 QA。在 960 × 640 窗口核对面板和编辑区均无需横向滚动。 |
| 重开后选择 QA，手动发送 | 在此之前测试服务收到零次请求。点击发送后收到一次 `/qa/orders`，响应 200。 |

多文件 OpenAPI 引用、重复导入、已有请求格式、Postman 导出再导入和 Cookie 管理另以原有打包脚本回归。

[右上角环境控件](assets/http-unified-import/toolbar.png) · [环境管理截图](assets/http-unified-import/manager.png) · [集合和环境混合预览截图](assets/http-unified-import/mixed.png)

导出结构参考了 [Insomnia 文件格式](https://developer.konghq.com/insomnia/import-export/)、[Bruno 官方环境样本](https://github.com/usebruno/bruno/blob/main/e2e/tests/environments/fixtures/environment-exports/bruno-collection-environments.json)及 [Hoppscotch 环境定义](https://github.com/hoppscotch/hoppscotch/blob/main/packages/hoppscotch-data/src/environment/index.ts)。
