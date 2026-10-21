# 本地服务与退出协调交付记录

更新日期：2026-10-21。应用 0.0.15；Services 0.1.0；SQLite schema 13。其余契约保持原语义。实施依据见[计划](../plans/2026-10-21-1058-feat-local-services-plan.md)，需求见 [SERVICE-R1—R37](../modules/services.md) 与 [PLATFORM-R9—R16](../modules/platform.md)。

## 已交付

项目内的本地服务可以配置、启停、重启并执行自定义操作；命令以用户的 zsh／bash 交互登录 shell 在独立进程组中运行，停止作用于整个进程组。端口状态由内置 TCP 检查得出，当次日志只在内存中。所有退出入口共用一个确认与停止流程；异常退出遗留的自有进程在重新打开时经身份核对后提示处理。菜单栏提供“显示 reiPanel”与“退出”。

| 功能 | 前端对接 |
| --- | --- |
| F-S01 服务配置、自定义操作、运行目录 | [service-definitions.md](features/service-definitions.md) |
| F-S02 启停、重启、操作、遗留进程 | [service-execution.md](features/service-execution.md) |
| F-S03 端口与 SSH 隧道状态 | [service-status.md](features/service-status.md) |
| F-S04 实时日志 | [service-logs.md](features/service-logs.md) |
| F-A03 退出确认与停止 | [application-quit.md](features/application-quit.md) |
| F-A02 菜单栏（子集） | [desktop-host.md](features/desktop-host.md) |

正式服务页面尚未实现。真实入口为 `window.reiPanel.services`（tasks 模式）；共享 Mock 为 `createMockWorkspaceClient().services`；`npm run example:services` 运行完整客户端示例。

## 实现与数据边界

| 层 | 代码与责任 |
| --- | --- |
| 契约 | [services.ts](../../src/contracts/services.ts)、[services-wire.ts](../../src/contracts/services-wire.ts)、[客户端](../../src/client/services-client.ts)：严格输入、回包与请求关联、日志去重 |
| 纯规则 | [日志缓冲](../../src/core/service-log-buffer.ts)、[遗留判定](../../src/core/service-orphans.ts)：无 Node／Electron 依赖 |
| 存储 | [schema 13](../../src/core/schema/0013-services.sql)、[ServiceStore](../../src/core/service-store.ts)：定义、操作、运行身份记录 |
| 进程 | [ServiceRunner](../../src/main/service-runner.ts)、[service-shell](../../src/main/service-shell.ts)：spawn、停止状态机、遗留处理、`stopAll` |
| 宿主 | [ServicesHost](../../src/main/services-host.ts)、[端口检查](../../src/main/service-ports.ts)、[退出协调](../../src/main/quit-coordinator.ts)、[菜单栏](../../src/main/tray.ts)、[app.ts](../../src/main/app.ts) |
| Mock | [服务 Mock](../../src/mocks/services.ts)：不启动进程，日志为 `[mock]` 合成行 |

进程句柄、运行态、端口状态和日志都在主进程内存中。SQLite 只保存服务定义和每个自有进程组的身份（PID、进程组 ID、启动时间、会话 ID、停止命令快照），用于异常退出后的识别；正常结束即删除。

## 影响范围（Impact analysis）

- **主进程退出流程**：`before-quit` 改由 `QuitCoordinator` 处理；原来进入退出就置 `closing`，现在只在确认后的关闭阶段置位。窗口关闭仍发起整个应用退出。
- **主进程启动**：新增 `ServicesHost`、服务 IPC 通道、遗留进程检查与提示、`powerMonitor` 关机监听、菜单栏图标（smoke 运行不创建图标、不弹提示）。
- **Worker 与数据库**：新增 schema 13（三张表）与 10 个 `services.*` 内部操作；已有表与迁移摘要不变。
- **preload 与桥接类型**：`ReiPanelBridge` 新增 `services`。
- **共享 Mock**：`WorkspaceClient` 新增 `services`，`MockWorkspaceOptions` 新增 `services`。
- **测试断言**：6 个旧测试中“最新 schema 为 12”的断言改为 13。
- **版本**：`package.json`／`package-lock.json` 由 0.0.14 改为 0.0.15；新增脚本 `example:services`。没有新增依赖。

## 可能回归点（Regression risks）

