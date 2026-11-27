# SSH 主机上的 Compose 项目列表

2026-11-27，macOS arm64 打包版。工作台使用 SSH 连接临时 Linux 主机。两个项目分别使用自己的部署目录、显式项目名和 `service.yaml`。Docker Desktop 提供引擎，测试脚本预建容器，再由 SSH 主机的 Linux Compose 客户端分别在两个目录启动服务。界面验收时，配置文件仅保留在 SSH 主机上，引擎转发仅允许读取测试容器。

| 项目 | 列表状态 | api 配置值与容器值 | api 日志 |
| --- | --- | --- | --- |
| orders | 运行中 1 | 两列均为 `ORDERS_CONFIG` | `ORDERS_LOG` |
| inventory | 运行中 1 | 两列均为 `INVENTORY_CONFIG` | `INVENTORY_LOG` |

在 SSH 主目录留下半条 `printf "%s" `，打开「容器工作区 → Compose」。从列表核对两个部署目录，依次打开各自的 api，查看配置和日志，再从画布返回项目列表。每份日志均只含对应项目的标记。

关闭面板后逐字符核对原草稿，并在其后追加 `"$PWD" > ~/workspace-result` 执行。结果为 `/home/tester`。操作前后两个容器的完整 ID 和启动时间逐项一致。

类型检查、打包、本机当前目录的单文件画布编辑回归，以及 SSH 多文件只读画布回归均通过。

[项目列表](projects.png) · [订单配置](orders-config.png) · [订单日志](orders-log.png) · [库存配置](inventory-config.png) · [库存日志](inventory-log.png) · [容器与窗格核对记录](verification.json)

```sh
npm run typecheck
npm run package
node scripts/terminal-ssh-live.mjs http://127.0.0.1:51962/v1 --compose-projects
```
