# 运维与 Compose 修复验收

2026-11-27 在 Mac 上启动 Electron 打包版，使用隔离的工作台配置、测试 SSH 密钥和一次性 Docker 项目。每次运行结束后移除本次测试的容器和临时配置。

| 场景 | 实测结果 |
| --- | --- |
| Cron 时区未知 | 将亚洲台北时区文件复制到远端 `/etc/localtime`，使工作台无法反查时区名。分钟 90 时保存按钮禁用，改为带首尾空格的 `3 2 * * *` 后，预览提示时区未知，可保存。独立的 `crontab -l` 读回正确任务。[截图](cron-unknown-zone.png) |
| 自动重启中的系统服务 | 真实 systemd 服务启动即退出，停在 `activating · auto-restart`。点击「停止」并确认后，主机上的 `systemctl show` 返回 `inactive`。[截图](systemd-restart.png) |
| 部分挂载点读取失败 | 在远端让 df 同时读取根挂载点和不存在的路径。df 返回退出码 1，面板保留根挂载点的容量和可用空间，同时提示部分结果缺失。[截图](disk-partial.png) |
| 监听地址带网卡名 | 用固定 ss 输出提供 `127.0.0.53%lo` 和 `[fe80::53%lo]` 两种地址，经过打包版 SSH 工具栏的「转发到本机」，两次填入的远端目标分别为 `127.0.0.53` 和 `fe80::53%lo`。实际开启转发后，两个 HTTP 服务各自返回 `remote-scope-check` 和 `ipv6-scope-check`。[截图](tunnel-ipv6.png) |
| 交互提示跨行 | 通过实际 SSH PTY 的列数，把 `Ready ` 后的空格放在最后一列，让 `to continue?` 折到下一行。面板完整显示 `Ready to continue?`，鼠标选择「否」后 shell 正常返回。再将中文全角字放在必须折行的位置，标题为 `A确认?`，没有多出的空格。[截图](wrapped-prompt.png) |
| Compose 混合退出状态与草稿错误 | 创建两个 migration 副本，让其各自以 0 和 1 退出，api 尚未启动。面板指出具体失败副本和退出码 1。将端口改成 99999，再修改有效镜像标签，保存仍禁用并显示端口范围，纠正端口后恢复可保存。[截图](compose-invalid.png) |
| Compose 挂载目录 | 在 Compose 配置中写入 `/data/`，打开 api，仅出现一张 `/data` 表，配置与实际记录均显示内存挂载、读写。[截图](compose-mount.png) |
| Nginx 私有 CA 证书签发和续期 | 使用普通 SSH 用户 tester，将 sudo 的 secure_path 限制在系统目录，将已安装的 Certbot 移到 `/usr/local/bin/certbot`。在工作台完成 HTTP-01 签发、HTTPS 绑定和续期。私有 CA 轮换后，通过 HTTPS 直接读取的证书指纹和新证书一致。[申请](acme-request.png) · [实际提供的证书](acme-served.png) |

固定的 ss 行仅用于产生网卡后缀这一输入。IPv6 地址在测试容器自己的 lo 上配置，两个 HTTP 响应均通过真实 OpenSSH 隧道读取。证书测试只使用本地 Pebble CA，未调用公网证书签发服务。

复测入口为 `node scripts/terminal-ops-review-smoke.mjs`、`node scripts/terminal-ops-review-smoke.mjs --systemd` 和 `node scripts/terminal-compose-graph-smoke.mjs --ops-review`。证书场景运行 `node scripts/terminal-nginx-acme-smoke.mjs --sudo-path`，通过 `REI_TEST_PEBBLE_BIN` 指定相应 Linux 架构的 Pebble，通过 `REI_TEST_SCREENSHOTS` 指定截图目录。
