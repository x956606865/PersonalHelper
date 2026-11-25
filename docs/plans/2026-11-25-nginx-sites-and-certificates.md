# Nginx 静态站点、反向代理与 HTTPS

从本机或已连接的 SSH 窗格打开「终端 → 工具 → Nginx 管理」。站点目录、证书文件和上游地址都相对于面板顶部显示的主机。

- 静态站点填写包含 `index.html` 的绝对目录。单页应用可以开启回退，前端路由返回入口页，缺失的 JS、CSS 等常见资源返回 404。
- 代理 Node 服务时，域名填写对外名称，协议选择 HTTPS，监听端口填写 443，上游填写 `http://127.0.0.1:3000`。证书路径和私钥路径指向该主机上的 PEM 文件。
- 第一次申请证书时，先将域名的 HTTP 站点应用在 80 端口，让域名的 A 记录指向目标主机并开放 TCP 80。打开「证书」，安装 Certbot、填写邮箱、确认服务条款并申请。签发后点「用于此站点」，核对 HTTPS 配置差异再应用。配置保留 HTTP-01 验证路径，其余 HTTP 请求跳转到 HTTPS。
- 「证书」会对目标主机上的 TLS 端口发起带域名的握手，显示实际签发机构和到期时间。「续期证书」检查该域名的 Certbot 证书，若已配置该证书且实际提供的指纹与新证书不同，会检查配置并重载 Nginx。面板提供手动续期，本次没有创建定时任务。

## 复测

使用临时的工作台配置、SSH 密钥和 Docker 主机。ACME 使用私有 Pebble CA，HTTP-01 校验由 Pebble 实际访问 Nginx 完成。公开 CA 的 DNS 验证和生产额度不参与测试。

证书流程可用 `node scripts/terminal-nginx-acme-smoke.mjs /path/to/pebble` 复测。参数是与 Docker 主机 CPU 架构匹配的 Linux Pebble 二进制，本次使用 v2.10.3。默认 SSH 镜像为 `reipanel-ssh-draft-smoke:local`。主机需要可访问 Alpine 软件源，以便在面板内实装 Certbot。

### 打包版站点验收

在 macOS arm64 打包版连续连接两台一次性 SSH 主机，均创建 `app.test`。预览时站点文件尚未落盘。应用后分别访问 `/users/42` 和 `/bundle.js`，两台主机返回各自的首页与 JS，`/missing.js` 均返回 404。

只将 B 修改为 HTTPS 反向代理。对 `https://app.test/health?item=42` 做完整证书校验，收到 `NODE-B /health?item=42` 和 200；面板握手证书的签发者为 Fixture-B。替换成不匹配的私钥，`nginx -t` 拒绝配置，原文件 SHA-256 及 HTTPS 响应均保持原值。A 的配置 SHA-256 未变，仍提供原静态内容。

[静态站点配置](assets/macos-terminal/nginx-https/static-site.png) · [HTTPS 请求](assets/macos-terminal/nginx-https/https-upstream.png) · [实际握手证书](assets/macos-terminal/nginx-https/served-certificate.png) · [错误私钥回滚](assets/macos-terminal/nginx-https/certificate-rollback.png)

### 打包版证书申请与续期

复用同一个工作台窗口连接第三台 SSH 主机。在面板安装 Certbot 5.6.0，填写邮箱；勾选服务条款前「申请证书」不可用。Pebble 实际请求 HTTP-01 验证文件并收到 200。点击「用于此站点」后监听端口变为 443，预览并应用后，通过受信任的测试根证书访问 HTTPS 收到 `ACME FIXTURE`。

第一次点击「续期证书」，未到期证书的磁盘与握手指纹都保持原值。随后仅在测试主机让 Certbot 强制进入换证流程，从面板再次续期。实际握手的 SHA-256 指纹由 `8A:51:94:F0…FB:8E` 变为 `4B:0B:48:8B…BB:17`，与磁盘新证书一致，站点继续返回相同正文。[申请证书](assets/macos-terminal/nginx-https/acme-request.png) · [握手证书与 Certbot 证书](assets/macos-terminal/nginx-https/acme-served.png)

组合复测使用 `REI_TEST_PEBBLE_BIN=/path/to/pebble node scripts/terminal-nginx-https-smoke.mjs`，两套场景均以退出码 0 结束。另通过独立 SSH 后端复测签发和轮换；项目类型检查、macOS arm64 打包和 374 项契约测试均通过。

另用固定测试数据在无头 Chromium 中复核 460 像素窄窗，长域名、签发机构和证书路径在详情中可读。[窄窗站点](assets/macos-terminal/nginx-https/headless-460-static.png) · [窄窗证书](assets/macos-terminal/nginx-https/headless-460-certificates.png)
