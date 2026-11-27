# Compose 项目日志

2026-11-27 在 macOS arm64 打包版中连接临时 Linux SSH 主机。Docker Desktop 提供引擎，SSH 主机在各部署目录启动服务。工作台使用该 SSH 主机的 Docker context 读取日志。orders 部署 web、两个 api 副本和 worker，inventory 部署一个 api。

inventory 先写入请求 `req-3f8d2067`。打开 orders 画布，点击「项目日志」并搜索该 ID，初始匹配数为零。保持页面打开，依次触发三个容器输出；每次等待界面自动出现新行，再触发下一个容器。

| Docker 时间（UTC） | 服务 / 副本 | 日志内容（请求 ID 后） |
| --- | --- | --- |
| 03:30:57.003225423 | web #1 | INFO request accepted |
| 03:30:59.450388799 | api #2 | INFO job queued |
| 03:31:01.321508592 | worker #1 | ERROR dispatch failed |

逐次核对界面的全部匹配行、完整时间戳与 Docker 的实际输出。worker 的错误来自标准错误流，容器退出码为 7。选择 api 后，搜索词仍在，只剩第二个副本的一行。Docker 确认 inventory 的 api 曾写入相同 ID 的 `INFO inventory lookup`，在 orders 的两种视图中均未出现。

界面读取每个所选副本最近 300 行，每轮读取完成后间隔 2 秒刷新。类型检查和 macOS 打包均通过。

[完整请求链](trace.png) · [只看 api](api.png) · [容器 ID、完整时间戳与核对结果](verification.json)

```sh
npm run typecheck
npm run package
node scripts/terminal-ssh-live.mjs http://127.0.0.1:51962/v1 --compose-project-logs
```
