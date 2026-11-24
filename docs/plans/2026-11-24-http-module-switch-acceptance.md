# 切换模块后保留 API 调试现场

在 macOS arm64 打包版中使用隔离配置，用两个独立监听的本地服务分别模拟 QA 和本机环境。保存「上传」后，将备注从「已保存的旧备注」改为「QA 发布验收」，保留这次编辑和本地选择的文件。

| 操作 | 观察结果 |
| --- | --- |
| QA 上传收到第一段，发起本机查询，从「查状态」切到终端 | QA 保持连接。在终端命令编辑器留下 `git status` 草稿后，让本机服务写完响应。仍在终端时，历史中已经出现本机的 200 记录，键盘焦点和草稿都留在终端编辑器。 |
| 返回接口 | 标签顺序为「上传」「查状态」，「查状态」仍被选中并持有键盘焦点。收到的完整原文为 `{"environment":"LOCAL","status":"healthy"}`。 |
| 在「上传」点取消 | QA 服务端观察到响应结束前连接关闭。上传标签仍使用 QA 环境，URL 参数为 `batch=qa73`，备注为未保存的「QA 发布验收」，已选文件仍为 `部署 清单.txt`，可以再次发送。 |
| 查看服务端请求 | QA 收到一次 `POST /upload?batch=qa73`，本机收到一次 `GET /health?detail=full`。 |

复现命令为 `npm run package` 和 `node scripts/http-request-tabs-smoke.mjs --switch-modules`。

[上传收到第一段](assets/http-module-switch/upload-running.png) · [终端草稿](assets/http-module-switch/terminal.png) · [返回后的本机响应](assets/http-module-switch/local-complete.png) · [取消后的上传草稿](assets/http-module-switch/upload-canceled.png)
