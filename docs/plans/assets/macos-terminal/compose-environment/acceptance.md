# Compose 服务环境变量对照

2026-11-27 在 macOS arm64 打包版和本机 Docker 上实测。临时项目包含 api 和 db。api 通过 `env_file` 加载配置，并在 Compose 的 `environment` 中覆盖 `APP_MODE`。

| 操作 | 实际结果 |
| --- | --- |
| 在 api 运行时修改环境文件，刷新画布 | `LOG_LEVEL` 显示配置值 `debug`、容器值 `info`。前后容器 ID、启动时间和重启次数一致。 |
| 同时替换测试用 `API_TOKEN` | 两列均显示掩码，状态为「有差异」。检查环境变量区域的 DOM 未发现新旧 Token。 |
| 核对配置覆盖顺序 | 文件中 `APP_MODE=qa`，服务显式配置为 `worker`，界面两侧均为 `worker`。 |
| 保留原实例并新增一个 api 副本，切换对照副本 | 第一个容器仍为 `info`，第二个为 `debug`。切回第一个能再次看到差异。 |
| 点击「应用到 api」并确认 | 两个副本均显示 `debug`，分别在容器内执行 `printenv LOG_LEVEL` 核对一致。Token 两列继续隐藏，状态更新为「一致」。db 的容器 ID、启动时间和重启次数与初始记录一致。 |

容器值来自 Docker 记录的容器创建环境。此轮验证覆盖本机 Docker，SSH 路径未单独实测。

复现命令

```sh
npm run typecheck
npm run package
node scripts/terminal-compose-graph-smoke.mjs --environment
```

[配置已变化](changed.png) · [切换副本](replicas.png) · [应用到服务后](applied.png) · [容器身份与启动时间](verification.json)
