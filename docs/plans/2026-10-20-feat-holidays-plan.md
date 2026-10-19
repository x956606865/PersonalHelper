# 中国大陆节假日与调休核心

日期：2026-10-20。执行依据：用户同意“国务院公告为依据、holiday-cn 年度 JSON 获取、本地缓存查询”的方案并要求继续。核心、Mock、示例和完整 UI 对接由 Codex 交付，正式 UI 由其他开发者负责。

## Goal Capsule

让今日与日历可以读取可靠的放假／补班标记，并为后续仅工作日重复提供同一套带完整性信息的日期判断。查询只读本地缓存；更新在后台进行，失败保留最近有效数据。

## Product Contract

- R1：采用中国大陆国务院办公厅年度公告；通过 [holiday-cn](https://github.com/NateScarlet/holiday-cn) 获取年度 JSON，保存原公告链接和内容版本。首次安装内置经公告核对的 2025、2026 数据。
- R2：明确的放假／补班记录覆盖普通星期规则；缺少覆盖所需年度数据时返回 unknown 和 `isWorkday: null`，不可默认认定工作日。仅日期按公历原样匹配，不随时区换日。
- R3：处理公告标题年份与日期年份的差异。12 月同时检查次年文件；同一天有多份年度记录时采用较新年度文件。已明确的日期记录可独立确认，普通星期规则必须有完整年度覆盖。
- R4：启动后台检查当前年及相邻年，距该年上次检查不足 24 小时则跳过。提供手动按年刷新，支持当前年再次修订。查询不发网络请求。
- R5：年度数据完整校验后原子替换；网络失败、404、无效数据保留已有内容，记录检查结果。相同年度并发刷新合并；退出中止网络请求后关闭数据库。
- R6：今日固定返回当天节假日信息；日历默认含节假日，可通过内容类型筛选隐藏。节假日是全局日期信息，不因项目筛选或项目归档消失。更新事件使两个查询失效并重新读取。
- R7：完整交付类型、客户端、Mock 场景、可执行示例、真实 Worker／IPC、多窗口事件、重启持久化、迁移和 UI 对接文档。

session-settled: user-approved — R1、R2、R4、R5 的来源、缓存、刷新与缺失数据原则已获用户同意。R3 是落实已确认跨年检查的技术边界，R6 沿用全局节假日的展示用途。

## Scope Boundaries

本阶段实现节假日核心及 Today／Calendar 数据接入，不实现正式页面、重复日程引擎、任务自动改期、地区／企业自定义假期、农历推算、RSS 或独立云服务。后续工作日重复消费 `isWorkday`；本阶段不声称已实现重复日程。

## Planning Contract

- 原始来源仅固定 HTTPS holiday-cn 路径，调用方不能传 URL。限制响应大小、超时和格式；不自动推算未来年度公告。
- 年度快照和检查元数据存 SQLite schema 9；内置快照只填充不存在的年度，不能覆盖已经下载的修订。
- 浏览器可导入的契约、投影与 Mock 不依赖 Node／Electron。
- Holidays 0.1.0；Schedule 新增日期元数据并升级到 0.2.0，在对接文档说明迁移。应用版本 0.0.10。
- 保留逐年度更新结果：一次多年度刷新可部分成功；每年内部原子，失败年度旧数据不动。此结果用正常刷新报告表示，存储／传输错误仍遵循公共 Result。
- 证据策略：日期和缺失覆盖先写失败用例；存储、并发和传输按其真实入口验证。网络测试使用受控响应，另记录一次真实来源获取，避免常规测试依赖公网。

## Implementation Units

### U1. 契约与工作日判断

Files：`src/contracts/holidays.ts`、`src/contracts/holidays-wire.ts`、`src/core/holiday-data.ts`、`src/core/holiday-projection.ts`、内置年度 JSON／许可／来源清单、`tests/holiday-contract.test.ts`、`tests/holiday-projection.test.ts`。

Approach：定义查询、逐日分类、年度可用性／更新信息、刷新报告、失效事件；定义固定来源解析和标准化；内置数据保留上游许可。Patterns：`schedule.ts`、`task-dates.ts`、`schedule-projection.ts`。

Verification：补班周末、放假工作日、普通星期、未知年度、12 月跨年、相邻公告覆盖、重复日期／错误年份拒绝；快照字段一致且可浏览器打包。

### U2. 持久缓存和后台刷新

Dependencies：U1。Files：`src/core/holiday-store.ts`、`src/core/holiday-refresh.ts`、`src/core/schema/0009-holidays.sql`、`tests/holiday-store.test.ts`、`tests/holiday-refresh.test.ts`。共享迁移注册由 U4 统一接入。

Approach：原子替换年度数据，初始种子幂等；后台 HTTP 有界读取；按年合并并发；检查元数据、版本、失败保留、每日启动检查和关闭中止。Patterns：ResourcePorts、现有事务与事件。

Verification：迁移不改用户内容；重开仍可查询；修订移除旧日期；无效／超时／404 保留缓存；并发只发一次请求；相同内容检查更新时间不伪造内容变更；关闭后不写库。

### U3. 客户端和独立 Mock

Dependencies：U1。Files：`src/client/holidays-client.ts`、`src/mocks/holidays.ts`、`src/mocks/holiday-fixtures.ts`、`src/examples/holidays-client.ts`、`tests/holiday-client.test.ts`、`tests/holiday-mock.test.ts`。

Approach：校验输入和回复；明确读／写中断语义；Mock 共用数据解析与日期投影，提供正常、缺失、失败、修订和慢响应；示例订阅、读取、手动刷新与清理。

Verification：恶意／不匹配回复拒绝；入参和结果隔离；取消订阅；失败后保留数据与恢复；Mock 与真实缓存的行为可比较。

### U4. 今日、日历与桌面接线

Dependencies：U2、U3。Files：现有 TaskStore／Worker／wire／main／preload／desktop、Schedule 契约／投影／存储、共享 Workspace Mock、构建和测试脚本；新增集成／parity／desktop smoke 测试。

Approach：注册 schema 9；启动不等待网络，关闭先中止刷新；公开 `window.reiPanel.holidays`，广播失效事件；日历和今日同一缓存投影；原有四种来源行为保持一致。

Verification：真实 Worker 查询、刷新报告、Schedule 一致性、多窗口事件、重启持久化；迁移与全部现有测试通过；类型与浏览器打包检查。

### U5. 验证和完整交付

Dependencies：U4。Files：`docs/modules/holidays.md`、功能索引／需求／架构存储说明、`docs/engineering/features/holidays.md`、相关 Today／Calendar 对接、`docs/engineering/holidays-core.md`、证据文件、README、版本与示例脚本。

Approach：按 12 节模板补全字段、状态、错误、事件、覆盖不足、来源与兼容迁移；执行开发和打包桌面验证，完成简化与正式代码审查并修复有效问题。

## Verification Contract

`npm run typecheck`、`npm run test:contracts`、`npm run test:core`、`npm run test:task-schema`、节假日示例、build／package、开发及打包双窗口／两次启动 smoke。涉及真实网络的证据单独记录 URL、获取时间、内容摘要与核对依据，不能用 Mock 成功替代。

## Definition of Done

R1–R7 的本阶段行为均有真实实现及对应证据；正式 UI 与重复引擎的未交付边界明确。用户数据迁移保留，查询不依赖联网，失败不清空有效缓存。所有公共入口、Mock、文档与版本一致，审查问题处理完毕。本仓库无远端，交付本地提交，不创建 PR。
