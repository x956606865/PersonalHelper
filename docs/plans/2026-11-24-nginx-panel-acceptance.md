# Nginx 管理面板验收

入口为「终端 → 工具 → Nginx 管理」，可固定到工具栏。打开面板时绑定当前本机或 SSH 窗格。面板检测版本、主进程和配置入口，缺少 Nginx 时显示目标主机将执行的安装命令。需要 sudo 密码时使用面板内的终端。

站点使用标准 `http` 包含目录中的独立文件。用户填写域名、监听端口与上游地址，预览差异后点「检查并应用」。已停止的实例会启动，运行中的实例会重载。遇到多个主进程、无法确定活动配置或缺少可用站点目录时，面板显示原因。首版管理由面板创建的反向代理站点。

## 打包版复测

在 macOS arm64 运行打包版，用临时配置、SSH 密钥及一次性 Alpine Docker 主机测试。远端使用真实 Nginx 软件包；两个上游都返回 `REMOTE`，通过响应头区分实际命中的端口。

| 操作 | 核对方法 |
|---|---|
| 安装与首次应用 | 从没有 Nginx 的主机开始，点击安装后自动重新检测。预览时检查目标文件尚不存在，应用后从独立 HTTP 客户端访问 `payments.test:8087`，核对状态 200、正文及上游端口。 |
| 查看与重载 | 从面板发起 GET，在访问日志找到指定路径，制造一次 502 并核对站点错误日志。把上游从 9342 改为 9343，再发请求核对响应头已切换。 |
| 配置错误 | 使用无法解析的上游地址，核对 `nginx -t` 报告站点文件与行号。比较失败前后的配置 SHA-256，重新请求旧站点。 |
| 监听端口冲突 | 指定已被另一个服务占用的端口。即使语法检查通过，也需要确认 master 已启动新 worker。核对失败提示、原配置字节和原站点响应。 |
| 主机隔离 | SSH 操作结束后打开本机面板，核对主机名、站点列表、Mac 配置文件和原终端草稿。 |

两次运行均通过。Alpine 上安装了 Nginx 1.30.7。面板测试请求分别耗时 96 ms（root）和 90 ms（普通 SSH 用户）。两种账号都验证了上游从 9342 切到 9343，错误日志记录了 502，错误配置定位到 `/etc/nginx/http.d/reipanel-payments.test.conf:9`。回滚后的站点配置 SHA-256 与修改前一致，旧地址继续返回 200 和 `REMOTE`。普通用户通过面板终端完成每次所需的 sudo 授权。两次运行均核对了 Mac 面板、配置及原窗格草稿。

复测命令为 `node scripts/terminal-nginx-smoke.mjs`，普通 SSH 账号输入 sudo 密码的场景使用 `--sudo`。测试使用本地镜像 `reipanel-ssh-draft-smoke:local`，也可以通过 `REI_TEST_SSH_IMAGE` 指定兼容的镜像。Alpine 软件源不可达时，`REI_TEST_APK_REPOSITORY` 可指向包含签名索引及软件包的本地镜像目录，`REI_TEST_SUDO_APK` 可指定测试用 sudo 包。

[安装](assets/macos-terminal/nginx/install.png) · [预览](assets/macos-terminal/nginx/preview.png) · [sudo](assets/macos-terminal/nginx/sudo-apply.png) · [测试请求](assets/macos-terminal/nginx/request.png) · [错误日志](assets/macos-terminal/nginx/error-log.png) · [配置校验失败](assets/macos-terminal/nginx/failed-validation.png)

## 其他验证

另用真实 Nginx 进程验证了重载期间中断后，旧端口恢复响应、新端口关闭且配置字节一致。Debian Nginx 1.27.4 的 HTTPS 上游配置可通过系统 CA 和 `nginx -t` 校验。Mac 上实测了只读检测；Homebrew 安装和运行 systemd 的主机启动 nginx.service 两条路径未实测。

PM2 使用同一个安装终端的打包版安装、重启和停止场景通过。类型检查、打包和 374 项契约测试通过。全量核心测试 401 项中通过 400 项，剩余的旧项目迁移断言仍按旧字段集合比较，已在改动前的提交 `a6608ad` 独立复现。
