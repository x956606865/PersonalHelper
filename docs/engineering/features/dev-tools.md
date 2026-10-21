# F-X01 开发工具合集

更新日期：2026-10-21。

## 1. 交付状态与入口

| 项目 | 内容 |
| --- | --- |
| 文档／核心状态 | 已实现：纯函数库与测试 |
| UI 状态 | 全局“工具”页未实现 |
| 版本 | 应用 0.0.16；无存储、无 IPC，因此没有单独的契约版本 |
| 对应需求 | [TOOLS-R1—R5](../../modules/devtools.md) |
| 代码 | [src/tools/](../../../src/tools/index.ts)：`uuid`、`encoding`、`hash`、`jwt`、`time`、`timezone`、`result` |
| 导入方式 | 渲染端直接 `import { … } from '../tools'`（相对路径按页面位置调整），不经过 `window.reiPanel` |
| 示例 | [dev-tools.ts](../../../src/examples/dev-tools.ts)，`npm run example:tools` |
| 分工／最近验证 | Codex 交付函数库；2026-10-21 `test:contracts` 356 项通过，见第 11 节 |

## 2. 功能目的与范围

为开发时的常用转换提供本机工具：UUID、编解码、哈希、JWT 解码、时间戳与时区。全部在渲染进程内计算，不联网、不写数据库、不保留历史（TOOLS-R4、R5）。不提供加密解密（TOOLS-R2）。

页面流程由 UI 决定；函数都是“输入 → 结果”，没有需要订阅或取消的状态。

## 3. 数据对象与字段

所有函数返回 `ToolResult<T>`：`{ ok: true, value }` 或 `{ ok: false, error: { code, message, position? } }`，不会抛出异常。

| 错误码 | 含义 |
| --- | --- |
| `too-large` | 文本输入超过 1 MB（按 UTF-8 字节） |
| `invalid-count` | UUID 数量不在 1—1000 |
| `invalid-option` | 不支持的算法或未知时区 |
| `invalid-input` | 输入格式错误；`position` 为第一个错误字符的位置（从 0 开始），能确定时提供 |
| `not-utf8` | 解码后的字节不是有效 UTF-8 文本 |

`message` 是可直接显示的中文说明，分支判断请用 `code`。

## 4. 查询能力

### UUID（[uuid.ts](../../../src/tools/uuid.ts)）

| 函数 | 说明 |
| --- | --- |
| `generateUuids({ version: 4 \| 7, count?, uppercase?, hyphens? })` | 默认 1 个、小写、带连字符；v7 同一批内按生成顺序递增 |
| `parseUuid(text)` | 接受大小写、无连字符、`{…}`、`urn:uuid:`；返回 `canonical`、`version`、`variant`、v7 的 `timestamp`（ISO） |

### 编码（[encoding.ts](../../../src/tools/encoding.ts)）

| 函数 | 说明 |
| --- | --- |
| `base64Encode(text, { urlSafe?, padding? })` | 默认标准字母表、补 `=` |
| `base64Decode(text)` | 两种字母表都接受，可缺省 `=`，忽略空白 |
| `urlEncode(text)`／`urlDecode(text, { plusAsSpace? })` | `encodeURIComponent` 语义；`plusAsSpace` 用于表单式查询串 |
| `hexEncode(text)`／`hexDecode(text)` | 输出小写；解码忽略空白与 `0x`，大小写均可 |

### 哈希（[hash.ts](../../../src/tools/hash.ts)，异步）

| 函数 | 说明 |
| --- | --- |
| `hash(text, 'MD5' \| 'SHA-1' \| 'SHA-256' \| 'SHA-512')` | 返回 `{ hex, base64 }` |
| `hmac(text, { value, encoding?: 'utf8' \| 'hex' }, algorithm)` | 密钥默认按文本处理；不可打印的密钥用 hex |

### JWT（[jwt.ts](../../../src/tools/jwt.ts)）

`decodeJwt(token, now?)`：可带 `Bearer ` 前缀；返回 `header`、`payload`、原样的 `signature`、`signatureVerified: false`、`times.{exp,iat,nbf}`（秒与 ISO）、`expired`、`notYetValid`（缺少对应字段时为 null）。**界面必须提示签名未验证。**

### 时间戳（[time.ts](../../../src/tools/time.ts)）

