# 公共查询参数逐级继承验收

在 macOS arm64 打包版使用独立配置，建立「项目 → 业务 → 订单 → 查订单」。本机和 QA 环境分别指向两个本地 HTTP 服务。下面的参数值均从服务端实际收到的 URL 读取。

| 操作 | 服务端结果 |
| --- | --- |
| 配置项目、父目录、子目录和接口，保存草稿 | 收到 0 次请求 |
| 在 QA 发送查订单 | 项目的 `tenant={{tenantId}}` 解析为 `qa-tenant`，子目录的 `scope=child` 和接口的 `locale=en-US` 生效 |
| 在接口停用 tenant，保存并重开工作台 | 查订单不带 tenant，同级接口仍发送所选环境的 tenant |
| 在本机依次发送同级接口、父接口和根接口 | scope 依次为 child、parent、project。前两者使用父目录的 zh-CN，根接口使用项目的 ja-JP |
| 在查订单恢复 tenant 和 locale 的继承 | 再次发送得到 qa-tenant 和 zh-CN |
| 在父目录停用 tenant，再在子目录启用并改值 | 父接口省略 tenant，子目录里的两个接口都发送 child-tenant |
| 在子目录添加两个同名 tag | 同级接口按顺序收到 one、two。查订单有自己的两个 tag，按顺序收到 beta、stable |

复制 cURL 使用当前草稿和环境；导出的 Postman Collection 使用已保存接口的设置，保留环境变量引用。打开另一项目后，公共参数设置为空。两台服务在整个场景合计收到 9 次请求，分别对应 9 次点击发送。

类型检查、374 项契约测试通过。另用打包版回归了文件夹请求头继承和查询参数 API Key 鉴权。

[打包版验收脚本](../../scripts/http-query-inheritance-smoke.mjs) · [子文件夹设置截图](assets/http-query-inheritance/folder.png) · [接口参数截图](assets/http-query-inheritance/request.png)
