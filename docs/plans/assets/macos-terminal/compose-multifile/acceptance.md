# 多文件 Compose 只读画布

2026-11-27 在 macOS arm64 打包版中连接一次性 Linux SSH 主机。Linux Docker CLI 和 Compose 插件读取 SSH 窗格目录里的文件。两个测试服务运行在 Docker Desktop 引擎上，SSH 主机通过只读转发查看这个项目的真实容器。测试配置使用临时目录和临时 SSH 密钥。

| 场景 | 实际结果 |
| --- | --- |
| 打开带默认覆盖文件的项目 | 顶部依次显示 `compose.yaml → compose.override.yaml` 和只读标识。画布显示运行中的 api、worker，以及 worker 对 api 的依赖。 |
| 点击 api 查看环境变量 | 基础文件设为 `info`，覆盖文件改为 `debug`。配置值和容器值都显示 `debug`，状态为「一致」。 |
| 刷新、切回列表 | 画布没有保存、应用和添加依赖入口。查看前后，两份远端文件的 SHA-256 和两个容器的完整 ID、启动时间逐项一致。 |
| 使用显式文件列表 | 在远端项目的 `.env` 设置自定义分隔符，依次指定 `compose.yaml`、`z-stage.yaml`、`a-region.yaml`。重开画布显示相同顺序。最后一层把配置值改为 `trace`，容器仍为 `debug`。 |
| 单文件回归 | 本机打包版通过拖动、添加依赖、预览、取消、保存、重开和确认应用验收。 |

[只读画布](canvas.png) · [api 环境变量](environment.png) · [文件散列及容器快照](verification.json)

复现使用仓库的 `reipanel-ssh-smoke:local` 测试镜像、`docker:29-cli` 和 `debian:bookworm-slim`。

```sh
npm run typecheck
npm run package
node scripts/terminal-ssh-live.mjs http://127.0.0.1:51962/v1 --compose-multifile
node scripts/terminal-compose-graph-smoke.mjs --check-only
```
