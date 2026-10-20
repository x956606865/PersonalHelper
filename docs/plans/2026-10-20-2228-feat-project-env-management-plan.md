---
title: Project Env Management - Plan
type: feat
date: 2026-10-20
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-plan-bootstrap
execution: code
---

# Project Env Management - Plan

## Goal Capsule

- **Objective:** 用户能在一个项目中管理多个本机 env 目标，编辑和组合配置、应用到目标、导入外部修改，并恢复首次接管的原始内容。
- **Means:** 在现有 Electron 核心中加入独立 env 领域，通过版本化契约交付 Mock、SQLite／文件协调器、真实 IPC 和前端示例（KTD1）。
- **Authority:** 用户明确指令优先；产品范围以 [env 需求](../modules/env.md) ENV-R1—R19 为准。本计划 R-ID 细化行为，KTD 决定实现，U-ID 负责执行，后两者不得改写前者。
- **Execution profile:** 本计划交付 F-E01—F-E05 的核心与前端对接能力。正式产品 UI 延续独立实施方式；验证只使用临时测试目录和合成 env 数据。
- **Stop conditions:** 如无法保护首次备份、无法区分发布前后失败，或需要改变明确产品约束，停止相应实现并说明证据。普通命名、文件拆分和可验证技术修正由实施者处理。
- **Completion owner:** 实施者完成 U1—U7、验证及功能交接；不得把仅有 Mock、仅有文档或测试外的推测标成真实核心已交付。

---

## Product Contract

### Summary

交付项目 env 的完整核心流程：登记本机目标、保留首次原文、维护多套配置、按选择与顺序应用、导入外部修改及恢复原始文件。提供原始文本与表格共用的编辑模型，并把文件当前状态和写入结果传给前端。交付内容覆盖五份功能对接文档，正式页面由后续 UI 工作消费。

### Problem Frame

项目目前没有 env 契约、配置存储或文件观察能力。已有附件管理复制文件到内部目录，其清理规则不能承担项目文件替换或永久原始备份。

### Key Decisions

- **本机多目标、明文保存、完整替换、首次原始备份不轮换。** 沿用 ENV-R3、R12—R14、R18—R19。Governs R1、R2、R6、R8。
- **独立配置可组合，顺序与全局后者覆盖偏好决定冲突处理。** 沿用 ENV-R4—R11。Governs R3、R5。
- **外部修改由用户决定是否导入，导入新建配置。** 沿用 ENV-R16—R17。Governs R7。

### Requirements

**Targets and originals**

- R1. 一个项目可登记多个显式选择的本机目标，同一实际目标在同一工作台只能登记一次；重复选择返回已有归属。（ENV-R1、R13、R14；F-E01）
- R2. 首次接管已有文件时保存不可变原始字节并以其内容建立初始配置，备份完成前不可应用；初始化状态独立于当前配置数量。（ENV-R2、R3、R19；F-E01）
- R3. 配置属于一个目标，可新建、重命名、编辑和删除；删除最后一套配置不重新初始化、不重拍原始备份。（ENV-R4；F-E02）

**Editing and application**

- R4. 原始文本与表格编辑同一份配置，切换视图不改变文本；不能理解的语法保留原文并显示定位诊断，不静默丢弃。（ENV-R15、R19；F-E02）
- R5. 应用接收同一目标内一套或多套配置及其明确顺序，跨配置同名变量默认逐项选择来源；全局后者覆盖偏好可开启和关闭，开启时采用靠后配置的贡献，不保存命名组合。（ENV-R5—R11；F-E03）
- R6. 应用完整替换目标，只包含此次选择生成的内容；预览、取消及编辑配置本身都不修改目标。（ENV-R5、R6、R12；F-E03）

**Observation and restoration**

- R7. 检测文件被外部修改、删除或变得不可读；导入只把用户确认的那次文件快照保存为新配置，保留已有配置与原始备份。（ENV-R16、R17；F-E04）
- R8. 有有效原始备份的目标可恢复到首次接管的原始字节，恢复不覆盖备份、不改配置内容。（ENV-R3、R18、R19；F-E05）

**Consistency and handoff**

- R9. 过期配置、偏好、合并选择或目标快照不得静默用于写入；不确定写入结果可查询，不能把超时当作未写入并自动重放。（F-E01—F-E05 的失败与冲突边界）
- R10. Mock、真实核心和公开客户端保持行为一致，提供可执行示例、跨窗口／重启验证及五项完整功能交接。（既有 [核心／UI 契约](../engineering/core-ui-contract.md)）
- R11. 项目归档保留 env 目标、配置与备份，仍允许显式读取和操作；不自动应用、恢复或启动服务。（既有项目资源归档语义）

### Assumptions

以下是对原需求待细化项的推荐默认值，不表示用户此前逐项确认；开始实施本计划即采用这些边界。