| 函数 | 说明 |
| --- | --- |
| `fromTimestamp(text, { unit?: 'auto' \| 's' \| 'ms', timeZone })` | 自动识别：绝对值小于 10¹¹ 为秒；支持小数秒；返回 `iso`（UTC）、`offsetIso`、`local`、`epochSeconds`、`epochMilliseconds` 与实际单位 |
| `toTimestamp(text, { timeZone })` | 带 `Z` 或偏移按精确时刻解析；否则视为 `timeZone` 的本地时间（`YYYY-MM-DD`、`YYYY-MM-DD HH:mm[:ss[.SSS]]`）；`adjusted` 为 `gap`（夏令时缺口，向后顺延）、`overlap`（重复时间，取较早）或 null |

### 时区（[timezone.ts](../../../src/tools/timezone.ts)）

| 函数 | 说明 |
| --- | --- |
| `listTimeZones()` | 当前系统支持的 IANA 时区，排序，含 UTC |
| `zonesAt(epochMilliseconds, zones)` | 同一时刻在各时区的 `local`、`offset`、`offsetMinutes`、`dst`、`abbreviation`；世界时钟每秒或每分钟用当前时间调用即可 |
| `convertLocalTime(local, fromZone, toZones)` | 某时区的本地时间在其他时区是几点，附 `adjusted` |

夏令时判断：该时区当年 1 月与 7 月偏移不同，且当前偏移是较大者。

## 5. 操作能力

不适用：没有写操作、没有持久化。

## 6. 状态与 UI 对应行为

| 情况 | 建议 |
| --- | --- |
| 输入变化 | 直接重新计算；哈希为异步，以最后一次输入的结果为准 |
| `error.position` | 在输入框中定位到该字符 |
| JWT | 固定显示“未验证签名”；`expired` 为 true 时突出提示 |
| `adjusted` | `gap` 提示“该时间因夏令时不存在，已顺延”，`overlap` 提示“该时间出现两次，取较早一次” |

## 7. 事件与流

不适用。

## 8. 错误与恢复

见第 3 节；所有错误都可以修改输入后重试，没有副作用。

## 9. 调用示例与 Mock 场景

```ts
import { generateUuids, fromTimestamp, zonesAt } from '../tools';
const ids = generateUuids({ version: 7, count: 5 });
const time = fromTimestamp('1700000000', { timeZone: 'Asia/Tokyo' });
const clock = zonesAt(Date.now(), ['Asia/Shanghai', 'Asia/Tokyo', 'America/Los_Angeles']);
```

完整示例见 [dev-tools.ts](../../../src/examples/dev-tools.ts)。不需要 Mock：函数在浏览器与 Node 中行为相同；测试可注入 `now` 与随机源（UUID）。

## 10. 跨模块影响

无。不读写数据库，不使用 `window.reiPanel`，不影响其他功能。

## 11. 验证与验收

| 用例 | 需求 | 结果 |
| --- | --- | --- |
| RFC 4648（Base64、Hex）、RFC 1321（MD5）、FIPS 180（SHA）、RFC 2202 与 RFC 4231（HMAC）测试向量 | TOOLS-R1 | 通过：`tests/tools-encoding.test.ts`、`tests/tools-hash.test.ts`；凭记忆写的边界值另用系统 `md5`、`openssl` 核对 |
| v4／v7 版本位、v7 同毫秒有序与时间解析 | TOOLS-R1 | 通过：`tests/tools-encoding.test.ts` |
| JWT 解码、过期判断、格式错误 | TOOLS-R1 | 通过：`tests/tools-time.test.ts` |
| 时间戳单位识别、ISO／本地互转、DST 缺口与重叠、南北半球与半小时时区 | TOOLS-R1 | 通过：`tests/tools-time.test.ts`，期望值用系统 `date` 独立计算 |
| 浏览器打包无 Node 依赖、统一入口、示例 | TOOLS-R4 | 通过：`test:contracts` 打包检查、`tests/tools-example.test.ts` |

## 12. 已知限制与变更记录

- 时区缩写来自英文 `Intl` 数据，很多时区没有通用缩写，会显示为 `GMT+9`；伦敦夏令时显示为 `GMT+1` 而非 `BST`。
- 时区数据随运行时（Electron 内置 ICU）更新，与系统 `date` 可能在罕见的新规则上短暂不同。
- 1 MB 上限针对文本输入；哈希暂不支持文件。

| 日期／版本 | 变化 | 对 UI 的影响 |
| --- | --- | --- |
| 2026-10-21 / 应用 0.0.16 | 首次交付 | 新函数库 |
