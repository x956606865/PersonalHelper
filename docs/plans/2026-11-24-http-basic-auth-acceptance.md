# HTTP Basic Auth 打包版验收

macOS arm64 打包版使用隔离配置和两个独立的回环服务模拟本机与 QA。两个服务分别校验收到的 Authorization，密码包含中文、冒号；QA 密码还包含空格、单引号和美元符号。服务故意回显测试密码和凭据，便于核对显示与落盘结果。

| 操作 | 结果 |
| --- | --- |
| 在「运维」文件夹配置 Basic Auth，在「运维 / 巡检」打开「服务状态」 | 子请求显示继承来源。切换本机与 QA 后分别点发送，两边各收到一次使用各自账号的 GET /status，均返回 200。复制 cURL 没有发送请求。 |
| 打开 QA 历史和实际请求 | Authorization 显示为 Basic ••••。响应界面、三条历史详情及退出后的历史 SQLite 文件均未检出测试密码或对应的 Base64 值。从历史在新标签编辑能恢复用户名和密码变量名。 |
| 在原请求覆盖文件夹鉴权，设置巡检专用账号 | 指向不存在的密码变量或用户名含冒号时禁用发送。修正后退出重开，草稿仍选中专用账号。手动发送 /override，只有 QA 收到一次并返回 200。 |
| 切回继承，在 QA 将路径改成 /curl，复制并运行 cURL | 导出的命令通过 --user 引用两个 shell 环境变量。使用测试凭据在 zsh 运行后，QA 收到一次独立的 /curl 请求并验证通过。 |

验收脚本在 Electron 的剪贴板写入入口捕获生成的 cURL，保留系统剪贴板。运行 `npm run typecheck`、`npm run package`、`node scripts/http-basic-auth-smoke.mjs`。

[文件夹配置](assets/http-basic-auth/folder.png) · [QA 历史](assets/http-basic-auth/history.png)
