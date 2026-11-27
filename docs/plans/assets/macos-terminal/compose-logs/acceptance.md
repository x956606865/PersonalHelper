# 从 Compose 服务查看容器日志

2026-11-27，macOS arm64 打包版、本机 Docker 和隔离的测试配置。Compose 项目的 api 写启动日志，db 每秒写一条 `DB_HEARTBEAT`。

| 操作 | 实际结果 |
| --- | --- |
| 在 api 节点修改镜像标签，直接点「查看日志」 | 标签仍是待保存草稿。日志先显示 `API_START`，随后自动出现 api 写到 stderr 的 `CONFIG_MISSING`。完整日志中没有 db 的心跳。 |
| api 以退出码 7 结束后返回画布，再次查看日志 | 节点显示退出码 7，仍可打开该实例的日志。筛选 `CONFIG_MISSING` 只命中一行。 |
| 选中报错行，点「问 Agent」 | 使用本机测试模型端点。信任确认前请求数为零，确认后收到一次问答请求。请求携带 api 完整容器 ID、主机、Docker context、容器名和所选报错行。 |
| 从问答返回日志，再返回画布 | api 节点仍为选中状态，标签输入框为 `next-rc`，「保存」可用。Compose 文件与测试前逐字节一致。 |
| 核对两个实例 | Docker inspect 显示两者的容器 ID、启动时间均保持一致，重启次数都是 0。db 仍在运行，且自身日志中只有心跳，没有 api 的报错。 |

```sh
npm run package
node scripts/terminal-compose-graph-smoke.mjs --logs
```

[筛选结果](filtered.png) · [问 Agent](agent.png) · [返回后的画布与草稿](returned.png) · [容器状态与模型请求核对记录](verification.json)
