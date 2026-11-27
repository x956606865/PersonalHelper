# API 环境代理分栏验收

在 macOS arm64 打包版使用独立配置运行 `node scripts/http-environment-proxy-smoke.mjs`。

- 未配置代理的环境打开时显示「直连」，IP 预填 `127.0.0.1`。选择 HTTP 后可以直接填写端口。
- 已保存的 `https://proxy.example.test:8443` 正确回显为 HTTPS、主机名和端口。改回直连并保存后，环境中的代理地址已清除。
- 填入端口 `65536` 或在主机名里输入路径，保存时显示对应的错误。改正后保存，退出重开，三个字段与原设置一致。
- 请求预览未产生网络流量。实际发送时，本机环境直连一次，QA 经测试代理转发一次。另一次 HTTPS 请求成功建立 CONNECT 隧道。关闭代理后重试，界面提示连接失败，目标服务的请求次数没有增加。

[代理设置](assets/http-environment-proxy-fields/settings.png) · [请求预览](assets/http-environment-proxy-fields/preview.png) · [代理断开](assets/http-environment-proxy-fields/unavailable.png)
