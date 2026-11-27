# Compose 单服务副本数调整

2026-11-27 在 macOS arm64 打包版和本机 Docker 上实测。一次性项目启动一个 nginx api 和一个 db，api 依赖 db。Docker 为每个 api 副本单独分配本机回环地址上的端口，验收直接请求每个实例。

| 操作 | 实际结果 |
| --- | --- |
| 启动，选中 api | 配置副本数和实际运行数都是 1，api 返回 HTTP 200。 |
| 将配置改成 3，预览后取消 | 差异只有新增的 `scale: 3`。取消后文件与原文一致。输入负数时不能保存。 |
| 确认保存，取消一次应用 | 配置显示 3，实际仍为 1。对照 Docker inspect，两台容器的完整 ID、启动时间和重启次数均未改变。 |
| 确认「应用到 api」 | 运行数变为 3。原 api 的容器 ID 和启动时间保持一致，另有两个新 ID。分别访问三个端口，均返回 HTTP 200 及 nginx 欢迎页。 |
| 保存目标 1，再确认应用 | 保存后仍有 3 个副本。确认框显示 `api 副本数：3 → 1`。应用后保留的实例继续返回 HTTP 200。db 始终是最初的容器，启动时间和重启次数一致。 |

配置预览另用本机 Compose 验证了已有 `deploy.replicas`、带引号的 `scale`、两者并存以及初始副本数为 0 的情况。由变量决定的副本数在画布中只读，保留源文件表达式。

```sh
npm run package
node scripts/terminal-compose-graph-smoke.mjs --replicas
```

[配置差异](diff.png) · [已保存，仍运行一个副本](saved.png) · [三个副本](expanded.png) · [缩容确认](confirm-reduction.png) · [缩回一个副本](reduced.png) · [容器身份、启动时间和各实例 HTTP 结果](verification.json)
