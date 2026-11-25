# API 调试模块第二份审查的修复验收

使用 macOS arm64 打包版、独立临时配置和测试凭据。HTTP、WebSocket、OAuth 签发与回调均连接本机临时服务。草稿损坏场景只修改临时配置内的 SQLite。

| 场景 | 操作和结果 |
| --- | --- |
| 鉴权、路径与复制 cURL | 在项目设上级 Bearer，再分别使用请求级网关请求头、查询 API Key 和「无需鉴权」。界面发送 4 次，加上实际执行复制的 cURL 共 5 次。服务端收到预期的手写 Authorization 和网关凭据各一份，匿名请求没有鉴权头。中文、空格和斜杠按单个路径段编码，每次请求的路径和查询使用同一动态 GUID。预览和复制隐藏测试凭据。缺失变量和单独的 `..` 路径段会阻止发送。 |
| Postman 与 WebSocket 地址 | 导出的 Collection 包含 4 条请求，保留手写头中的变量引用。环境内同时存在 `token=dev`、`apiKey=v1` 和 `https://dev.api.example.com/dev/v1` 时，导出、重新导入后基址完整，Token 和包含凭据的链接值均留空。另测主机名大小写、URL 用户信息、百分号编码以及重置链接中的短凭据，均按凭据处理。WebSocket 地址含未填的 `{roomId}` 时，提示在地址中替换，服务端握手次数为 0。 |
| 草稿恢复与请求树 | 4 个标签中删除一条草稿记录并损坏另一条。重开后显示两条未恢复草稿的名称，两个好标签保持顺序、活动标签和光标位置。另测活动 ID 失效、布局 JSON 损坏、缺少布局行、所有草稿缺失，均能进入编辑器。损坏的树排序不影响打开、删除与撤销。复制草稿后「保存并关闭」，⌘⇧T 重开仍为已保存请求。全程服务端请求为 0。 |
| WebSocket 消息记录 | 连续推送 1,011 条，界面保留第 12 至 1,011 条，提示已省略 11 条。继续推送 17 条各 64 KiB 的消息，最后保留 16 条，正文累计 1 MiB。含中文和 emoji 的超长发送消息在服务端逐字相等，界面只保留完整字符并标注预览大小。断开后仍可查看记录。 |
| OAuth 环境清理 | 删除 QA 环境后，待登录的 PKCE 回调端口可以重新监听，已登录会话失效。以相同 ID 重建 QA 会重新换取客户端凭据 Token。另一环境和另一项目同 ID 环境的登录及缓存仍可用。分别用带长度与分块传输的超限 Token 响应测试两种授权，均在 1 MiB 上限处报错，未向业务接口发出额外请求。脚本自动跟随浏览器授权跳转，回调、换票与业务请求均走真实 HTTP。 |
| cURL 版本提示 | 普通 GET 只提示复制成功。查询凭据需要变量编码时提示 cURL 8.3.0；PATCH 跟随重定向并带有变量时提示 8.16.0。核对捕获的剪贴板命令含对应选项且没有凭据明文。 |

## 打包版截图

| 请求预览 | 草稿恢复 |
| --- | --- |
| ![请求预览与鉴权](assets/review-part2/request/request-preview.png) | ![恢复剩余标签](assets/review-part2/workspace/recovered.png) |

[Postman 环境导入](assets/review-part2/request/environment-import.png) · [WebSocket 路径提示](assets/review-part2/request/websocket-path.png) · [重开已保存的副本](assets/review-part2/workspace/saved-copy.png) · [WebSocket 消息保留](assets/review-part2/stream/retention.png) · [复制 cURL 的版本提示](assets/review-part2/stream/curl-version.png) · [删除环境前的说明](assets/review-part2/oauth/delete-environment.png) · [OAuth Token 响应上限](assets/review-part2/oauth/token-size-limit.png)

## 复测入口

先运行 `npm run package`，再分别运行以下脚本。

- `node scripts/http-review-request-fidelity-smoke.mjs`
- `node scripts/http-review-workspace-smoke.mjs`
- `node scripts/http-review-stream-curl-smoke.mjs`
- `node scripts/http-review-oauth-smoke.mjs`

类型检查和 374 项契约测试通过。额外复跑原有的文件夹鉴权继承、查询 API Key、Postman 环境导入导出，以及带引号、反斜杠和文件附件的 multipart JSON 复制 cURL 验收。multipart 服务只收到一次请求，JSON、文件名与文件 SHA-256 均匹配。
