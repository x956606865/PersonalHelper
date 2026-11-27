# 应用 Compose 配置前预览受影响的容器

2026-11-27 使用 macOS arm64 打包版连接临时 Linux SSH 主机。SSH 主机使用自己的 Compose CLI 和 ssh-qa context，通过受限的测试转发连接 Docker Desktop 引擎。配置文件放在远端，三个容器实际运行。api 的 v1 和 v2 标签指向同一个本地镜像，以单独检验标签变动的影响。

在 orders 画布把 api 镜像标签从 v1 改成 v2 并保存。重新读取远端文件，核对只有这个值变化。点击「应用整个项目」，预览只有一项「orders-api-1　重建」。旧版配置字段的 Compose 警告可单独展开。

| 容器 | 初始 ID | 取消后 ID | 确认后 ID | 初始 → 确认后启动时间（UTC） |
| --- | --- | --- | --- | --- |
| orders-web-1 | 624fd9bcb3f3 | 624fd9bcb3f3 | 624fd9bcb3f3 | 04:39:10.388990429，未变 |
| orders-api-1 | 7986ab6e89f1 | 7986ab6e89f1 | 585b873ae5aa | 04:39:10.529711888 → 04:39:15.271885834 |
| orders-db-1 | a08cb2d860b3 | a08cb2d860b3 | a08cb2d860b3 | 04:39:10.461617596，未变 |

首次预览、取消、再次预览均无容器写请求。确认应用后，引擎记录的创建、停止、移除、重命名和启动操作全部属于 api。web、db 的完整容器 ID 和启动时间与最初一致，仍处于运行状态。再次预览同一项目显示「没有容器需要变更」。

本机单服务回归通过。只应用 api，副本数从 1 扩到 3 再缩回 1，各轮 HTTP 检查通过，db 保持原容器。类型检查和 macOS 打包均通过。

[应用前截图](preview.png) · [应用后再次预览](applied.png) · [四次 Docker 快照和写操作记录](verification.json)

复测命令

```sh
npm run typecheck
npm run package
node scripts/terminal-ssh-live.mjs http://127.0.0.1:51962/v1 --compose-apply-preview
node scripts/terminal-compose-graph-smoke.mjs --replicas --check-only
```
