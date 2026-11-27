# 从 Compose 节点打开指定副本的 Shell

2026-11-27，macOS arm64 打包版、本机 Docker 和隔离的终端配置。临时项目使用带 zsh 的 `reipanel-ssh-smoke:local` 镜像，通过 `docker compose up -d --scale api=2` 启动同一服务的两个副本。

| 操作 | 核对结果 |
| --- | --- |
| 分别写入两个副本的 `/tmp/instance` | 文件内容包含各自的副本序号和容器 ID 前八位。用 Docker 单独读回两个文件，确认值不同。 |
| 选中 api，留下 `next-rc` 镜像标签草稿，点击第二个实例的「打开 Shell 标签」 | 新增一个工作台终端标签，标签名匹配第二个副本的容器名。通过底部编辑器执行 `cat /tmp/instance`，命令块退出码为 0，输出与第二个副本的标记完全一致。 |
| 在容器终端打开 Agent 后按 Esc，再切回原终端标签 | Esc 关闭可见的弹框。切回时直接显示原画布，api 仍为选中节点，标签草稿仍是 `next-rc`，「保存」可用。Compose 文件与操作前逐字节一致。 |
| 用 Docker inspect 对照操作前后的两份快照 | 按 Compose 副本序号分别核对，两个容器的完整 ID、启动时间和重启次数均相同，两者都在运行。 |

```sh
npm run package
node scripts/terminal-compose-graph-smoke.mjs --shell
```

[两个实例及其入口](replicas.png) · [第二个副本的终端输出](shell.png) · [原画布的标签草稿](returned.png) · [副本标记和 Docker 快照](verification.json)
