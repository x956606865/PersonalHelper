# 中国大陆节假日核心交付记录

更新日期：2026-10-20。应用 0.0.10、Holidays 0.1.0、Schedule 0.2.0、SQLite schema 9；计划见[实施计划](../plans/2026-10-20-feat-holidays-plan.md)。任务及其他来源客户端版本不变。

## 已交付范围

`window.reiPanel.holidays` 提供仅日期查询、按年手动刷新和缓存失效订阅。Today 固定带当天节假日信息；Calendar 默认带完整日期范围的节假日元数据，可用 `types` 中的 `holiday` 开关隐藏。节假日不属于项目，不因项目筛选或归档消失，也不混入原有三类来源的 `entries`。

明确放假／补班优先于星期规则，同一日期优先采用较新年度公告文件。普通日期必须具备完整年度覆盖才能判断，缺失时返回 `unknown` 和 `isWorkday: null`。12 月检查本年及次年，避免遗漏元旦前的跨年调休；9999 年不请求契约外的 10000 年。明确日期记录可独立确认。

查询只读本地缓存。启动完成通知不等待网络；启动时检查当前年和相邻年，每个年度按上次检查时间节流 24 小时。手动刷新可以重新检查同年，完整校验后原子替换该年度，能够移除旧版本中的日期。网络、404、无效数据均保留有效缓存；相同内容仅更新检查元数据。多年度刷新逐年返回结果，同年并发合并。

正式 UI、仅工作日重复引擎、地区／企业假期、RSS 与自动调整用户安排仍未交付。本阶段提供其需要的日期判断接口，不修改任务、日程或重复规则。

## 来源与可核实边界

