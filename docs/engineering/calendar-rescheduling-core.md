# 日历改期核心交付记录

更新日期：2026-10-20。应用 0.0.12；CalendarRescheduling 0.1.0、CalendarEvents 0.2.1、Tasks 0.6.0、Schedule 0.3.0；SQLite schema 10。实施依据见[计划](../plans/2026-10-20-1532-feat-calendar-rescheduling-plan.md)，完整接入见 [F-C04](features/calendar-rescheduling.md)。

## 已交付

浏览器可用纯准备函数从完整快照、抓取日期与目标日期生成最小来源更新。支持任务单字段／双字段、仅日期／具体时刻、跨天日程任意显示格、重复任务 current／series 和重复日程 this／future／all。秒和毫秒、原存储时区、日程实际时长保留；DST 缺口要求编辑，重叠按字段明确选择。

修复选中已移动例外再次 future 改期后仍留在旧时间的问题。显式 time 更新所选存活例外的时间覆盖与快照，保留原身份和非时间覆盖；其他例外、规则修改未带 time 及 all 语义不变。依然一次来源事务，无补偿写入、无新增迁移或依赖。

客户端示例展示明确选择、同版本根读取、过期草稿失效、一次提交、冲突／未知读回和已保存但刷新失败。无关来源通知只刷新日历，来源或视图改变使未提交草稿失效；保存期间的改变不会丢失成功结果，也不会在拒绝后重新激活旧草稿。

## 实现与证据

| 单元 | 完成内容 | 证据 |
| --- | --- | --- |
| U1 | 纯准备、输入关联校验、完整精度日期解析 | 新模块缺失先失败；普通事件附带规则与历史午夜回拨回归先失败再修复；15 项纯准备及日期契约 |
| U2 | 所选 future 例外修正 | 先复现 25 日未变 27 日；纯引擎、SQLite 重开、事务拒绝、Mock／Worker 同结果 |
| U3 | 明确选择、生命周期和保存恢复示例 | 初始缺模块失败；保存中失效后拒绝错误恢复为 rejected 的两项回归先失败再修复；25 项流程测试 |
| U4 | 三后端改期与真实桌面证明 | 混合日期／拆分、跨月中间格、午夜结束、原身份例外、旧版本拒绝、失败回滚与重开一致 |
| U5 | 十二节交接、模块边界、索引、版本与证据 | [功能文档](features/calendar-rescheduling.md)、[证据 JSON](evidence/calendar-rescheduling-2026-10-20.json) |

实际执行：

- `npm run typecheck` 通过；仓库未配置 lint。
- `npm run test:contracts`：198 项通过，浏览器打包通过。
- `npm run test:core`：259 项通过，包含真实 SQLite 和 Worker；原假日 HTTP 测试使用本地监听端口，需在允许端口的环境执行。
- `npm run test:task-schema`：7 组通过，schema 仍为 10。
- `npm run example:calendar-rescheduling`、`npm run package` 通过。
- `npm run test:smoke` 与 `npm run test:packaged` 原存储诊断通过，各两次启动、每次 8 项。
- 十二节交接的相对链接全部存在，TypeScript 片段实际打包并执行通过。
- `npm run test:desktop` 与 `npm run test:desktop:packaged`：各两个真实窗口、两次完整进程启动通过。首次 driver 73／observer 54，重启 driver 68／observer 56。

桌面以示例 controller 经真实 sandboxed preload 保存双字段已完成任务；以同一纯 helper 保存跨月日程和已移动例外的 future 时间。另一个窗口收到任务／日程失效并读到保存结果。重启后精确时刻、完成状态、例外原身份和 scoped 图片仍在；源文件删除后的图片导出及最终清理继续通过脚本字节／文件断言。真实 Today 查询也读到移动后的跨天日程。

环境：macOS arm64，CLI Node 22.20.0；Electron 44.9.0／内置 Node 24.22.0／SQLite 3.53.4。开发隔离目录 `.cache/desktop-tests/development-lVKlpj`，打包隔离目录 `.cache/desktop-tests/packaged-ADPRQE`。测试使用隔离数据库，不写正常应用数据。未重新做 Finder 人工观察、签名分发或其他架构验证。

## 实施中修正

U3 的延迟拒绝回归暴露旧草稿被重新开放，增加保存期间失效标记并保留最终写结果。测试类型适配使用公共 FieldIssue.field。U4 首次桌面夹具扩大查询范围时误改事件结束日，已修正；新增持久任务使旧 smoke 的全库数量从七项变为八项，同步三个基线断言后开发／打包重跑通过。这些夹具修正没有改变生产来源行为。

简化检查采用 `ce-simplify-code`：复用日程 UUID 工具，移除六处重复说明；保留写后刷新顺序、精确日期相交与所有证明测试。U4 后续变更仅增加验证与版本，U5 为文档，没有新增需要简化的产品机制。

## 审查

`ce-code-review` 已完成，run `20261020-181007-524a66eb`，原始产物目录 `/tmp/compound-engineering-501/ce-code-review/20261020-181007-524a66eb`。八个本地审查视角及独立验证确认两项 P2；未发现 P0／P1。按用户要求未启动外部跨模型审查。审查快照是 `4c9fc23` 加当时文档；以下修复由实施方完成，不把原审查回执冒充修复后再次审查。

- #1：合法项目筛选因对象字段顺序不同被误判为上下文改变。改为比较实际筛选含义，同时覆盖类型集合顺序及显式默认值；两项回归先失败后通过。
- #2：编辑 future／all 规则后切回 this 残留规则而无法保存。切换时清除旧规则；回归先失败后通过，确认根规则不变、只保存选中实例。
- 三类测试建议全部补齐：未知结果但未提交／读回失败、关联和无关项目通知、字段／范围／钟点改变后重新选择 DST。新增五项行为测试，未为这些覆盖建议修改生产逻辑。

两项修复均内联完成，提交 `e9eb4c8`；没有跳过或遗留项。最终类型、198 项契约、25 项客户端流程、示例及重新构建的开发／打包双窗口重启验证全部通过。259 项核心和 7 组 schema 证明来自 U4，后续改动只涉及示例 controller。重新核对计划 R1–R9、U1–U5、验收例与完成条件后均已完成；完整回执摘要、原始发现和处理记录保存在[证据 JSON](evidence/calendar-rescheduling-2026-10-20.json)。

## 接入与限制

从 [F-C04](features/calendar-rescheduling.md)接入。ready 不是来源保存已成功；规则与截断仍由核心校验。all／future 重设模板而不承诺逐项平移所有历史例外。未保存草稿仅在调用方内存；OUTCOME_UNKNOWN 必须读回，不能自动重放。

正式月／日视图、鼠标／键盘拖动、范围选择、焦点和动效仍未实现。本次按计划交付改期核心及可运行对接流程。没有对极密集快照给出未实测的性能承诺。后续 F-D03 今日排序、env、服务和发售能力仍按各自阶段推进。
