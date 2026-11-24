# 数据库连接串导入和 SSH 凭据副本验收

环境为 macOS arm64 打包版、隔离工作台配置和 Docker。数据库使用 PostgreSQL 17，跳板只允许转发到容器网络内的数据库。所有密码、SSH 私钥和签发证书均为测试生成的临时凭据。

| 场景 | 实测结果 |
| --- | --- |
| PostgreSQL 直连 | 新建表单接收 `postgres://` 粘贴事件，填入主机、端口、账号、库名，正确解码含中文及 `@:/` 的密码，保留已输入的连接名。测试通过，读到 LOCAL。 |
| Prisma 连接串 | 在 SSH 模式粘贴整行 `DATABASE_URL="postgresql://…/inventory?schema=ops&sslmode=disable"`，保留跳板，清空原始链接，密码保持遮罩。代理地址会显示直连提示。 |
| 数据库隧道重连 | 保存时从外部路径复制私钥，移走原件，再退出重开。数据库隧道重新认证，查询未限定 Schema 的 `"Service checks"` 返回 REMOTE，`current_schema()` 返回 ops。 |
| SSH 终端证书登录 | 比对托管的私钥和 OpenSSH 用户证书与原文件字节一致，目录权限为 0700，文件为 0600。移走两个原件，退出重开后，终端登录取得 tester 身份，服务端日志确认使用 CA 签发的证书。 |

## 复验

```sh
npm run typecheck
npm run package
node scripts/database-postgres-smoke.mjs --connection-import
node scripts/terminal-ssh-profiles-smoke.mjs --managed-keys
```

[新建数据库连接](assets/connection-import/database.png) · [SSH 密钥与证书](assets/connection-import/certificate.png)
