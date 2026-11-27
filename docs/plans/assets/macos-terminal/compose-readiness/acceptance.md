# Compose 应用后的就绪状态

2026-11-27 在 macOS arm64 打包版连接一次性 Linux SSH 主机。远端 Compose CLI 通过测试 context 使用 Docker Desktop 引擎。在 orders 部署 web、api、db，构建两个带真实 Docker 健康检查的 api 镜像。两个版本都保持主进程运行，每 8 秒检查一次。

在画布保存 api 镜像标签后选中 web，再点「应用整个项目」。两轮预演均只列出 orders-api-1。保持选中 web，直接观察 api 节点。全程没有点击刷新；每次状态稳定后才点开 api 查看检查详情。

| 部署 | 节点自动显示 | 检查退出码 | Docker 检查原文 |
| --- | --- | --- | --- |
| v1 → v2 | 健康检查中 → 运行中 · 不健康 | 7 | `upstream unavailable` |
| v2 → v1 | 健康检查中 → 运行中 · 健康 | 0 | `upstream ready` |

脚本将界面显示的检查时间、退出码和含末尾换行的输出与对应容器的 Docker 健康检查记录逐项比对。在每次应用前、检查中和检查结束后，还核对了 web、db 的完整容器 ID、启动时间和运行状态。两次应用各替换一个 api 容器。

画布读取项目运行状态时，若本次受影响的容器仍在启动、重启或等待首次健康结论，则在本轮读取结束 2 秒后再次检查。就绪或不健康之后停止自动查询，详情保留最近读到的检查原文。没有健康检查的容器显示实际运行状态。

[节点检查中](checking.png) · [失败检查与退出码](unhealthy.png) · [恢复健康](healthy.png) · [Docker 快照、原始探针结果与容器操作](verification.json)

复测命令

```sh
npm run typecheck
npm run package
node scripts/terminal-ssh-live.mjs http://127.0.0.1:51962/v1 --compose-readiness
node scripts/terminal-compose-graph-smoke.mjs --replicas --check-only
```
