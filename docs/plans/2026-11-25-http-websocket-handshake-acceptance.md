# WebSocket 握手头与子协议验收

2026-11-25，macOS arm64 打包版。两个回环 WebSocket 服务分别模拟本机和 QA，各自校验租户头、Bearer 凭据及子协议。测试使用隔离配置。

| 操作 | 实测结果 |
| --- | --- |
| 从旧格式的已保存请求打开握手设置 | 能编辑子协议、覆盖文件夹的 X-Scope、停用项目的 X-Paused。重复子协议会禁用连接。 |
| 保存、关闭标签、退出工作台，再从请求库打开 | 两个候选协议的顺序、接口覆盖和停用项都保留。 |
| 切换环境并预览握手 | 本机显示 local-team，QA 显示 qa-team。Bearer 值显示为圆点。预览时该环境的服务端握手次数为零。 |
| 分别点击连接 | 每个服务端各收到一次 /events 握手。X-Client 取项目值，X-Tenant-ID 取文件夹配置并按当前环境展开，X-Scope 取接口值，每个头均只出现一次。两端均未收到 X-Paused。 |
| 协商、发送 ping | 两端均先收到 events.v2、再收到 events.v1。服务端选择第二项，界面显示 events.v1。两端各收到一次 ping，原标签显示对应的回显。 |

运行 `npm run typecheck`、`npm run package`、`node scripts/http-websocket-handshake-smoke.mjs` 均通过。同一打包版通过原有 WebSocket 收发、环境鉴权和代理验收脚本。

[握手设置](assets/http-websocket-handshake/settings.png) · [QA 握手预览](assets/http-websocket-handshake/preview.png) · [协商结果和回显](assets/http-websocket-handshake/negotiated.png)
