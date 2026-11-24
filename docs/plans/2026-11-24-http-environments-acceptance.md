# 接口环境切换验收

macOS arm64 打包版使用独立工作台配置，两个回环 HTTP 服务各自监听系统分配的端口，使用不同的临时 Bearer Token。服务端记录每次请求的 Host、路径和 Authorization。验收脚本在内存中比对原值，截图仅显示遮罩。

| 操作 | 本机 / QA 收到的次数 | 核对结果 |
| --- | --- | --- |
| 导入并保存健康检查模板 | 0 / 0 | URL 保留 `{{baseUrl}}/health?service={{service}}`，认证头保留 `Bearer {{token}}`。 |
| 选择本机，手动发送 | 1 / 0 | 预览主机和端口与服务端收到的 Host 一致，收到本机 Token；带中文、空格和 & 的查询变量保留为一个参数。 |
| 新建 QA，Token 留空 | 1 / 0 | 目标已变为 QA 端口，提示缺少 token，发送按钮禁用。 |
| 补上 QA Token，往返切换环境，再手动发送 | 1 / 1 | 切换期间计数不变，QA 服务只收到自己的 Token 并返回 200。编辑框和回显正文中的 Token 均已遮罩。 |
| 退出重开，再打开已保存请求 | 1 / 1 | 恢复所选 QA 环境及其目标端口，切回本机仍是原端口。请求文件中保存的是变量模板。 |

环境值单独保存在当前工作台的本地环境文件内，文件权限实测为 0600。Token 采用文件权限保护和界面遮罩，磁盘内容为明文。

类型检查、打包、环境验收及原有 cURL 导入和手动重发回归均通过。

```sh
npm run typecheck
npm run package
node scripts/http-environment-smoke.mjs
REI_TEST_SCREENSHOTS=/private/tmp/rei-http-client-regression node scripts/http-client-smoke.mjs
```

[QA 发送结果](assets/http-environments/qa.png) · [编辑环境](assets/http-environments/edit.png)