- A1. 目标不存在但父目录存在时，建立空配置和永久的 `absent-at-registration` 原始状态；登记不创建外部文件，该目标没有“恢复原始”动作。后续出现文件也不补拍首次备份。零配置时应用不可用。
- A2. 配置名称去除两端空白后非空，同一目标内区分大小写且名称唯一；初始名为“初始配置”，导入名用时间及数字后缀避免冲突。暂不提供跨目标共享、复制入口或目标解绑／改路径；用户可通过原文编辑复用内容。
- A3. 配置文本接受严格 UTF-8，可有 BOM，不接受 NUL。非法编码的已有文件不完成接管，保留外部文件原样并返回明确错误。合法 UTF-8 中不受支持的语法可保存并单独原文应用，表格修改与多配置合并需要通过 KTD3 的语法检查。
- A4. 单套应用保留该配置原文；多套生成采用 KTD4 的确定性规则。表格值单元格显示和编辑 dotenv 值的原始写法，保留引号和字面转义，帮助文案明确其含义。
- A5. “暂不导入”只记住已看过的那次外部状态，不授权覆盖。应用／恢复前若发现外部差异，要求用户针对最新快照选择导入、明确覆盖或取消；正常无冲突流程保留一次应用动作。
- A6. V1 支持普通本机文件和已有父目录，不接管最终路径为符号链接、多个硬链接或工作台内部数据文件的目标。新文件模式为 0600；已有文件保留普通 rwx 权限位，只支持当前用户拥有的目标。替换会更换 inode，不承诺保留 ACL、扩展属性或其他元数据，准备结果及交接文档须说明此边界。

### Acceptance Examples

| ID | Covers | 场景与结果 |
| --- | --- | --- |
| AE1 | R1、R2 | 首次接管 CRLF、BOM 和注释俱全的文件，备份逐字节相同；另一项目选择相同实际目标，返回已有归属而不重复备份。 |
| AE2 | R2、R3 | 应用配置后删除全部配置，再进入目标或重新选择路径，首次备份保持不变；不存在时登记的目标仍没有原始备份。 |
| AE3 | R4 | 原文→表格→原文没有编辑时完全相同；修改一个值只改变对应语法片段，邻接注释与空行保持。 |
| AE4 | R4—R6 | 不支持的 shell 风格行可保存并单套按原文应用，但多选合并返回诊断，不静默漏掉该行。 |
| AE5 | R5、R6 | A 为 `X=1`、B 为 `X=2`，按 A、B 选择时默认要求选来源；启用全局后者覆盖得到 `X=2`，反序得到 `X=1`；旧目标独有的 `Y` 消失。 |
| AE6 | R5、R9 | 预览后另一窗口编辑配置、调整全局偏好或当前窗口重新排序，旧准备结果失效，旧冲突选择不能提交。 |
| AE7 | R7、R9 | 外部先写入 v2，预览导入后又写 v3，提交导入返回快照过期；选择 v3 导入后新建配置，原配置与首次备份不变。 |
| AE8 | R8 | 反复应用及导入后恢复原始，目标字节等于首次备份；备份缺失或哈希不符则拒绝恢复，不重新捕获当前目标。 |
| AE9 | R9 | rename 后数据库更新失败或 IPC 回包丢失，客户端保留 operationId 并查询；重启只核对文件与记录，不重新覆盖目标。 |
| AE10 | R7、R9 | 文件被删与权限拒绝呈不同状态；不能把不可读当空文件，不能把删除导入成空配置。 |
| AE11 | R10、R11 | 两窗口共享配置／偏好失效事件，归档不清理 env；重启后配置、备份和操作查询仍可用。 |

### Scope Boundaries

范围是 F-E01—F-E05 的核心、契约、Mock 和交接；正式编辑器、排序控件与视觉样式归后续 UI。当前工作不加入远端 env、密钥链／加密、命名组合、配置版本历史、服务自动重启或进程环境注入。

**Considered and not built:** 不实现通用持久任务框架、跨进程分布式锁或严格文件 CAS；现有平台并无相应保证，KTD6 的核对和明确残余竞态足以表达本次可承诺范围。也不提供后台自动覆盖、自动恢复项目文件、备份轮换或每次写前新建历史备份。若以后需要跨应用协作写入或版本历史，应作为独立需求设计。

### Deferred to Follow-Up Work

- 正式项目 env UI 消费本次接口，包含键盘操作、原文编辑器、表格及合并顺序控件。
- 本地服务和 RSS 继续按各自模块推进，不成为 env 的运行依赖。
- 目标解绑／路径迁移和跨目标配置复用尚无确认的生命周期要求，不在本次交付中制造临时接口。

---

## Planning Contract

### Key Technical Decisions

