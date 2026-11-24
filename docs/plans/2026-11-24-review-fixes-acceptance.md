# 11 月 23–24 日审查修复验收

在 macOS arm64 打包版使用临时配置。数据库和远端终端使用独立测试服务。联网搜索和生图使用测试凭据与可核对请求次数的服务替身。

| 场景 | 核对结果 |
| --- | --- |
| SQL 草稿中间补全 | 未闭合表名之后有 `WHERE "status"` 或第二条 SQL 时，两段原文都保留。光标位于带空格的完整表名中间时也能正确替换。本机与 SSH 同名库各自显示自己的列。 |
| 预计执行计划 | 主编辑器识别 `$1`，填写样例后显示扫描方式和预计行数。读取计划前后，目标语句在本机和远端的执行次数都为零。 |
| 数据库兼容性和结果大小 | 混合大小写角色可读取自己的耗时排行；编辑连接地址后仍可找回 SQL 标签和常用 SQL。预览只返回完整行，单格上限 1 MiB、合计 4 MiB；完整 CSV 导出保留了测试中的 40 万个中文字。 |
| SSH 连接与上传 | 在原连接补填丢失的密码后可重新登录；密码、私钥和证书连接通过。自定义本机 SSH 文件首次授权显示用途和路径。文件选择和 Finder 拖入均可上传，核对了远端文件内容和原窗格草稿。 |
| 停止任务和 PM2 | 核对了目标端进程组。容器任务忽略中断和终止信号后仍可停止，控制连接丢失时报告未确认。PM2 服务表单内按 ⌘T、⌘D、⌘W 后标签、窗格和表单仍在；停止远端同名服务后本机仍响应。 |
| Agent 搜索与澄清 | 连续 13 次公开资料查询通过；跨轮搜索已读文件名、源码片段时显示确认，拒绝后发送次数为零。模型同时提问并请求执行命令时，两项工具均收到反馈，单独澄清、选择目标并批准后安装一次。 |
| 贴纸 | 打包版验证 URL、Base64、透明背景、取消及重开预览。独立传输测试验证跨域公开地址、内网解析拦截和超限流取消。 |

主要复测入口包括 `database-postgres-smoke.mjs` 的 `--completion`、`--explain`、`--sql`，以及 `ai-web-search-smoke.mjs`、`terminal-agent-clarification-smoke.mjs`、`terminal-ssh-profiles-smoke.mjs`、`pinboard-generate-sticker-smoke.mjs` 和 `sticker-image-response-check.mjs`。类型检查、macOS 打包和 `git diff --check` 通过。

预览字节限制作用于驱动接收数据之后，单个超大字段仍会先到达 PostgreSQL 驱动。跨域公开图片按已校验的 IP 直连，必须经过系统代理才能访问的 CDN 尚未验证。

[参数化执行计划](assets/database-postgres/review/parameter-plan.png) · [SSH 文件授权](assets/macos-terminal/review/ssh-file-consent.png) · [容器停止结果](assets/macos-terminal/container-background/stopped.png) · [跨轮搜索确认](assets/macos-terminal/review/previous-file-search.png)
