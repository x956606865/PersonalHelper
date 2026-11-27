# 从筛选后的 Compose 项目日志问 Agent

2026-11-27，使用 macOS arm64 打包版、一次性 Linux SSH 主机、Docker Compose 和本机 LM Studio 的真实模型 `qwen3.8mlx`。工作台通过 SSH 主机的 Docker context 读取日志。验收使用临时工作台配置和本机模型服务。

在同一主机部署 orders 和 inventory。两个项目使用相同请求 ID。orders 的 api 第二个副本写入入队记录，worker 第一个副本报告承运商账户停用；inventory 的 api 报告仓库库存耗尽。orders 的 web 也写入同一 ID，每个副本另写一条无关请求，分别用于检查服务筛选和关键词筛选。

从 orders 画布打开「项目日志」，选择 api 和 worker，按请求 ID 搜索，点击「问 Agent」，只发送「这次为什么失败？」。

| 核对项 | 打包版结果 |
| --- | --- |
| 信任与发送 | 信任确认显示主机、项目、关键词、服务和两条匹配记录。确认之前，模型生成请求数为 0。 |
| 实际发送范围 | 在 Electron 发出模型 HTTP 请求时记录请求体。逐行核对预览的行号、UTC 时间、服务、副本与 Docker 原文。只出现 orders 的 api #2 和 worker #1，未出现 inventory 的错误、web 的同 ID 记录或无关请求。 |
| 回答与引用 | 模型引用入队与派发被拒的日志，指出承运商账户停用。点开两处引用，分别核对高亮行与 Docker 原文一致。 |
| 重试后的回查 | 返回实时列表，触发 worker 输出同一 ID 的重试成功记录。列表更新为三条；从「查看上次问答」回查，两处引用仍指向提问时的两条记录，未再次请求模型。 |

[筛选条件与日志](filtered.png) · [回答与两处引用](answer.png) · [重试后的列表](retry.png) · [旧引用的高亮原文](original.png) · [实际模型请求体、回答和前后日志](verification.json)

复测需要已缓存的 SSH 验收镜像、Docker Compose 和可用的本机模型服务。脚本会检查 orders、inventory 项目名尚未占用，并在结束后移除本轮容器。

```sh
npm run typecheck
npm run package
node scripts/terminal-ssh-live.mjs http://127.0.0.1:1234/v1 --compose-project-log-chat
```
