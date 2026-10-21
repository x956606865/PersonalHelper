---
title: Developer Tools - Plan
type: feat
date: 2026-10-21
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-plan-bootstrap
execution: code
---

# Developer Tools - Plan

## Goal Capsule

- **Objective:** 为全局“工具”页提供 UUID、编解码、哈希、JWT 解码、时间戳与时区转换的纯函数库，本机计算、不联网、不保存。
- **Means:** 浏览器可运行的 TypeScript 模块（`src/tools/`），只依赖 Web 标准 API（`crypto`、`TextEncoder`、`Intl`）与已有的 Temporal polyfill；不经过核心 IPC、不入库（TOOLS-R4、R5）。
- **Authority:** 用户明确指令优先；范围以 [开发工具需求](../modules/devtools.md) TOOLS-R1—R5 为准。
- **Execution profile:** 交付函数库、测试、示例与对接文档；页面由 UI 实现。
- **Stop conditions:** 需要新增依赖才能实现的功能（例如 MD5）改为自行实现；若某项无法在不加依赖的情况下可靠实现，停止并说明。
- **Completion owner:** 实施者完成 U1—U3 与交接。

---

## Product Contract

### Requirements

- R1. UUID：v4（`crypto.randomUUID`）与 v7（RFC 9562：48 位毫秒时间戳＋随机数），批量 1—1000 个，可选大写、去连字符；另提供 UUID 解析（版本、v7 的时间）。
- R2. 编码：Base64（标准与 URL 安全，可选是否补 `=`）、URL 组件编解码、Hex；文本一律按 UTF-8；非法输入返回明确错误与位置，不抛异常。
- R3. 哈希：MD5（自行实现）、SHA-1、SHA-256、SHA-512（WebCrypto），以及对应的 HMAC；输出 hex 与 Base64。
- R4. JWT 解码：拆分三段，Base64URL 解码头部与载荷为 JSON，识别 `exp`／`iat`／`nbf` 并给出对应时刻与是否已过期；明确标注“未验证签名”。
- R5. 时间戳：输入数字自动识别秒或毫秒（10 位左右为秒，13 位左右为毫秒，可手动指定），与 ISO 8601（UTC 与带偏移）、指定时区的本地时间互转；ISO 字符串反向转为时间戳。
- R6. 时区：列出系统支持的 IANA 时区；给定时刻求多个时区的本地时间、UTC 偏移、是否处于夏令时、缩写（若 `Intl` 提供）；时区之间换算同一时刻。
- R7. 全部为纯函数（随机数与当前时间可注入），不联网、不写存储。

### Assumptions

以下为本计划补充的默认值，**未经用户逐项确认**，审阅时可修改。

- A1. 输入长度上限 1 MB（文本类工具），超过时返回错误，避免界面卡死。
- A2. Hex 输出小写；解码时忽略空白，接受大小写。
- A3. 夏令时判断：比较该时区当年 1 月与 7 月的偏移，当前偏移较大者为夏令时；无季节变化的时区一律为否。
- A4. 时间戳秒／毫秒自动识别：绝对值小于 10^11 视为秒，否则视为毫秒；可显式指定覆盖。

### Acceptance Examples

| ID | 场景与结果 |
| --- | --- |
| AE1 | v7 UUID 版本位与变体位正确，同一毫秒内批量生成仍按字典序递增；解析可还原时间。 |
| AE2 | 中文与 emoji 的 Base64／URL／Hex 往返一致；非法 Base64 返回错误而非乱码。 |
| AE3 | MD5、SHA、HMAC 与 RFC 测试向量一致。 |
| AE4 | 过期的 JWT 显示已过期；非三段式或非 JSON 载荷返回明确错误。 |
| AE5 | `1700000000` 识别为秒、`1700000000000` 识别为毫秒，转换为 ISO 与东京本地时间一致；夏令时切换前后偏移正确。 |

---

## Planning Contract

### Key Technical Decisions

- KTD1. **放在 `src/tools/`，不进入 core。** 没有存储与 IPC，渲染端直接导入；加入 `test:contracts` 的浏览器打包检查，保证不引入 Node API。
- KTD2. **统一结果类型。** 沿用 `Result` 风格：`{ ok: true, value }`／`{ ok: false, error: { code, message, position? } }`，错误码为工具内枚举，不进入核心错误联合。
- KTD3. **异步只用于 WebCrypto。** SHA／HMAC 为 async；MD5 与 HMAC-MD5 为同步自实现，对外仍统一为 async 接口。
- KTD4. **时间统一用 Temporal。** 复用已有 polyfill，时区列表用 `Intl.supportedValuesOf('timeZone')`。

---

## Implementation Units

- **U1. UUID、编码与哈希：** `src/tools/uuid.ts`、`encoding.ts`、`hash.ts`（含 MD5）及测试（RFC 4648、RFC 1321、RFC 4231 测试向量）。
- **U2. JWT、时间戳与时区：** `src/tools/jwt.ts`、`time.ts`、`timezone.ts` 及测试（含夏令时边界）。
- **U3. 示例与交接：** `src/examples/dev-tools.ts`、`npm run example:tools`、`features/dev-tools.md`；更新索引与 README。不需要桌面验证（无 IPC、无存储）。

