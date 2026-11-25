# API 调试工作区与 OpenAPI 打包版验收

2026-11-25，在 macOS arm64 的 Rei 工作台 0.0.19 打包版中验收。使用临时配置、随机生成的测试凭据和监听在回环地址的服务。主脚本先从界面导入订单文档，记录服务器实际收到的请求，再用第二份全新配置复验导出的文件。[验收脚本](../../scripts/http-openapi-workspace-smoke.mjs)

## 工作区

| 场景 | 实测结果 |
| --- | --- |
| 查找并编辑请求 | 宽窗口左侧显示可收起的项目请求库，选中的请求、打开的标签和 HTTP 方法各有标记。方法、地址和发送在同一行。环境、示例和目标主机在地址下方。 |
| 窄窗口与键盘 | 把窗口内容区调到 960 × 680，工作区自动收起请求库。用 Enter 打开请求库并切换标签，原 JSON 草稿保留。实测工作区没有横向溢出。 |
| 请求设置与文档 | 键盘打开请求设置，把超时改到 12 秒，Esc 关闭。文档弹框中从最后一个按钮按 Tab 回到关闭按钮，Shift+Tab 返回末尾。 |
| 响应与历史 | 响应卡片显示状态码、耗时和大小。展开历史后先看到响应正文，再按需展开传输详情。单独验收核对了响应大小、耗时、超时与取消状态。 |
| 实时连接 | SSE 只连接一次，切换请求标签后收到的三条事件仍按序显示，停止后仍可查看。WebSocket 在 QA 环境完成订阅，面板显示连接状态、发送和接收的消息。 |
| 动效与主题 | 标签、表单切换和弹层使用短过渡。模拟系统深色和减少动态效果后，核对编辑区计算样式的动画为 none，JSON 仍按语法着色。 |

[请求编辑器](assets/http-openapi-workspace/upload.png) · [窄窗口深色](assets/http-openapi-workspace/compact-dark.png) · [历史详情](assets/http-openapi-workspace/history.png) · [SSE](assets/http-openapi-workspace/sse.png) · [WebSocket](assets/http-openapi-workspace/websocket-connected.png)

## 从文档到实际请求

| 操作 | 服务端或客户端核对结果 |
| --- | --- |
| 导入 OpenAPI 3.1 JSON | 预览三个接口，取文档定义生成草稿。浏览文档、切服务器、选文件和配置鉴权期间，业务请求数为零。 |
| 上传订单附件 | 切换到第二个服务器，保留已选文件。收到一次 POST 到 /qa/orders/42/files，两个 tag 顺序为 a、b，查询 API Key 仅出现一次，Cookie 是 lang=zh，请求头 X-Client 是 qa。中文备注、两个同名 files 字段、文件名及两个文件的 SHA-256 均匹配。 |
| 切二进制正文与鉴权 | 从同一接口选 application/octet-stream，改选 Bearer。服务端收到的二进制字节及 Authorization 值与测试夹具相符。 |
| 生成 JSON 与编码表单 | 在含 allOf 和嵌套 oneOf 的结构中选「配送」，服务端收到 SKU-42 和台北。另一个接口从字段枚举选 closed，服务端收到 status=closed。两条都显式点发送，各一次。 |
| 查看响应定义 | 在上传接口选择状态码 200，查看响应头和 Receipt 引用，核对 received 的类型、必填标记及字段描述。 |
| 导出与重新导入 | 原生保存对话框的目标路径由测试指定，文件由打包应用写出。文件含三个路径、原响应定义和变量引用，搜索测试 Token 未命中。原配置重导显示零条待导入，全新配置导回三个接口，上传字段仍是文件。 |
| 多文件 Swagger 2 | 同时选择 JSON 主文档与子目录的 YAML 文件，按真实相对路径解析，顺着两层引用读到「单据名称」，文件上传字段可见。整个主脚本的业务请求总数为四。 |

[导入预览](assets/http-openapi-workspace/import.png) · [响应字段与引用](assets/http-openapi-workspace/documentation.png)

## 支持范围

- 可从文件、文本或文档 URL 导入。拆分在多个本地文件中的引用可在文件选择器里与主文件一起选择。通过 URL 导入时仅获取所选文档，外部引用需要提供对应文件或先合并文档。
- 请求支持路径、查询、请求头和 Cookie 参数，以及 JSON、URL 编码表单、multipart 和原始二进制。JSON 生成器支持常用对象组合和可选分支，递归或无法生成的结构可以手动填写。
- 可从定义选用 Basic、Bearer、请求头或查询 API Key、OAuth 2 客户端凭据。组合鉴权、OIDC 及交互式授权流程需手动配置。
- 导出范围为当前项目中已导入的同一来源接口及其引用定义。导出保留文档自带的示例，环境变量的运行时值和临时编辑的草稿不写入。回调与 webhook 需要自行提供接收端。

## 回归结果

类型检查、macOS arm64 打包及全部 374 项契约测试通过。除上面的综合验收外，另跑通了 21 个现有打包版脚本，覆盖项目隔离、环境与 Cookie、请求库、请求标签及恢复、示例、多格式导入、OpenAPI 更新与字段生成、鉴权与 cURL、文件上传、JSON 响应、传输详情、重定向、超时、SSE 和 WebSocket。
