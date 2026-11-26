# Docker Compose 可视化编排验收

2026-11-27，macOS arm64 打包版，本机 Docker。使用隔离工作台配置、独立 Docker context 和一次性 Compose 项目。启动 web、api、db 三个服务，初始只有 web 依赖 api。配置中保留了注释、带引号的镜像名和行内数组。

| 操作 | 实测结果 |
| --- | --- |
| 拖动 web 节点 | 节点坐标改变。「保存」仍禁用；逐字节读取配置文件，与原文相同。 |
| 从 api 的输出端拖到 db | 画布出现待保存的依赖线，原有 web → api 仍在。 |
| 预览并取消 | 文件差异只有 api 下新增的两行 `depends_on:` 和 `- db`。取消后文件与原文完全一致，连线仍可继续编辑。 |
| 确认保存，再关闭并重开容器工作区 | 文件与预期文本逐字相同。画布读回 web → api → db，web 保持拖动后的位置。 |
| 从开始到应用前 | 对三台容器逐一比对 Docker inspect 的容器 ID、StartedAt、RestartCount 和运行状态，全部一致，重启计数均为零。 |
| 单独应用 | 完成上述核对后用测试夹具停止 api。取消应用时 api 保持停止，确认应用后所有服务恢复运行。 |

[待保存连线](draft.png) · [实际差异](diff.png) · [重开后的画布](reopened.png) · [Docker 底层状态与坐标](verification.json)

在仓库根目录运行：
```sh
npm run package
node scripts/terminal-compose-graph-smoke.mjs
```

本次打包版验收覆盖本机单文件 Compose 项目。坐标存储于工作台本地，按主机、Docker context、目录和项目隔离；保存仅写入已核对差异的 Compose 文件，确认应用才运行 `docker compose up -d`。