## Verification Contract

| Gate | 完成条件 |
| --- | --- |
| `typecheck`、`test:contracts` | 函数库可浏览器打包；测试向量全部通过 |
| 示例 | `example:tools` 输出与测试一致 |

## Definition of Done

- R1—R7、AE1—AE5 有测试证据；不新增依赖；交接文档列出每个函数的签名、错误与示例。

## Implementation Decision Record

- **2026-10-21 — U1:** 结果类型与 UTF-8 工具放在 `src/tools/result.ts`；1 MB 上限按 UTF-8 字节计算。UUID v7 在同一批内同一毫秒的 id 取上一个随机字段加一（RFC 9562 方法 2），首个随机值清掉最高位留出余量，溢出时借用下一毫秒；时钟回拨时沿用批内最大毫秒，保证批内有序。WebCrypto 拒绝空的 HMAC 密钥，按 RFC 2104 用一个零字节代替（填充后等价）。Base64 解码同时接受标准与 URL 安全字母表、缺省填充与空白。TypeScript 5.9 区分 `Uint8Array` 的底层缓冲类型，相关返回值标注为 `Uint8Array<ArrayBuffer>` 以满足 WebCrypto。凭记忆写入的边界测试值（55／56／64 字节 MD5、空密钥 HMAC、SHA-256 的 Base64）已用系统 `md5` 与 `openssl` 独立核对。

- **2026-10-21 — U2:** JWT 解码接受前缀 `Bearer `，签名段原样返回、从不验证；`exp`／`nbf` 依据注入的当前时间判断。时间戳的“本地时间”输入支持 `YYYY-MM-DD`、`YYYY-MM-DD HH:mm[:ss[.SSS]]`（空格或 `T`），带 `Z` 或偏移的文本按精确时刻解析；落在夏令时缺口的本地时间向后移动、落在重叠中的取较早时刻（Temporal `compatible`），并在结果中以 `adjusted: 'gap' | 'overlap'` 说明，计划未写明此细节。时区缩写来自英文 `Intl`，没有通用缩写的时区显示为 `GMT+9` 这类形式。测试中的时区、夏令时与 DST 缺口／重叠期望值均先用 macOS `date` 独立计算，未用实现自身推导。

- **2026-10-21 — U3:** 增加统一入口 `src/tools/index.ts`，渲染端只需一个导入路径；示例 `example:tools` 与示例测试覆盖全部工具。伦敦夏令时缩写显示为 `GMT+1`（英文 `Intl` 数据），写入对接文档限制。

## 实施结果

**影响范围（Impact analysis）：** 新增 `src/tools/` 七个模块、示例与 5 个测试文件；`package.json` 新增 `example:tools`；`test:contracts` 增加浏览器打包与测试入口。没有修改数据库、IPC、主进程或已有模块，没有新增依赖。

**可能回归点（Regression risks）：** 只有 `test:contracts` 运行时间略增；`src/tools/` 未被现有代码引用，不影响已有功能。UI 接入后需注意哈希是异步的、时区缩写可能为 `GMT+n`。

**已执行验证：** `npm run typecheck` 通过；`npm run test:contracts` 356 项全部通过（本计划新增 12 项，含 RFC／FIPS 测试向量与系统 `date`、`md5`、`openssl` 独立核对的期望值）；`npm run example:tools` 通过。未运行桌面验证（无 IPC、无存储，计划中已注明不需要）。

**建议自测（Test checklist）：**
1. `npm run example:tools`，核对 SHA-256、HMAC 与 RFC 值一致。
2. UI 接入后，在“工具”页粘贴含中文和 emoji 的文本做 Base64／Hex／URL 往返。
3. 输入 `1700000000` 与 `1700000000000`，确认自动识别为秒和毫秒。
4. 在纽约时区输入 `2026-03-08 02:30`，确认提示已因夏令时顺延到 03:30。
5. 粘贴一个已过期的 JWT，确认显示“已过期”与“未验证签名”。

## Implementation Progress

| 单元 | 状态与提交 | 实际证明 |
| --- | --- | --- |
| U1 | 完成，c48587a | UUID v4／v7 生成与解析、Base64（标准／URL 安全）／URL／Hex 编解码、MD5（自实现）／SHA-1／SHA-256／SHA-512 与 HMAC；RFC 4648、RFC 1321、FIPS 180、RFC 2202、RFC 4231 向量全部通过；新增 7 项测试，`test:contracts` 351 项全部通过，浏览器打包检查通过 |
| U2 | 完成，a228fcc | JWT 解码（头部、载荷、`exp`／`iat`／`nbf`、错误说明）、时间戳秒／毫秒自动识别与 UTC／ISO／本地时间互转、DST 缺口与重叠标注、时区列表、多时区同一时刻、偏移与夏令时（南北半球、半小时时区）、本地时间跨时区换算；新增 4 项测试，`test:contracts` 355 项全部通过 |
| U3 | 完成，未提交 | 统一入口、`example:tools` 与示例测试、[F-X01 对接文档](../engineering/features/dev-tools.md)、索引与 README；`test:contracts` 356 项全部通过 |