- **退出路径**：没有服务时的退出、smoke 运行的退出、preload／渲染进程崩溃触发的退出都改走协调器；若协调器卡住，应用不会退出。单元测试已覆盖，真实应用未观察。
- **取消退出后的状态**：取消后 `closing` 保持 false，IPC 照常可用；此前不存在“取消退出”路径。
- **数据库升级**：已有开发库首次打开会迁移到 schema 13；失败会整体回滚（已测），但旧版本应用打不开新库。
- **启动阶段**：遗留检查在后台执行；读取 `ps` 失败时只记录错误、不阻塞启动。
- **事件路由**：`services.changed` 走独立通道，若遗漏会被误发到项目文档通道；已在 `app.ts` 处理。
- **菜单栏图标**：在代码中绘制，若外观异常只影响显示。

## 验证

### 已执行

| 命令／检查 | 结果 |
| --- | --- |
| `npm run typecheck` | 通过 |
| `npm run test:contracts` | 329 项全部通过（含浏览器打包检查） |
| `npm run test:core` | 347 项全部通过，U3—U6 期间每次改动后连续运行 2—3 次，无失败，测试后无残留进程 |
| `npm run test:task-schema` | 5 项全部通过（含 schema 12→13 升级与回滚） |
| `npm run example:services` | 通过，输出只有合成数据 |
| `npm run build` | U4 期间运行一次，通过（运行前未征得同意，已向用户说明） |
| `npm run test:desktop` | 通过：开发版双窗口、两次完整进程启动，检查数 observer／driver 为 77／95 与 69／82；断言 schema 13；证据目录 `.cache/desktop-tests/development-Yt2O1G` |
| `npm run package` | 通过：`out/reiPanel-darwin-arm64/reiPanel.app`，版本 0.0.15 |
| `npm run test:desktop:packaged` | 通过：打包版同一组检查，证据目录 `.cache/desktop-tests/packaged-xiR1Ah`；结束后无残留应用进程 |
| KTD3 shell 探针 | 临时 HOME 中验证进程组与 PATH；用户本机真实配置启动约 2.1 秒 |

现有 desktop smoke 只回归原有链路并证明无服务时的退出路径，不包含服务运行时的退出确认（smoke 中自动确认的扩展未实现）。为此 `scripts/desktop-smoke.mjs` 的 schema 断言由 12 改为 13。

真实子进程测试覆盖：孙进程随组停止、shell 先退出、忽略 SIGTERM 时升级 SIGKILL、停止命令、退出码、重启隔离、操作并发、`stopAll` 截止时间；真实套接字覆盖 IPv4／IPv6 端口；用 SIGKILL 结束的宿主进程覆盖遗留识别、PID 复用不发信号、停止命令执行和“不再管理”。

### 未执行（需要授权或手动观察）

| 项目 | 原因 |
| --- | --- |
| 真实应用中的退出确认框、取消、菜单栏图标与菜单、启动遗留提示、关机路径 | 需要运行桌面应用观察 |
| 打包应用中 `.zshrc` PATH 是否生效 | 需要打包后从 Finder 启动 |
| 真实 SSH 隧道 | 需要远程主机 |

## 自测清单（Test checklist）

建议在开发版（`npm start`）中按以下顺序检查；真实命令请使用无副作用的示例，例如 `python3 -m http.server 8765`。

1. 在项目中创建服务（目录用原生选择器），端口填 8765；确认列表出现。
2. 启动：端口在数秒内变为监听中，日志出现服务输出（开头可能有 rc 文件的输出）。
3. 重启：日志清空并重新开始，PID 改变。
4. 配置一个自定义操作（如 `ls`），服务运行和未运行时各执行一次，输出与服务日志分开。
5. 服务运行中点击窗口关闭：出现确认框并按项目列出服务；点“取消”，应用和服务继续运行。
6. 再次退出并选“停止并退出”：应用退出，`lsof -i :8765` 无监听。
7. 再次打开，启动服务，然后在“活动监视器”强制退出 reiPanel；确认 8765 仍在监听。
8. 重新打开：出现遗留进程提示；选“稍后处理”，服务显示上次运行遗留且不能启动；随后停止遗留进程，8765 不再监听，服务可重新启动。
9. 菜单栏图标在浅色和深色菜单栏下可见；“显示 reiPanel”能恢复最小化窗口；“退出”出现同样的确认框。
10. 归档项目后启动服务被拒绝，已运行的服务仍可停止。

## 限制与接入注意

- 进程启动时间精度 1 秒；同一秒内 PID 被回收并成为新组长时无法区分。
- spawn 成功到运行记录写入之间若应用被强制结束，该次进程无法被识别。
- 自行脱离进程组的命令（守护化）不属于工作台，需要配置停止命令。
- bash 的 `-i -l` 不读 `.bashrc`，除非 profile 引入。
- 不使用伪终端，部分工具会关闭颜色或改变输出格式。
- 宿主异常退出后，仍在写输出的服务会因 SIGPIPE 自行退出。
- 共享 Mock 不能证明任何真实进程行为。
