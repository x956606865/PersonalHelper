# Compose 画布定位启动阻塞

macOS arm64 打包版，本机 Docker 29.9.3。验收使用一次性两服务项目，api 声明 db 的依赖条件为 `service_healthy`。db 进程持续运行，健康检查读取容器内的就绪标记。

| 操作 | 画布结果 | Docker 实测 |
| --- | --- | --- |
| 就绪标记缺失，启动项目 | db 显示「运行中 · 不健康」，api 显示「等待 db 健康」，连线标明「等待健康」 | Compose 启动失败并退出；db 已启动，api 已创建且从未启动 |
| 点 db，再刷新 | 最近健康检查的退出码为 7，输出 `database not ready` | 逐字比对 Docker 保存的检查输出，包括末尾换行 |
| 在 db 内补就绪标记，待实际探针恢复后刷新 | db 显示「运行中 · 健康」，退出码 0，输出 `database ready`；连线解除等待，api 显示「尚未启动」 | 两容器的 ID、启动时间和重启计数与打开画布前完全相同 |
| 在测试夹具中显式运行 `docker compose up --no-recreate -d api`，再刷新 | api 显示「运行中」 | 这是 api 在原容器中的第一次启动；最后一次刷新前后 Docker 状态一致，两个容器的重启次数始终为 0 |

画布依据已保存的必需依赖及当前容器状态标出未满足的启动条件。点开节点查看 Docker 最近一次探针结果，刷新只读取当前 Docker context、Compose 项目自己的容器。原有拖动、添加依赖、取消和确认保存、重开、应用的打包版回归也已通过。

[故障与检查原文](blocked.png) · [健康恢复、api 尚未启动](ready.png) · [api 首次启动后](running.png) · [容器与探针原始记录](verification.json)

复测：

```sh
npm run package
node scripts/terminal-compose-graph-smoke.mjs --health
node scripts/terminal-compose-graph-smoke.mjs --check-only
```
