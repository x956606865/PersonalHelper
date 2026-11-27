# Compose 单服务镜像更新与回退

2026-11-27 在 macOS arm64 打包版和本机 Docker 上实测。临时项目中，web 依赖 api，api 依赖 db。为 api 准备同一仓库的两个本地镜像，让同一个 HTTP 地址分别返回 `v1` 和 `v2`。

| 操作 | 配置标签 | HTTP 实际响应 | api 实际运行镜像 |
| --- | --- | --- | --- |
| 启动项目 | `v1` | `v1` | 与本地 `v1` 镜像 ID 相同 |
| 保存更新 | `v2` | `v1` | 仍是原容器和 `v1` 镜像 |
| 确认「应用到 api」 | `v2` | `v2` | 新容器，与本地 `v2` 镜像 ID 相同 |
| 保存回退 | `v1` | `v2` | 仍在运行 `v2` |
| 再次确认「应用到 api」 | `v1` | `v1` | 新容器，恢复到最初的 `v1` 镜像 ID |

保存差异只有 `api.image` 一行，保留了引号和行尾注释。取消差异预览后，文件与原文逐字节一致。输入含空格的标签时，「保存」不可用。两次应用后分别用 Docker inspect 核对了完整镜像 ID；web 和 db 的容器 ID、启动时间、运行状态和重启次数均与开始时相同。

复测命令（Docker 需能使用 `nginx:latest` 和 `debian:bookworm-slim`）

```sh
npm run package
node scripts/terminal-compose-graph-smoke.mjs --images
```

[保存差异](diff.png) · [已保存，仍运行 v1](saved.png) · [已应用 v2](applied.png) · [回退到 v1](rollback.png) · [HTTP 响应、镜像和容器记录](verification.json)
