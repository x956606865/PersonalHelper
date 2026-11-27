# Compose 服务的数据挂载

2026-11-27 在 macOS arm64 打包版打开「容器工作区 → Compose → 可视化编排」，分别点开 api 和 db。

| 操作 | 验收结果 |
| --- | --- |
| 查看 api 的目录挂载 | 配置和运行容器均显示配置目录的绝对路径、容器内路径 `/etc/orders` 和「只读」。容器可以读取 `service.conf`，在同一目录创建文件时收到 `Read-only file system`。 |
| 查看 db 的命名卷 | 配置显示逻辑卷名 `orders`，实际行显示 Docker 为该项目创建的卷名。容器内路径均为 `/var/lib/postgresql/data`，模式均为「读写」。查看详情后两个容器的 ID 和启动时间与初始值一致。 |
| 写入后仅重建 db | 向 PostgreSQL 17 写入 `(42, 'persisted')`，随后用 `up -d --force-recreate --no-deps db` 重建。新容器 ID 和原 ID 不同。Docker inspect 返回的卷名和卷目录与重建前一致，刷新详情仍显示同一卷，重新执行 SELECT 返回相同记录。api 的容器 ID 和启动时间保持一致。 |
| 从 SSH 窗格查看 | 打包版连接一次性 Docker 容器内的真实 SSH 服务。远端 Docker CLI 测试夹具分别报告配置来源 `/srv/qa/config`（只读）与实际来源 `/srv/qa/previous`（读写）。面板将两者列在 `/etc/orders` 下，旁边显示该 SSH 连接的用户、主机与端口。数据库重建和持久化使用的是本机真实 Docker 引擎。 |

```sh
npm run package
node scripts/terminal-compose-graph-smoke.mjs --mounts
node scripts/terminal-ssh-live.mjs http://127.0.0.1:51962/v1 --compose-mounts
```

[API 只读目录](api.png) · [DB 重建后的卷](db.png) · [SSH 挂载对照](ssh.png) · [Docker inspect 与 SQL 核对记录](verification.json)
