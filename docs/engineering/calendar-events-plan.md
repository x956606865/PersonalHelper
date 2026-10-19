# 手动日程基础核心实施计划

日期：2026-10-19。起点：`aca6624`；分支：`feature/calendar-events`。

## 目标与完成条件

交付 F-C01 手动日程的严格契约、SQLite、Electron 文件能力与客户端、共享 Mock、示例和完整 UI 对接文档。覆盖 CALENDAR-R1、R2、R4、R13–15、R22 及本次确认的 R24–27。日程可独立存在或关联一个项目，可创建、读取、分页列出、编辑和直接删除。

本轮不实现正式产品 UI、提醒、完成状态、重复日程、日程历史或回收站、今日／日历的日期范围聚合、拖动改期、外部日历同步。CALENDAR-R5 的今日呈现与 F-C03 聚合在后续阶段接入；不能把本轮基础列表当成已完成日历查询。

## 已确定的产品规则

- CALENDAR-R24（session-settled，用户明确确认）：全天开始及结束日期均包含当天；相同日期表示单日，结束不得早于开始。
- CALENDAR-R25（session-settled，用户明确确认）：定时日程保存实际时刻，随 Mac 当前时区显示；结束严格晚于开始。沿用现有日期工具，夏令时不存在的时刻要求重选，重复时刻显式选择一次。
- CALENDAR-R26（session-settled，用户明确确认）：内容采用 Markdown，仅允许 PNG/JPEG/GIF/WebP 图片，每张最多 100 MiB，每个日程最多 50 张，复制到内部；删除正文标记不删除图片。文字链接沿用现有外部链接规则。
- CALENDAR-R27（session-settled，用户明确确认）：直接删除日程并清理内部图片，不设回收站；关联项目归档后仍可创建、编辑和删除日程。

## 技术决策

1. 新增 `CalendarEventsClient`，由 `window.reiPanel.calendarEvents` 和共享 Mock 暴露。新契约 0.1.0，应用 0.0.8、schema 7；其他客户端版本保持不变。
2. `time` 为全天 `{kind:'all-day', startDate, endDate}` 或定时 `{kind:'timed', startInstant, endInstant, timeZone}`；时区记录输入上下文，显示转换不改已存实际时刻。时间整体修改，避免半个有效区间。
3. 每个日程有独立 revision。创建、修改、图片导入／移除和删除均遵守既有 CAS、无变化不增版本、提交后事件及写入结果未知规则。改变项目只更新日程，不修改项目本身的 revision。
4. 基础列表返回元数据，按 updatedAt / id 倒序分页；项目过滤区分全部、指定项目和无项目。默认隐藏归档项目，可显式包括；游标绑定过滤条件。正文和图片按需 get，日期范围聚合留给后续 F-C03。
5. 新增第 7 个迁移，保留 0001–0006 的字节和校验和。`calendar_events`、`calendar_event_images` 用显式外键；四类资料独占资产、受引用资产保持 ready、图片类型和数量由 SQL 与 API 共同约束。
6. 图片复用已有文件队列、字节类型识别、选择凭证、私有预览、另存及关闭等待。全局清理必须先识别第四种归属；拒绝非图片不发布资产、不增加 revision。

## 实施单元

### U1 契约与安全迁移

- Dependencies：无。
- Files：contracts/calendar-events.ts、result.ts；core/calendar-event-ports.ts、project-resource-ports.ts、task-store.ts（仅事件类型）、schema/0007-calendar-events.sql、task-migrations.ts、task-notes-store.ts（全归属清理）；日程契约／迁移测试及测试脚本；需求与计划、实施报告。
- Approach：先通过缺少模块和 schema 7 的失败证明，再实现可独立提交的基础层。复用已有 ID、名称、Markdown、图片元数据和日期工具。
- Verification：全天含末日、定时严格正区间、DST 与跨区显示、拒绝完成／提醒／重复字段；绑定游标；6→7 保留旧内容和失败回滚；四归属独占、图片类型／ready／上限、清理保护。

### U2 日程存储

- Dependencies：U1。
- Files：core/calendar-event-store.ts、tests/calendar-event-store.test.ts。
- Approach：使用既有 ResourcePorts 事务边界实现 CRUD、列表和图片元数据生命周期。删除先解除图片关系并标记清理，文件由统一队列处理。
- Verification：先观察新增测试失败；保存、重启、跨全天／定时切换、CAS/no-op、独立／项目过滤与归档编辑、项目转移、分页、图片元数据、删除保留项目及其他资料。

### U3 图片运行时、wire 与客户端

- Dependencies：U1。
- Files：contracts/calendar-events-wire.ts、client/calendar-events-client.ts、core/calendar-event-images.ts、main/task-notes-host.ts；tests/calendar-event-images.test.ts、tests/calendar-event-host.test.ts。
- Approach：复用统一队列与现有宿主，扩展第三个具名请求入口，不暴露通用文件或 IPC 能力；保留现有任务／项目行为。所有新请求和返回均校验。
- Verification：先证明缺少图片能力；只接受四种图片、错误类型清理临时副本、并发／版本冲突、四归属互不误删、窗口凭证和释放、关闭期间另存、未知写结果；既有文件能力继续通过。

### U4 共享 Mock 与示例

- Dependencies：U1。
- Files：mocks/workspace.ts、mocks/calendar-event-fixtures.ts、examples/calendar-events-client.ts、scripts/calendar-events-example.mjs、tests/calendar-events-mock.test.ts。
- Approach：在同一个 workspace 中实现日程客户端，复用事务回滚、事件、项目和图片字节；夹具覆盖全天、定时、跨天、独立／项目及缺失图片。
- Verification：先观察缺少客户端；与契约一致的 CRUD、CAS、过滤、归档、图片、失败回滚与订阅；示例可浏览器打包且默认仅使用内存。

### U5 系统集成与交付

- Dependencies：U2–U4；宿主可在其独占文件中接入已固定的 U1 契约。
- Files：TaskStore、Worker、Core wire、main/preload/desktop bridge、测试脚本与新 Mock／真实 Worker 共享行为测试；desktop smoke、版本及 F-C01 完整交接、索引、README、实施报告和验证证据。
- Verification：完整类型／契约／核心／SQL回归；共享后端行为和原功能；开发／打包双窗口与两次启动，原图删除后预览／另存、日程删除清理且其他附件保留；简化和正式代码审查，修复有效发现后本地提交。

## 执行安排

native 引擎；U1 提交后，U2、U3、U4 从干净基线作为三个独占文件 worker 并行执行；不写 Git、不运行共享构建。宿主完成集成和权威验证、记录证据、按完整逻辑单元提交。仓库无远端，本轮仅本地提交。进度写入实施报告和 Git，不改变本计划正文。
