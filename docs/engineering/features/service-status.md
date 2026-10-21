# F-S03 端口与 SSH 隧道状态

更新日期：2026-10-21。

## 1. 交付状态与入口

| 项目 | 内容 |
| --- | --- |
| 文档／核心状态 | 核心可联调：端口探测、关注调度、运行态合并、Mock 已实现 |
| UI 状态 | 正式状态指示未实现 |
| 契约／版本 | [Services 0.1.0](../../../src/contracts/services.ts)，应用 0.0.15 |
| 对应需求 | [SERVICE-R3、R4、R14、R30—R32](../../modules/services.md) |
| 核心代码 | [service-ports](../../../src/main/service-ports.ts)、[ServicesHost](../../../src/main/services-host.ts) |
| 公共类型／入口 | `ServicePortStatus`、`ServicesClient.watchStatus` |
| Mock／示例 | [服务 Mock](../../../src/mocks/services.ts)、[客户端流程](../../../src/examples/services-client.ts) |
| 分工／最近验证 | Codex 交付核心；2026-10-21 验证见[交付报告](../services-core.md) |

## 2. 功能目的与范围

为每项服务显示所配置端口是否在监听。检查是工作台内置的 TCP 连接，不提供自定义检查命令（SERVICE-R14）。端口状态与进程运行状态分开展示、互不推导（SERVICE-R32）：端口被外部进程占用时显示“监听中”，但服务仍是“未运行”。

**SSH 隧道（SERVICE-R31，第一版）**：把隧道配置成一项服务，例如启动命令 `ssh -N -L 8080:host:80 user@remote`，端口填 `8080`。“启动中”看该服务的运行态，“可用”看 8080 是否监听。不扫描系统 ssh 进程，不识别工作台外启动的隧道。

流程：进入项目服务页 → `watchStatus({projectId})` → 订阅 `services.runtime` 读取 `runtime.ports` → 离开页面时 `close()`。

## 3. 数据对象与字段

`ServicePortStatus`：`{ port, state, checkedAt }`

| 字段 | 取值 | 含义 |
| --- | --- | --- |
| `port` | 1—65535 | 来自服务配置，顺序相同 |
| `state` | `listening`／`not_listening`／`unknown` | `127.0.0.1` 或 `::1` 任一接受连接为监听；IPv4 拒绝且 IPv6 拒绝或不可用为未监听；其他错误或 500 ms 超时为未知 |
| `checkedAt` | ISO 时间或 null | null 表示本次会话还没检查过（此时 state 为 `unknown`） |

## 4. 查询能力

端口状态包含在 `getRuntime` 与 `services.runtime` 事件的 `runtime.ports` 中，没有单独查询。`watchStatus({ projectId })` → `{ close() }`：开始关注后立即检查一次；有关注且任一窗口可见时每 5 秒检查一次，全部窗口隐藏或最小化时暂停；启动、停止等操作完成后立即补查该服务。多个窗口关注同一项目只检查一次。

## 5. 操作能力

| 项目 | `watchStatus` | `close()` |
| --- | --- | --- |
| 前置 | 窗口存活 | — |
| 成功含义 | 开始关注；返回后异步检查 | 停止本窗口的这次关注 |
| 副作用 | 只做 TCP 连接，连接成功立即关闭 | 无关注时计时器停止 |
| 重复调用 | 每次得到独立关注 | 重复关闭无影响 |

窗口关闭时其全部关注自动释放。检查不会停止或启动任何进程。

## 6. 状态与 UI 对应行为

| 情况 | UI |
| --- | --- |
| `checkedAt: null` | 显示“检查中” |
| `listening` 且服务 running | 正常 |
| `listening` 但服务未运行 | 提示端口已被其他进程占用（不提供停止） |
| `not_listening` 且服务 running | 可能仍在启动或已失败，结合日志判断 |
| `unknown` | 显示“无法确认” |

## 7. 事件与流

端口状态只在 `state` 变化时随 `services.runtime` 广播；`checkedAt` 单独变化不广播，避免每 5 秒刷新一次。需要最新 `checkedAt` 时调用 `getRuntime`。

## 8. 错误与恢复

`watchStatus` 只可能返回 `VALIDATION_ERROR` 或 `CORE_UNAVAILABLE`。单次探测失败体现为 `unknown`，不是错误。项目不存在时关注照常建立，但不会产生状态。

## 9. 调用示例与 Mock 场景

```ts
const watch = await client.watchStatus({ projectId });
const off = client.subscribe(event => { if (event.type === 'services.runtime') render(event.runtime.ports); });
// 页面卸载
if (watch.ok) await watch.value.close(); off();
```

Mock：运行中的服务所有端口报告 `listening`，其他为 `not_listening`，`checkedAt` 为当前时间；`watchStatus` 不做任何事。

## 10. 跨模块影响

运行态见 [F-S02](service-execution.md)。端口检查与所有权无关：不会据端口号停止进程（[核心架构](../core-architecture.md#7-服务运行与日志通道)）。

## 11. 验证与验收

| 用例 | 需求 | 结果 |
| --- | --- | --- |
| IPv4／IPv6 监听、端口关闭后未监听、组合规则 | SERVICE-R30 | 通过：`tests/service-ports.test.ts`（真实套接字） |
| 关注后检查、状态变化广播、窗口隐藏时暂停 | SERVICE-R32 | 通过：`tests/services-host.test.ts` |
| 真实 SSH 隧道 | SERVICE-R31 | 未验证（需要远程主机）；行为等同普通服务加端口 |

## 12. 已知限制与变更记录

- 只检查 TCP 本机回环地址，不检查 UDP 或其他网卡。
- 不能区分监听者是谁。

| 日期／版本 | 变化 | 对 UI 的影响 |
| --- | --- | --- |
| 2026-10-21 / Services 0.1.0 | 首次交付 | 新接口 |
