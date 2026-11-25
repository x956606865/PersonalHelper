# 项目公共请求头与鉴权继承验收

在 macOS arm64 打包版中使用临时配置、测试凭据和本地 HTTP 服务。建立「项目 → 业务 → 订单 → 接口」。从项目选择器旁的设置按钮填写 Bearer 鉴权、`X-Client: workbench` 和 `Accept-Language: en-US`。在订单文件夹覆盖语言为 `zh-CN`，登录接口选择「无需鉴权」。保存并重开，全程此时收到 0 次请求。

| 点击发送 | 服务端实际收到的关键字段 |
| --- | --- |
| 普通接口，本机环境 | 本机的 Bearer、workbench、en-US |
| 查订单，QA 环境 | QA 的 Bearer、workbench、zh-CN，大小写不同的语言头合计一条 |
| 登录 | workbench、zh-CN，Authorization 缺席 |
| 父文件夹改用 API Key 并停用 X-Client，发送查订单 | 仅使用父级的 X-Shop-Key，语言为 zh-CN，Authorization 和 X-Client 缺席 |
| 查订单单独覆盖已停用的 X-Client | 收到 order-ui 和父级的 X-Shop-Key |
| 恢复接口的请求头继承，发送登录 | 保留 zh-CN，Authorization、X-Shop-Key 和 X-Client 均缺席 |
| 父文件夹恢复 X-Client，发送父接口 | workbench、en-US 和父级的 X-Shop-Key |
| 父文件夹的鉴权恢复继承，再发送父接口 | QA 的 Bearer、workbench、en-US，X-Shop-Key 缺席 |
| 切换到独立项目，发送同名普通接口 | Authorization、X-Client 和 X-Shop-Key 均缺席 |

9 次发送对应服务端 9 次请求。复制为 cURL 时 Bearer 使用环境变量引用。导出为 Postman Collection v2.1 后，集合鉴权使用 `{{authValue}}`，登录请求为 `noauth`，导出文件没有测试 Token 明文。

通过 TypeScript 类型检查和 374 项契约测试。原有的文件夹请求头、文件夹鉴权和逐级查询参数打包版脚本也已通过。

[打包版脚本](../../scripts/http-project-policy-smoke.mjs) · [项目鉴权](assets/http-project-policy/project-auth.png) · [文件夹公共请求头](assets/http-project-policy/order-headers.png)
