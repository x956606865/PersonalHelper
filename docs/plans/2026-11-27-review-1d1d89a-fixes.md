# 11 月 27 日代码审查修复验收

对应[审查报告](2026-11-27-code-review-after-1d1d89a.md)。用 macOS arm64 打包版、隔离的工作台配置、测试凭据和临时 Git 仓库验收。SSH 场景使用本机 Docker 的一次性主机。

| 场景 | 核对结果 |
| --- | --- |
| API 环境凭据（R-06） | 给普通名称 `account` 设置测试值，旧数据含 `secret: false`，项目鉴权引用它。打开接口模块后核对存储标记变为保密，值仍可用于鉴权；移除鉴权绑定并重开，把同一变量用在普通查询参数中，剪贴板 cURL 引用 `ACCOUNT`，不含测试值。 |
| Git（R-04） | 两笔 cherry-pick 中第一笔成功，第二笔会覆盖未提交的文件。工作台提示被本地改动阻止，本地草稿及第一笔提交均保留。刷新后仍能看到进行中的操作，没有建议跳过。另测了不相交改动下的切分支、pull、cherry-pick 和 push。[暂停提示](assets/review-1d1d89a-fixes/cherry-pick-paused.png) |
| Compose（R-03） | 通过 SSH 预演含三个服务的项目，预览只列出 API 容器。取消产生零次写操作，确认后仅 API 容器被替换。解析器另测了缺少 text 的镜像进度和工作中容器、重启事件、警告、错误及缺少动作的最终容器事件。[预演](assets/review-1d1d89a-fixes/preview.png) |
| RSS（R-01、R-02、R-11） | RSS 条目先放 Atom 自链接，仍可打开原文；Atom 的外链正文为空时显示 XHTML 摘要，段落保留，样式文字被过滤。不支持的编码有中文提示，正常退出后可离线重开。阅读详情时由独立的 IPC 调用删除当前源，变更通知触发视图返回全部文章，显示其余 3 条。[摘要页面](assets/review-1d1d89a-fixes/atom-summary.png) |
| API 导入（R-09） | Apifox 的 QA 基址带末尾斜杠，导入、重开后发送，服务端收到一次 `/qa/orders`。同一次 Hoppscotch 导入中，空环境被保留，`0` 和 `false` 没有被初始值替换。 |
| 请求树与提示（R-07、R-08） | 搜索同名示例后，用对应行的右键与省略号打开，操作及位置一致。挂起右键后点搜索框没有再弹旧菜单。用同一图标模拟在右边缘先显示短提示，再恢复长提示，宽度与初次显示一致。[搜索示例](assets/review-1d1d89a-fixes/search-example.png) · [悬停提示](assets/review-1d1d89a-fixes/hover.png) |
| SSH 运维（R-05） | 两台 SSH 主机用相同参数执行。失败主机单独重试，正常主机的 PID 和启动次数不变。同一端点的两个已保存配置可分别选择。原窗格等待 shell 上报目录时，仅勾选已就绪的 B 并执行，B 的日志持续输出，A 的启动次数保持一次。[目标核对](assets/review-1d1d89a-fixes/selected-ready.png) |
| SSH 续传（R-10） | QA 下载中断时，另一台继续。重连前移走原先造成同名冲突的本地文件，批量继续仍只传中断项，冲突项保留在待处理列表。单独点该项重试才写入；已完成文件的 inode、修改时间未变，两个主机的大文件哈希匹配。[冲突待处理](assets/review-1d1d89a-fixes/awaiting-conflict.png) |

类型检查、384 项契约测试和 10 项 Git / Docker 定向测试通过。从打包的 app.asar 提取并逐字节核对了 xmldom、parse5 和 entities 的许可证。

**验证边界**：RSS 删除测试通过真实 IPC 和变更通知模拟另一操作方；未单独启动两个可见的工作台主窗口。右键取消测试在打包版中模拟了按住与下一次点击，未使用物理鼠标跨窗口拖动。RSS 跨网段重定向策略及传输历史容量上限按审查结论暂缓。

## 复测入口

用 `npm run package` 打包后，从仓库根目录运行下列脚本。`REI_TEST_SCREENSHOTS` 可指定截图输出目录。

```sh
node scripts/git-local-changes-smoke.mjs
node scripts/rss-reader-smoke.mjs
node scripts/http-environment-manager-smoke.mjs
node scripts/http-apifox-environments-smoke.mjs
node scripts/http-library-context-menu-smoke.mjs
node scripts/terminal-action-smoke.mjs --batch
node scripts/terminal-ssh-file-browser-smoke.mjs --reconnect-transfer
node scripts/terminal-ssh-live.mjs http://127.0.0.1:51962/v1 --compose-apply-preview
```
