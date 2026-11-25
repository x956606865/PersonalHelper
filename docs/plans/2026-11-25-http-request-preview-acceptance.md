# 发送前预览请求

在 macOS arm64 打包版中，使用临时工作台配置和两个回环 HTTP 服务分别模拟本机、QA。项目配置 Bearer 引用、公共查询参数和请求头。订单文件夹覆盖语言并停用一个查询参数。测试通过界面打开预览，并在最后一次发送时同时核对服务端记录和工作台「实际请求」。

| 场景 | 核对结果 |
| --- | --- |
| 在本机和 QA 依次预览订单 | 显示各自的目标端口。QA 地址是 /orders/42，两个 tag 保持 paid、sent 的顺序，其后为项目的 page=1。片段和停用的参数均未进入地址。 |
| 请求头与正文 | 语言 zh-CN 来自订单文件夹，X-Client 和 Bearer 来自项目，Content-Type 来自接口。Authorization 显示 Bearer 及变量引用。JSON 中的地区解析为华东。 |
| 登录、查询参数 API Key、OAuth | 登录显示无需鉴权，无 Authorization，正文中的密码遮罩。查询参数中的 API Key 只显示变量名。预览 OAuth 请求后授权端点调用次数仍为零。 |
| 编辑未保存的表单草稿 | 预览显示刚改的路径和逐级继承的参数。动态 GUID 保留占位符。URL 编码表单保留两个 tag 的次序，密码遮罩。返回编辑后草稿保留。 |
| multipart 表单 | 文本字段按环境解析，密码遮罩，停用字段被排除。 |
| 发送与回查 | 以上预览后两个服务收到的请求均为 0，历史为空。随后点击一次发送，QA 收到 1 次，本机 0 次。方法、地址、正文、语言、X-Client 和鉴权都与预览对应。工作台「实际请求」可核对同一地址、字段和正文。 |
| 环境 Cookie | QA 服务随响应设置会话 Cookie。再次打开预览后显示遮罩的 Cookie，来源为环境 Cookie，QA 计数仍为 1。 |

动态变量在发送时取值。OAuth 访问令牌、multipart boundary 和传输层自动添加的头以发送后的实际请求为准。

[打包版验收脚本](../../scripts/http-request-preview-smoke.mjs) · [订单预览](assets/http-request-preview/orders.png) · [登录预览](assets/http-request-preview/login.png)