依据国务院办公厅年度公告，通过 [NateScarlet/holiday-cn](https://github.com/NateScarlet/holiday-cn) 的固定年度 JSON 地址获取。初始内置的 2025／2026 文件已逐日核对公告中的全部放假范围和补班日期，分别为 33／39 条。来源地址、核对时间、公告及官方转载见[快照来源清单](../../src/core/holiday-seeds/README.md)，内容摘要见[结构化证据](evidence/holidays-2026-10-20.json)。

2025 年依据[国办发明电〔2024〕12号](https://www.gov.cn/zhengce/zhengceku/202411/content_6986383.htm)；2026 年依据[国办发明电〔2025〕7号](https://www.gov.cn/zhengce/zhengceku/202511/content_7047091.htm)。第三方 JSON 是获取渠道，原公告是事实依据。后续自动更新只做结构、日期范围和来源链接校验，不宣称已重新人工核对公告。

响应总期限 5 秒、正文最多 1 MiB、禁止重定向；UI 不能传任意 URL。缓存保存规范化 JSON 的 SHA-256、公告链接、内容更新时间与检查结果，不保存未校验响应。内置数据只填补缺失内容，不覆盖远端修订。上游 MIT 许可随源码保留，并复制到安装包 `dist/third-party/holiday-cn-LICENSE`，已从 ASAR 提取核对 1068 字节完全一致。

## 实现与验证

| 单元 | 已实现 | 证据 |
| --- | --- | --- |
| U1 契约和日期投影 | 严格查询／刷新／快照／事件，来源规范化，内置数据和版本 | 缺少模块的失败后实现；补班、放假、普通星期、未知、12 月和较新公告覆盖的独立期望值测试通过 |
| U2 SQLite 与刷新 | schema 9、年度原子替换、检查元数据、失败保留、合并、期限和关闭 | 迁移保留用户行和旧校验和；替换移除旧日期；404、无效正文、超时、回滚及部分未知结果通过 |
| U3 客户端与 Mock | 输入／回复校验、深克隆、可控来源、延迟／失败恢复、示例 | 浏览器打包通过，订阅清理与结果匹配测试通过；共享 Mock 恢复开关修复后通过 |
| U4 聚合和桌面 | 固定 IPC、真实 Worker、启动后台刷新、同事务查询、跨窗口通知 | 共享聚合最初 4 项失败及 Worker schema 8≠9 后接通；真实写入、重启、超时后查回已提交检查通过 |
| U5 交付 | 完整 F-H01 和受影响的三份聚合对接、来源、架构和存储说明 | 类型、核心、契约、开发和打包桌面验证见下方；正式 UI 未验收 |

验证结果：

- `npm run typecheck` 通过；仓库未配置 lint 命令。
- `npm run test:contracts` 84 项通过，包含公共契约、Mock 和示例的浏览器打包检查。
- `npm run test:core` 228 项通过；`npm run test:task-schema` 7 组通过。
- `npm run example:holidays`、`npm run build`、`npm run package` 通过。
- 文档中的 7 段 TypeScript 示例通过类型检查；两段查询片段按文档声明调用方提供的 ScheduleClient。
- `npm run test:smoke` 和 `npm run test:packaged` 的原存储诊断也通过，分别两次启动、每次 8 项。
- `npm run test:desktop` 和 `npm run test:desktop:packaged` 都通过两个真实窗口、两次完整进程启动。

两种桌面运行的检查数相同：首次 driver 67／observer 46，重启后 driver 61／observer 49。其中节假日检查分别为 7／7、8／8，覆盖离线种子、补班和放假、Today／Calendar 一致性、筛选开关、未知年度、逐年刷新结果、两种跨窗口失效及重启后的检查元数据。桌面测试中的 2024 年手动刷新使用真实固定来源；缓存中的实际结果保存在结构化证据，不以 Mock 成功替代网络证据。

测试环境：macOS arm64，Electron 44.9.0、内置 Node 24.22.0、SQLite 3.53.4；CLI Node 22.20.0。隔离数据目录为 `.cache/desktop-tests/development-lE3LFf` 与 `.cache/desktop-tests/packaged-8mKF0Y`。不向正常应用库写测试数据。本轮未重新进行 Finder 手动观察、其他架构或签名分发验证。

## 实际发现和修复

真实外网刷新后，HTTP 活动句柄可能使 Worker 在文件和数据库操作结束后仍滞留。最初桌面功能断言已经通过，但退出失败；直接使用生产 Worker 的真实网络探针也得到 `close() === false`。现在退出先中止并等待刷新、排空附件队列、关闭 SQLite 和端口，再结束当前 Worker。真实探针得到 `close() === true`，开发和打包版均能完成两次进程启动。另有本地真实 HTTP／keep-alive 测试覆盖传输与关闭；该本地测试不是最初失败的复现器。

一次完整核心测试与 GUI 验证并行时，原日程故障测试使用的 30ms 即时恢复读取超时，结果为 227／228；独立完整重跑 228／228 通过，没有放宽断言或超时。首次普通桌面启动受工具沙箱限制中止，随后使用原生桌面权限运行；没有关闭 Electron renderer sandbox。

## 审查

简化与 `ce-code-review` 正式审查已完成，回执 `20261020-014253-5017f440` 为 `status: complete`，见[原始结论与修复记录](evidence/holidays-code-review-2026-10-20.json)。正确性、测试、可维护性、安全、接口、迁移、可靠性及对抗性八个审查视角未确认生产缺陷。跨模型通道在初始化阶段失败，未向外部服务发送代码；按流程完成当前环境内的对抗性审查，不声称完成了跨模型审查。

唯一有效问题 #1 是日期关联测试未能单独覆盖聚合范围校验，已在 `2ce62b0` 修复：先验证另一天的节假日快照本身合法，再证明 Calendar 和 Today 都拒绝日期不匹配的内容。分别在内存中移除任一日期校验时，新测试均失败（每种变体 4 项通过、1 项预期失败）；正常实现的全部 84 项契约测试和类型检查通过。没有遗留有效审查问题，审查后的修改仅涉及测试和文档，生产代码未变。

审查保留一项验证边界：尚未直接测试“附件发布与节假日 HTTP 响应体同时未结束时关闭生产 Worker”的组合场景。当前实现等待附件队列和刷新中止两者完成后才关闭 SQLite 并退出，未发现该路径缺陷；已有刷新、文件、真实 HTTP 和桌面退出证据不代表对该组合场景的直接验证。

## UI 接入与兼容变化

从 [F-H01 节假日对接](features/holidays.md)开始，包含完整字段、默认值、输入限制、状态、错误、事件、Mock 场景与示例。相关 [F-C03 日历](features/calendar-query.md)、[F-D01 今日](features/today-query.md)和[来源直接编辑](features/today-actions.md)已同步。

Schedule 从 0.1.0 升到 0.2.0：`CalendarSnapshot` 新增 `holidays: HolidaySnapshot | null`，`TodaySnapshot` 新增必填 `holidays`，默认类型增加 `holiday`，事件联合增加不含 revision 的 `holidays.changed`。UI 应先订阅再查询，失效时重新读取，以请求代次丢弃迟到结果；不能把 unknown 当作普通工作日，也不能假设每个事件都有 revision。`npm run example:holidays` 可独立运行，真实桌面与共享 Mock 使用相同公开客户端。
