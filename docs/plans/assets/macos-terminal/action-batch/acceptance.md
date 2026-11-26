# 同一个运维按钮在多台 SSH 主机运行

在 macOS arm64 打包版和两个独立的 Docker SSH 主机中验收。使用隔离配置和测试密钥。开始时仅打开 ops-a 的窗格，ops-b 已保存到 SSH 主机列表。

1. 从 ops-a 打开「查服务日志」，填写服务名「订单 worker」和最近 7 分钟，切到「选择多台主机」，勾选 ops-b。确认前两台主机均无脚本启动记录。预览中的命令都是 `./service-logs '订单 worker' 7`，ops-a 的工作目录为 `/srv/services`，ops-b 的工作目录改为 `/srv/qa logs`。
2. 点击一次「运行所选主机」。ops-b 缺少脚本，任务显示失败，退出码 127，输出为 `./service-logs: not found`。此时向 ops-a 的日志文件追加一行，原任务收到 `ops-a:after-b-failed`。
3. 在 ops-b 的预览目录补好脚本，点击该主机的「重试此主机」。它显示第 2 次运行并收到 `ops-b:retried`。ops-a 仍是第 1 次运行，收到 `ops-a:after-b-retried`，脚本 PID 前后都是 94，启动记录只有一条。
4. 从两台主机读取脚本记录，实际服务名、分钟数和各自的目录均与预览一致。分别打开任务输出，均只有对应主机的日志。最后从面板停止两项任务。

[执行前预览](preview.png) · [单台失败](failed.png) · [单台重试后](retried.png) · [进程与输出记录](verification.json)

复测命令：

```sh
npm run package
node scripts/terminal-action-smoke.mjs --batch
```
