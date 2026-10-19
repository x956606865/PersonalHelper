# 项目资源核心实施记录

计划：[项目资源实施计划](project-resources-plan.md)。基线 `de7bbbb`。

## U1 契约与迁移

已新增项目内容、里程碑、概览的数据契约和第 6 个迁移；项目附件有显式外键、独占归属与 ready 状态约束。既有任务附件清理已覆盖全部归属。旧的五个迁移未修改。

验证证据：

- 行为改变：是。先添加 `tests/project-resource-contract.test.ts`，观察到新增契约模块尚不存在的构建失败；实现后发现并修正 Zod 可选字段中的默认值使空文档 patch 被误接受的问题。
- 先添加 `tests/project-resource-schema.test.ts`，真实 Electron SQLite 中观察到 `5 !== 6`；迁移实现后通过。验证旧备注保留、日期、归属唯一、50 个附件上限、跨项目关联约束与全局清理保护。
- 已检查现有 core、organization、subtasks、recurrence、task-notes 测试。旧升级测试的最终版本断言改为迁移列表长度，失败迁移的历史版本断言保留。
- 类型检查通过；浏览器契约／Mock 打包通过，契约测试 17 项通过；完整核心测试 114 项通过。

U2–U5 尚在实施；最终桌面验证、交接文档和审查结果将在完成后补入。
