# 在环境管理中编辑项目默认设置

2026-11-27 在 macOS arm64 打包版使用隔离配置和本机 HTTP 服务验收。构建和 TypeScript 检查通过。

| 打包版脚本 | 核对结果 |
| --- | --- |
| `http-environment-manager-smoke.mjs` | 项目选择器旁的旧设置菜单已移除。由右上角进入管理环境，在项目设置与环境之间切换，验证继续编辑保留草稿、放弃后返回选定环境。另复测环境复制、更名和删除。 |
| `http-project-policy-smoke.mjs` | 在管理环境中保存项目公共请求头和鉴权。9 次显式请求验证不同环境、文件夹和接口覆盖，以及另一个项目的隔离。 |
| `http-query-inheritance-smoke.mjs` | 两个环境共发送 9 次查询，服务端收到预期的项目、文件夹、接口参数和同名参数顺序。切换项目后读取该项目自己的默认参数。 |
| `http-folder-base-url-smoke.mjs` | 从管理环境保存项目服务基址，再配置文件夹和接口覆盖。预览期间无请求，两个 QA 服务各收到一次显式请求。 |

[接口主界面](assets/http-project-settings-workspace/workspace.png) · [环境编辑](assets/http-project-settings-workspace/environment.png) · [项目鉴权](assets/http-project-settings-workspace/project-auth.png)
