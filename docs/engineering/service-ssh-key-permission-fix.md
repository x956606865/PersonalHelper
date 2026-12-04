# 修复：SSH 隧道私钥权限异常导致反复自动重启

更新日期：2026-12-04。影响独立后台服务中的结构化 SSH 隧道、通过 OpenSSH 配置或脚本启动的 SSH 隧道及服务监护恢复流程（`ServiceRunner` / `ServicesHost`）。

## Bug 介绍（现象）

仓库内放置了未加入 `.gitignore` 的 SSH 私钥文件（如 `tunnel/blueprint.pem`）并配置为后台服务 SSH 隧道后：

1. 初次启动隧道连接正常，运行期间即使切换分支触发了自动 Stash 也看似无异常。
2. 一旦退出并重启软件（或连接断开重连），SSH 隧道立即报错 `WARNING: UNPROTECTED PRIVATE KEY FILE! / Permissions 0644 ... are too open`，且后台服务监护器将其视为普通异常退出，不断触发「报错退出 → 等待自动重启 → 再次报错退出」的循环通知。

## 产生原因

1. **私钥权限为何在未手动修改的情况下变成 `0644`**：
   - OpenSSH 仅在建立连接握手时校验一次私钥权限；已建立的长连接运行期间不会重查磁盘上的 `.pem` 文件，因此权限被改写时不会立即暴露，直到重启软件重连才报错。
   - 当私钥位于 Git 仓库内且属于未跟踪文件（Untracked）时，执行带 `-u` 的自动 Stash（`git stash push -u` + `git stash pop`）会把未跟踪文件存入 Git 对象树并删除原文件；而 Git 普通文件仅记录 `100644` / `100755` 两种模式，不保存 `0600` / `0400`，吐回磁盘时按 `0666 & ~umask`（默认 `0022`）重建为 `0644`。
2. **为何触发反复自动重启**：
   - 此前 `ServiceRunner.spawn` 未在拉起 `ssh` 前校验结构化隧道（`tunnel.identity` / `tunnel.config`）的文件存在性与 POSIX 私钥权限位。
   - `ServicesHost.startService` 在收到 `run.state === 'start_failed'` 时仍会注册 `supervise` 监护，且 `superviseTick` 对确定性的前置检查失败及 OpenSSH 私钥权限拒绝退出（退出码 `255`）未做熔断区分，照常进入 5s / 15s / 30s 自动重启循环。

## 修复思路与当前修复方式

采用「**启动前静态预检拦截 + 运行退出日志熔断**」双保险方案，确保无论是表单显式指定私钥还是 `~/.ssh/config` 隐式引用私钥，遇到权限问题都立即停止并给出明确修复命令，绝不进入重启循环：

| 层 | 代码 | 修复内容 |
| --- | --- | --- |
| 契约与执行计划 | [services.ts](../../src/contracts/services.ts)、[services-wire.ts](../../src/contracts/services-wire.ts)、[service-store.ts](../../src/core/service-store.ts) | `start_failed.reason` 新增 `identity_permission` 与 `ssh_file_missing`；`ServiceRunPlan` 携带结构化 `tunnel` 配置供主进程启动前核验 |
| 启动前预检 | [service-runner.ts](../../src/main/service-runner.ts) | `checkTunnelFiles` 在 `spawn` 前检查 `tunnel.config` 与 `tunnel.identity` 是否存在且可读；POSIX 下校验私钥属主及 `(mode & 0o077) === 0`，若过宽（如 `0644`）直接置为 `start_failed` 并写入 `ERROR:` 日志与 `chmod 600` 命令，不拉起 `ssh` 子进程 |
| 监护熔断 | [services-host.ts](../../src/main/services-host.ts) | `startService` 遇到 `start_failed` 直接 `disarm` 不进入监护；`superviseTick` 对非瞬态 `start_failed` 及退出日志命中 `UNPROTECTED PRIVATE KEY FILE!` / `Permissions 0xxx ... are too open` / `bad permissions` 的进程立即解除监护并通知停止自动重启 |
| 界面与排版 | [services.tsx](../../src/renderer/pages/services.tsx)、[app.css](../../src/renderer/app.css) | 展示清晰的错误提示卡片与修复命令，避免随软件启动失败文案重复；补充 `.toast > span` 长路径折行与 `.service-props` 标签列自适应宽度，消除「本地转发端口」断字与长路径通知裁切 |

## 验证记录

- 类型检查与单测：`npm run typecheck`、`npm run test:contracts`（522 项通过）、`npm run test:core`（451 项通过，含新增 `service-runner` 与 `services-host` 权限拦截与零重试单测）。
- 针对性 E2E 与截图核验：`npm run build && node scripts/service-ssh-key-permission-smoke.mjs` 通过，输出并人工核验截图 [ssh-key-precheck-failed.png](../plans/assets/service-ssh-key-permission/ssh-key-precheck-failed.png) 与 [ssh-key-stderr-halted.png](../plans/assets/service-ssh-key-permission/ssh-key-stderr-halted.png)。