- KTD1. **独立 env 协调器接入现有 Worker。** `TaskStore` 继续拥有唯一 SQLite 连接；`EnvStore` 只做短同步事务，`EnvCoordinator` 管理所有 env 读写、配置修改、偏好修改与观察的串行顺序，文件 I/O 在事务外。Main 仅负责原生选择和窗口权限，纯文本／合并函数供 Mock 共用。满足 R1—R11；不复用附件生命周期，因为其启动清理只识别四种附件所有者。
- KTD2. **schema 12 持久化目标、配置、原始记录和操作收据。** 追加 `0012-environments.sql`，保持 0001—0011 原文与摘要不变。目标保存 project FK、稳定 UUID、规范位置、初始化状态、独立 revision、已接受及当前观察状态；配置保存名称、唯一源文本和独立 revision。原始记录使用 `present`／`absent-at-registration`，present 指向数据根下 `env-originals/<targetId>/original` 及字节数、SHA-256。配置删除、归档及普通启动不清除原始记录。全局偏好使用单独命名的布尔值与 revision，不是任意 JSON 设置库。R2、R3、R5、R8、R9 需要这些状态跨重启存在。
- KTD3. **无求值的、有序 source-span 文档模型。** 支持 `[A-Za-z_][A-Za-z0-9_]*` 键、`=`、可选 `export`、空值、未引用单行值、单／双引号多行值，以及引号外 `#` 注释。保留每条赋值的 occurrence ID、范围、原值写法、注释、BOM、换行及末尾换行；未编辑片段不重新序列化。反引号、冒号赋值、引号内转义引号和其他超出此 profile 的行返回诊断，允许 A3 的原文路径。`$VAR`、`${VAR}`、`$()` 和 `\n` 都是字面文本；绝不调用 shell、加载进 process.env 或展开变量。表格用当前文档版本内的 occurrence ID 编辑，新增行用该文档首个换行风格，删除赋值及其行内注释但保留独立注释。一个配置内重复键保留全部行并提示，合并贡献取最后一次。依据 [Node dotenv 说明](https://nodejs.org/api/environment_variables.html) 与 [dotenv 对象解析器源码](https://github.com/motdotla/dotenv/blob/master/lib/main.js)：后者会损失格式，不能成为 R4 的权威模型；这里定义的是 reiPanel profile，不宣称兼容所有消费者。
- KTD4. **合并选择绑定来源，不只绑定值。** prepare 接收唯一配置 ID 列表、顺序及各自 revision。同一 key 来自两个以上所选配置即构成冲突，即使文本值相同，也按 R5 处理；选择绑定 configId、revision 与有效 occurrence。手动模式必须覆盖全部冲突且不得带多余选择。多套结果按所选文档顺序拼接，删除所有未胜出的赋值片段，保留独立注释／空行及胜出赋值原写法，保证只剩一个有效赋值／key。只保留首个文档的 BOM，文档边界必要时补首个文档的换行风格，文档内部换行不改写。不声称能判断注释属于哪个变量。单套按 R6 与 A4 写原文，不进入这套删行规则。
- KTD5. **显式登记位置，路径不由 renderer 任意传入写操作。** Main 用窗口绑定、一次使用的选择令牌返回展示信息；已有文件用 open dialog，缺文件目标用 save dialog 选择位置，但对话框本身不写文件。核心重新检查合法绝对路径、规范父目录及文件身份，拒绝应用数据根内路径及 A6 的不支持类型。稳定目标身份是规范父目录身份加 basename，当前文件 dev/ino 用来识别别名而不是永久主键；兼容大小写不敏感文件系统，缺文件位置也要做卷相应的去重。后续命令只收 targetId。父目录换身份、变链接或不可达时返回路径变化，不跟随它写入新目录；不会自动创建父目录。来源选择、路径确认是能力授予，配置内容不能改变目标。
- KTD6. **准备与发布分开，文件替换使用领域内持久意图记录。** prepare 不写目标，返回精确结果、诊断、冲突、目标快照和仅本次会话有效的 preparationId；选择／顺序／revision／全局偏好或目标观察改变后失效。commit 带提交前生成的 operationId，只能提交完整且有效的准备。先持久化意图，再同目录独占创建随机临时文件、完整写入、设置 A6 权限、sync 并记录临时文件身份；最后重查目标和父目录后 rename，sync 目录、重新读取目标并完成收据。已确认发布前失败时清理本次临时文件；启动只清理日志记录且父目录、名称、文件身份均匹配的自有临时文件，身份不符则保留并报告，不扫描删除其他文件。所有影响准备的 env 修改由 KTD1 同一队列排序，排队后的 commit 也重新检查，准备时不长时间锁住 UI。所需能力来自 [Node fs](https://nodejs.org/docs/latest-v22.x/api/fs.html) 和 [POSIX rename](https://pubs.opengroup.org/onlinepubs/9799919799/functions/rename.html)。检查后再 rename 并不是原子 CAS，写后相同也发现不了刚被覆盖的中间外部写入；这项残余竞态写入交接说明，不伪造无损并发保证。
- KTD7. **操作历史结果与当前文件状态分开表达。** 每个 operationId 绑定请求摘要，重复 ID 查询既有收据，载荷不符拒绝，不再次发布。收据持久保存阶段、目标 ID、前后摘要、临时文件身份和已知结果，不保存新的历史配置副本。发布前可确定失败返回 `not_committed`；rename 已开始但不能确认结果、发布后 sync／DB 失败、丢包和超时返回 `OUTCOME_UNKNOWN`，附可查询的 operationId。查询分别返回已确认结果与当前 `matchesIntended`／`matchesBefore`／`different`／`missing`／`unavailable`；仅哈希相同不能证明谁写入过。重启对 pending 记录只观察和整理元数据，能证明发布时才确认，否则保留历史未知。未知不阻止用户在重新读取并明确确认后发起新的 operationId，但旧记录不得被自动重放或清除。字节已等于输出时执行经 recheck 的 no-op，不 rename，也不篡改首次备份；明确返回 `changed:false`。
- KTD8. **首次备份有自己的恢复流程。** 先持久化目标初始化预约，稳定读取原始字节并登记此次快照摘要，再独占写内部临时文件并 sync，发布到不可覆盖的 original 位置，再事务登记初始配置与 ready 状态。最终 original 一旦发布就不得重新捕获，登记失败后按已记录摘要继续核对；若目标已变化，初始配置仍取这份首次备份，当前目标显示外部变化。未发布前失败可重新开始稳定读取。原始缺失／损坏是可见故障，不拿目标现值补齐；恢复前重新验证全量摘要。备份目录 0700，文件 0600，内部路径只由 ID 构造，永不交给附件垃圾回收。R2、R8 需要它，单次 SQL 回滚不能回滚文件系统（[SQLite 提交范围](https://www.sqlite.org/atomiccommit.html)）。
- KTD9. **观察快照驱动导入，不把 watcher 当事实。** 启动、项目 env 入口／窗口重新聚焦、手动刷新以及每次准备／提交时重新检查。核心按规范父目录身份共享观察器，以变更提示触发合并后的读取；缺文件或 rename 后仍持续观察。macOS 使用每秒一次的合并读取并暴露 `observationDegraded:true`，其他平台可使用目录 watcher；原生 watcher 失败仍保留刷新路径且暴露降级。定时提示在已有读取未结束时合并，不能堆积读取队列。状态区分 present、missing、unavailable，并有 observation revision。导入／忽略都携带观察版本，导入前重查，不符就返回过期。自己的写入根据已验证结果指纹识别，不用时间窗口吞掉所有通知。全局偏好和每个目标／配置发布仅含 ID、revision、reason 的失效事件，正文只能通过明确读取获得。依据 [Node watch 限制](https://nodejs.org/docs/latest-v22.x/api/fs.html#caveats)。
- KTD10. **沿用严格桥接及未知结果语义。** 公开 `EnvClient` 0.1.0 提供目标登记／列取、配置 CRUD、偏好读写、prepareApply／prepareRestore、commit、observe、importObserved、ignoreObserved 和 getOperation，具体签名由 U1 冻结。Node 文件路径／Buffer 不进入浏览器契约；内部选择完成后才转换成 Worker 命令。扩充 wire 严格输入、回复关联、错误联合和独立事件路由，不能让 env 事件落入 app.ts 的 projectContent 默认分支。配置／偏好编辑同样使用 expectedRevision，导入和初始化用调用者生成的稳定 ID 识别丢包后的结果。结果未知只读恢复，示例不得自动重发。此表面足以支持 UI 与未来自动化使用，不另建 MCP 服务。

- KTD11. **写入 env 前保护数据库文件权限。** 在数据库初始化边界确认配置的数据目录归当前用户所有且不是符号链接，将该目录收紧至 0700，并将数据库、已存在及随后创建的 WAL／SHM 收紧至 0600；已有安装也执行。只处理工作台拥有的具体目录和 SQLite 文件，不递归修改项目目录。无法建立这些权限时返回可见的存储不可用结果，不能继续持久化 env 明文。此措施补齐现有 `TaskStore` 默认 mkdir／SQLite 打开方式的权限缺口，保持 R2、R4 的明文方案。

### High-Level Technical Design

组件关系：KTD1、KTD5、KTD10。

```mermaid
flowchart TB
  UI[UI 或示例客户端] --> Client[EnvClient 与严格契约]
  Client --> Host[Main 选择能力与 IPC]
  Host --> Queue[Worker EnvCoordinator]
  Queue --> Store[EnvStore 短事务]
  Queue --> Files[EnvFiles]
  Store --> DB[(SQLite)]
  Files --> Original[内部不可变原始备份]
  Files --> Target[已登记外部目标]
  Pure[纯文档与合并函数] --> Queue
  Pure --> Mock[浏览器共享 Mock]
  Watch[父目录观察提示] --> Queue
```

发布协议与数据流：KTD6—KTD8。

```mermaid
sequenceDiagram
  participant C as Client
  participant E as EnvCoordinator
  participant D as SQLite
  participant F as Filesystem
  C->>E: prepare 选择及版本
  E->>F: 读取目标快照
  E-->>C: 精确结果与 preparationId
  C->>E: commit preparationId 与 operationId
  E->>D: 写入意图
  E->>F: 独占临时文件、完整写入、sync
  E->>D: 记录临时文件身份
  E->>F: 重查后 rename、sync、读取核对
  E->>D: 完成收据与观察状态
  E-->>C: 已验证结果
  Note over C,F: 中断时以 operationId 查询，恢复不重放目标写入
```

操作生命周期与恢复分支：KTD7。

```mermaid
stateDiagram-v2
  [*] --> Prepared
  Prepared --> IntentRecorded: commit
  IntentRecorded --> Staged: 临时文件完成
  Staged --> Published: rename 成功
  Published --> Verified: 读回和记录成功
  IntentRecorded --> NotCommitted: 可证明发布前失败
  Staged --> NotCommitted: 可证明发布前失败
  Staged --> Unknown: 中断或 rename 结果不明
  Published --> Unknown: sync 或记录失败
  Unknown --> Reconciled: 查询或启动核对
  Reconciled --> Verified: 持久证据确认结果
  Reconciled --> Unknown: 只能知道当前内容
```

文本能力判定：KTD3、KTD4。

```mermaid
flowchart TB
  Text[严格 UTF-8 原文] --> Parse{支持的语法完整解析?}
  Parse -->|否| Raw[保存原文、诊断、单套应用]
  Parse -->|是| Table[表格按 occurrence 编辑]
  Table --> Selected{选择套数}
  Selected -->|一套| Exact[输出原文]
  Selected -->|多套| Conflicts{跨配置同名键?}
  Conflicts -->|无| Merge[生成确定结果]
  Conflicts -->|有| Policy{全局后者覆盖?}
  Policy -->|是| Merge
  Policy -->|否| Choices[逐键选择来源]
  Choices --> Merge
```

### System-Wide Impact

- 核心文件异步队列不能放进 SQLite transaction callback。现有 `tasks-worker.ts` 的普通 DB 操作不经过附件队列，env 必须明确拥有自己的所有变更入口；项目归档不影响 R11 行为。
- 现有 `TaskCore` 默认 10 秒请求超时不会取消写入，close 等待 4 秒后可能强制终止。Worker ready 前初始化 env 原始备份恢复和 pending 核对；退出先停观察源与新请求，再 drain env 队列，强制终止由 KTD7 接住，不靠放大超时伪造安全。
- 本次新增 Env 0.1.0，目标应用版本 0.0.14／schema 12；最终以落地时包版本与迁移序列为准。仅追加 env 数据，不改变任务、日程及今日排序契约语义。
- Main 可信窗口／参数数量检查、preload 白名单、Worker 固定分发与事件路由均需更新。错误、日志、遥测、测试证据不得包含真实 env 正文、变量值或原始备份内容；仅测试生成的示例值可进入夹具。

### Risks and Alternatives

使用独立原始备份文件沿用 [数据存储草案](../engineering/data-storage.md#7-env-原始备份配置与目标文件)。把备份塞进附件库会被已有引用清理规则误删；把全部 I/O 放 Main 会分裂数据库所有权。这两条替代均与现有边界不符，不需要另做原型才能裁决。

同目录 rename 保证可见性层面的完整替换，不等于抵御任何断电或其他应用竞态。[Apple fsync 文档](https://developer.apple.com/library/archive/documentation/System/Conceptual/ManPages_iPhoneOS/man2/fsync.2.html)说明缓存限制；本次承诺和验收聚焦进程中断与已观察到的冲突。无法支持的路径类型按 A6 返回可操作错误。元数据与非协作并发限制须在前端交接中出现，不隐藏在日志里。

### Implementation Details Left to Execution

最终函数名、SQL 索引细节、watcher 合并调度间隔和测试注入点可在实现中确定。语法 profile、原始备份生命周期、错误结果分类与路径权限边界已由相应 KTD 决定，不作为实施时任意选择。未要求依赖升级，不引入 dotenv 加载器。

---

## Implementation Units

### U1. Define env contracts and document transforms

**Goal:** 冻结可供 UI 使用的类型与无 I/O 文档／合并行为。

**Requirements:** R3—R6、R9、R10；AE3—AE6。**Dependencies:** 无。

**Files:** 新建 `src/contracts/env.ts`、`src/contracts/env-wire.ts`、`src/core/env-text.ts`、`src/core/env-merge.ts`、`tests/env-contracts.test.ts`、`tests/env-text.test.ts`、`tests/env-merge.test.ts`；更新 `src/contracts/result.ts`、`scripts/test-contracts.mjs`。

**Approach:** 按 KTD3、KTD4、KTD10 建立源片段模型、冲突 provenance、准备／操作结果联合和版本约束。浏览器可加载的契约和纯函数不导入 Node；明确普通错误与未知结果的区别。

**Patterns to follow:** `src/contracts/project-content.ts`、`src/contracts/task-wire.ts` 中的严格 zod 对象与 request/reply 关联；已有纯核心 helper 的浏览器测试打包方式。

**Test scenarios:**

- Covers AE3：BOM／CRLF／无末尾换行的原文切换不变，单行修改不碰邻行，重复 key 仅改所选 occurrence。
- Covers AE4：引号外注释、引号内 `#`、真实多行、字面 `\n`／`${VAR}`、空值与超出 profile 的行产生正确模型和诊断。
- Covers AE5：相同 key 相同值仍显示跨配置冲突，来源选择不受相同字符串混淆；多文档边界不会拼成一行或留下中间 BOM。
- Covers AE6：重复选中 ID、缺少／多余冲突选择、非法 key、stale occurrence 及跨目标配置被拒绝。

**Verification:** 纯模型和公开 schema 可被浏览器 bundle 使用，所有示例结果由契约校验，测试覆盖 R4 的无修改往返。

### U2. Persist targets, configs and operation records

**Goal:** env 元数据与不可变原始身份能跨重启存在。

**Requirements:** R1—R3、R5、R8、R9、R11；AE2、AE6、AE11。**Dependencies:** U1。

**Files:** 新建 `src/core/schema/0012-environments.sql`、`src/core/env-store.ts`、`tests/env-schema.test.ts`、`tests/env-store.test.ts`、`tests/env-permissions.test.ts`；更新 `src/core/task-migrations.ts`、`src/core/task-store.ts`、`src/core/project-resource-ports.ts`、`scripts/test-core.mjs`、`scripts/test-task-schema.mjs`。

**Approach:** 先按 KTD11 完成新建及已有库的权限检查，再按 KTD2 建立 STRICT 表、project FK、目标位置／配置名唯一约束、独立修订和 typed preference。按 KTD7、KTD8 保存初始化与操作阶段，给协调器提供短事务方法；事件只在成功提交后发出。

**Patterns to follow:** `src/core/task-store.ts` 的 read／transaction 和 `tests/project-resource-schema.test.ts` 的旧库升级与回滚验证。

**Test scenarios:**

- Covers AE2：删最后配置、归档、关闭重开均不改变原始状态；首次 absent 状态不能变 present。
- Covers AE6：两个客户端分别基于相同 revision 保存，只有一次成功；跨项目共享的全局偏好有同一版本。
- 重复 operationId 同摘要读已有收据，不同摘要拒绝；pending 不因新操作或重启丢失。
- 从带任务、日程和 schema 11 排序的数据库升级，旧行与迁移摘要不变；迁移中途失败整体回滚。
- 对已有 0755 数据目录与 0644 数据库启动 env，目录／DB／WAL／SHM 权限被收紧；权限调整失败时不保存任何 env 正文。

**Verification:** SQLite 行为满足契约且没有运行期文件操作混入 schema migration。

### U3. Register native targets and preserve first originals

**Goal:** 用户能安全登记已有或尚未创建的目标并维护配置，首次备份可核验。

**Requirements:** R1—R4、R9—R11；AE1—AE4。**Dependencies:** U1、U2。

**Files:** 新建 `src/core/env-files.ts`、`src/core/env-coordinator.ts`、`src/main/env-host.ts`、`src/client/env-client.ts`、`src/mocks/env.ts`、`src/mocks/env-fixtures.ts`、`tests/env-files.test.ts`、`tests/env-initialization.test.ts`、`tests/env-host.test.ts`、`tests/env-client.test.ts`；更新 `src/core/tasks-worker.ts`、`src/main/task-core.ts`、`src/main/app.ts`、`src/contracts/task-wire.ts`、`src/contracts/desktop.ts`、`src/preload/index.ts`、`src/mocks/workspace.ts` 及测试 runner。

**Approach:**

1. 按 KTD5 完成选择能力与路径复核，用 KTD8 的内部原始目录建立初始化恢复。
2. 按 KTD1 接入队列与生命周期，先贯通目标／配置／偏好读写的 Mock、IPC 与事件；后续单元在同一接口扩展。
3. 初始化重试只恢复已有状态，绝不根据配置数量判断是否应重新拍备份。

**Patterns to follow:** `TaskNotesHost` 的窗口能力校验；`attachment-files.ts` 的独占文件创建、句柄读取与 sync；不复用 AttachmentCoordinator 的删除逻辑。

**Execution note:** 先用临时目录中的中断与并发初始化测试定义不可变备份证据，再实现发布阶段。

**Test scenarios:**

- Covers AE1、AE2：同一路径、大小写别名、多个项目及两窗口同时登记只产生一个首次快照；缺文件登记不创建目标。
- 初始读取期间文件被改、备份写到一半、原始文件发布后 DB 登记失败，重启均不把生成文件替换成“首次原始”。
- 取消选择、跨窗口令牌、复用令牌、非法编码、NUL、目录、链接、硬链接、内部数据路径返回合适错误；保留用户源文件。
- 原始目录／文件权限、哈希及读回字节符合 KTD8，附件启动清理不触碰它。

**Verification:** Mock 和真实 IPC 均可登记、创建／编辑／删除配置；在开发临时目录中关闭重开后原始状态可读且不变。

### U4. Apply and restore through one recoverable writer

**Goal:** 一次选择生成的结果或首次备份可以写到正确目标，失败后能知道实际状态。

**Requirements:** R5、R6、R8—R10；AE5、AE6、AE8、AE9。**Dependencies:** U3。

**Files:** 扩展 `src/core/env-coordinator.ts`、`src/core/env-files.ts`、`src/core/env-store.ts`、`src/mocks/env.ts`、`src/client/env-client.ts`、`src/contracts/env-wire.ts`、`src/contracts/task-wire.ts`、`src/core/tasks-worker.ts`；新建 `tests/env-apply.test.ts`、`tests/env-recovery.test.ts`、`tests/env-parity.test.ts`；更新测试 runner。

**Approach:** 按 KTD6、KTD7 贯通 prepare、commit 与 operation query，并让恢复原始复用相同写入协议；原始读取额外遵守 KTD8。设置变更与配置 CRUD 必须经过同一 env 协调器，失效准备结果。异常按实际阶段分类，不能由通用 catch 统一返回未提交。

**Patterns to follow:** `src/main/task-notes-host.ts` 的外部导出 publication 标记；`src/main/task-core.ts` 不重放超时写的规则。新增持久收据补齐导出流程没有的恢复能力。

**Execution note:** 先证明 rename 前后故障分类与重启只读恢复，再验证正常写入。

**Test scenarios:**

- Covers AE5、AE8：单配置原文、组合冲突选择／全局后者覆盖、空配置写零字节、原始恢复均完整替换；未选变量消失，备份哈希始终相同。
- Covers AE6：配置、顺序、偏好、父目录和目标在 prepare 后变化，旧提交不发布；恢复时原始哈希损坏则拒绝。
- Covers AE9：临时创建／写入／sync／rename／目录 sync／DB finalize 各点故障，验证目标字节和结果类型；发布后故障不能宣称未写入。
- Covers AE9：丢失响应、强制终止、重启时目标等于 before／intended／第三种内容／缺失／不可读；未知历史不被相同 hash 伪装成确定历史。
- 相同 operationId 重发不重复 rename；相同字节 no-op 不更换 inode；A6 权限策略在新建及替换场景一致。
- 发布前失败与重启清理只移除身份匹配的本次临时文件；同名替换文件、目标及 original 不被误删。

**Verification:** 真实临时文件的结果与收据吻合，Mock／直接核心／Worker 的公开结果一致，恢复流程没有自动写目标分支。

### U5. Detect and import external snapshots

**Goal:** 外部保存、替换或删除能转为准确状态，确认导入只新增一套配置。

**Requirements:** R7、R9—R11；AE7、AE10、AE11。**Dependencies:** U4。

**Files:** 扩展 `src/core/env-coordinator.ts`、`src/core/env-files.ts`、`src/core/env-store.ts`、`src/mocks/env.ts`、`src/main/app.ts`、`src/main/env-host.ts`、wire 与客户端；新建 `tests/env-observation.test.ts`、`tests/env-external-import.test.ts`；更新测试 runner。

**Approach:** 按 KTD9 维护观察版本及父目录 watcher。把入口／焦点／手动刷新接入公开 observe；暂停导入和明确覆盖都绑定当时状态。import 使用稳定 configId 和最新核对，重复请求只读取既有结果，不生成多套重复配置。

**Patterns to follow:** 现有资源事件只发失效提示、客户端重读；`HolidayRefresh.close` 的关闭协调方式只作为生命周期参考。

**Test scenarios:**

- Covers AE7：v2 预览后外部写 v3，导入拒绝旧观察；正确导入新增一条且不改原始备份和任何既有配置。
- Covers AE10：删除、权限拒绝、原地写、编辑器原子替换、缺 filename 事件及 watcher 建立失败均能通过重读给出真实状态。
- 自己写后紧接外部写不能被忽略时间窗吞掉；忽略 v2 后 v3 再次提示，忽略不自动批准覆盖。
- 两窗口收到同一次目标失效并重读；归档不清理 watcher 对应状态，退出停止观察并 drain 已开始工作。

**Verification:** 即使没有可用 watcher，启动／焦点／手动／写前检查仍准确；不存在“未收到事件就是文件没变”的判断。

### U6. Prove the client workflow and desktop lifecycle

**Goal:** 前端能按公开契约完成流程并正确处理并发与未知结果。

**Requirements:** R1—R11；AE1—AE11。**Dependencies:** U5。

**Files:** 新建 `src/examples/env-client.ts`、`src/examples/env-desktop-smoke.ts`、`scripts/env-example.mjs`、`tests/env-client-flow.test.ts`；扩展 `tests/env-parity.test.ts`、`src/contracts/task-smoke.ts`、`src/renderer/index.tsx` 的测试 harness、`scripts/desktop-smoke.mjs`、`package.json` 与测试 runner。

**Approach:** 示例实现草稿、预览、取消、冲突选择、保存、过期和未知结果的可观察状态；使用 generation／请求关联避免切目标后的旧回复污染当前画面。读刷新未完成或准备已失效时不能提交；写结果不能被随后的读失败覆盖。公开原文读取是显式行为，日志／事件不携带值。测试 harness 不充当正式产品 UI。

**Patterns to follow:** `src/examples/today-ordering-client.ts` 的刷新与草稿失效修复，`tests/project-resource-parity.test.ts`、`tests/fixtures/offline-tasks-worker.ts` 的真实 Worker 复用。

**Test scenarios:**

- Covers AE6、AE9：延迟 refresh 与普通拒绝／成功同时返回，旧准备不可再次提交；unknown 后只查询 operationId，永不自动 commit。
- 切换目标、销毁示例、重复点击、漏事件后重读均不串目标；配置保存失败保留用户草稿。
- Covers AE11：开发与打包环境各自完成双窗口、两次启动，验证全局偏好、原始字节、外部导入、已知及未知收据。
- 使用真实 native dialog 的可注入测试端口验证能力边界，并记录至少一次打包桌面的选择到真实文件链路；仅使用合成 env 值。

**Verification:** 同一客户端场景在 Mock 和真实 IPC 通过，桌面证据关联实际版本且不包含敏感文本。

### U7. Deliver all five feature handoffs

**Goal:** 前端开发者无需猜测 env 行为或把计划中的接口当成已存在接口。

**Requirements:** R10，以及 F-E01—F-E05 的全部需求映射。**Dependencies:** U6。

**Files:** 新建 `docs/engineering/features/env-targets.md`、`env-editing.md`、`env-apply.md`、`env-external-changes.md`、`env-restore.md`（均位于同一 features 目录）、`docs/engineering/env-core.md`、`docs/engineering/evidence/env-2026-10-20.json`；更新 `docs/engineering/feature-index.md`、`docs/engineering/data-storage.md`、`docs/engineering/core-architecture.md`、`docs/modules/env.md`、`README.md`。

**Approach:** 按 `docs/engineering/feature-handoff-template.md` 的十二节结构逐项提供版本、调用流程、错误、Mock、事件、并发、验证与限制；原需求只补充已实施细化，不删除 ENV-R 条目。实际证据日期以执行当天为准，过期示例路径随之调整。

**Test expectation:** 无新增行为测试；核查链接、契约示例、需求映射和实际验证证据即可。

**Verification:** 五份文档均可从索引访问，明确区分已交付核心／Mock 与未实现正式 UI，命令和代码入口与仓库一致。

### Phased Delivery

第一批 U1—U3 完成目标接管与编辑基础；第二批 U4 完成应用与恢复；第三批 U5—U7 完成外部变化、完整验证和交接。阶段可用于提交边界，但整个计划的完成标准是 U1—U7，不能把第一批称为完整 env 交付。

---

## Verification Contract

规划阶段未运行程序或测试。实施验证的实际结果见[交付报告](../engineering/env-core.md)及[证据](../engineering/evidence/env-2026-10-21.json)，以下保留验收门槛。

| Gate | 命令／证据 | 完成条件 |
| --- | --- | --- |
| 类型与浏览器边界 | `npm run typecheck`、`npm run test:contracts` | 新契约／客户端／Mock／纯函数均可校验和浏览器打包，无 Node 泄漏。 |
| 持久化与文件协议 | `npm run test:task-schema`、`npm run test:core` | schema 12 升级及失败回滚、临时文件故障注入、操作恢复、三后端一致性通过。 |
| 可运行示例 | 新增 `npm run example:env` | 不依赖正式 UI，公开客户端可演示选配、冲突、观察导入及 unknown 查询。 |
| 开发桌面 | `npm run test:desktop` | 实际 Worker、preload、事件、双窗口、两次启动与临时 env 文件联通。 |
| 打包桌面 | `npm run package`、`npm run test:desktop:packaged` | 与开发相同关键链路通过，资源与迁移随包分发。 |
| 交接与回归 | 十二节功能模板及完整现有测试集 | 既有任务／项目／日程／今日排序行为不退化，F-E01—F-E05 全部可追溯。 |

新增测试必须加入显式枚举 runner，不能只写文件却未运行。文件协议采用真实临时文件与可注入故障点；watcher 时序不可靠的路径用可控提示源验证，并保留真实 macOS rename／外部保存冒烟。没有运行的场景标记未验证，不从 Mock 推导操作系统保证。

---

## Definition of Done

- R1—R11 和 AE1—AE11 都有已通过的实现或验证证据，U1—U7 的 Verification 全部满足。
- 首次原始字节永久不变，缺失／损坏可见；应用、恢复和导入不能把外部文件或旧配置静默重拍成原始。
- 每个已开始的外部写操作都能按 operationId 核对，发布后失败和未知结果没有自动重放入口。
- 开发／打包各完成真实双窗口与重启验证，功能交接和索引描述实际交付范围。
- 完成适用代码审查并处理阻断问题，移除实验／废弃实现与临时测试数据；不遗留真实 env 值在仓库、日志或证据中。

## Implementation Decision Record

- **2026-10-21 — U5 observation source:** 实测 macOS 27／Electron 44.9.0 的原生目录监听可无错误但不发事件，退出采样定位到 `uv__fsevents_close → uv_sem_wait` 阻塞。独立 Node／Electron 合成文件探针均未在两秒内收到事件，Electron close 另耗约两秒；真实文件回归出现数秒至十余秒退出延迟。按 KTD9 的观察降级边界，macOS 改为每父目录一个一秒定时提示，经同一 env 队列合并并重新读取。原生通知不再成为 macOS 的依赖，自动检测、显式刷新、快照版本和写前核对保持；关闭只取消定时器并 drain 队列。该调整依据本机证据，不把第三方 issue 当作已确认的同一根因。参考 [Node fs.watch 的平台限制](https://nodejs.org/docs/latest-v24.x/api/fs.html#caveats)。


- **2026-10-21 — Review recovery:** 示例按 targetId＋operationId 关联迟到提交与查询，保留已确认结果；导入在发送前保留 configId，使用独立收据查询恢复，明确写入拒绝优先于列表命中。补充真实发布后观察、初始化替换与封存前进程退出证明。该修正实现既定 R7／R9／R10，不新增自动重试或正式 UI。

## Implementation Progress

| 单元 | 状态与提交 | 实际证明 |
| --- | --- | --- |
| U1 | 完成，394d953 | 严格契约、源片段编辑、合并与浏览器边界 |
| U2 | 完成，3111419 | schema 12、旧库升级／回滚、明文文件权限 |
| U3 | 完成，a396d56 | 原生选择能力、初始化及首次备份恢复、配置 CRUD／Mock／IPC |
| U4 | 完成，3b37291 | 持久意图、应用／恢复、八个文件故障点、DB 失败及实际进程终止 |
| U5 | 完成，1d99138 | 观察降级、版本导入／忽略、真实替换／删除及导入身份保留 |
| U6 | 完成，de9c4ed；审查修复 e55d9e7 | 初次 293 契约／325 核心，最终 314／328；开发和打包各双窗口两次启动；打包原生选择链路 |
| U7 | 完成，见本次文档提交 | 五份十二节交接、示例实跑、链接检查；十角色审查与全部发现修复；最终 314 契约／328 核心及双环境桌面通过 |

A1—A6 已随用户选择实施本计划采用，具体行为回填至原需求模块；不把这些实现默认值改写成此前逐项确认过的产品要求。没有新增正式 UI、配置历史或自动服务操作。
