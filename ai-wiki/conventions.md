# 约定

## 业务约束

- 需求编号写在 `docs/modules/*.md`（如 PROJECT-R31），代码注释引用编号说明出处。新增行为先补需求条目。
- PLATFORM-R9：关闭主窗口即发起应用退出，不做后台常驻。新增的辅助窗口不能改变这一点。
- 数据库 schema 变更与迁移只能由用户执行；能不用迁移的本地偏好，存 `userData` 下的配置文件。

## 编码规范

- 跨进程接口：`contracts/<name>.ts`（zod schema + 类型）+ `contracts/<name>-wire.ts`（通道、操作名、校验）+ `client/<name>-client.ts` + preload 组装 + 主进程 `ipcMain.handle`。
- 主进程每个 handler 先调用 `verifySender(event, args, n)`。
- 返回值统一用 `Result<T>`（`contracts/result.ts`），错误带 `code`、`writeOutcome`、`message`（中文）。
- 渲染端不传入任意本机路径；目录选择走原生对话框和一次性 selection token（见 `main/project-directory-host.ts`）。
- 代码注释、标识符用英文；面向用户的文案用中文。
- 本项目已常驻授权编译、打包与 E2E 测试：每次开发必须执行针对性的 E2E 测试并生成、检视真实界面截图，确认无排版或单边色条等 UI 问题（见根目录 `AGENTS.md`）。

## 常见坑

- 新窗口加载不同的 HTML 或 URL，会被 `verifySender` 拒绝，也收不到广播。
- `windows` Map 同时含主窗口和 dock（角色 `'dock'`）。要找主窗口时用 `mainWindows()`，不要直接取 `windows` 的第一个；`anyWindowVisible` 有意把 dock 计入（PLATFORM-R17）。
- smoke 测试依赖窗口数量与角色（driver / observer），smoke 运行时不要创建额外窗口。
- 只写 `overflow-x: auto` 时，浏览器会把 `overflow-y` 也算成 `auto`。如果子元素有 `swap-in`、`page-in` 这类带 `translateY` 的入场动画，动画期间会多出几像素，闪出一条竖向滚动条。横向滚动的容器要同时写 `overflow-y: hidden`（`.tabs`、`.page-tabs`、`.cal-wrap` 都这样处理）。
- Git 子进程传入具体文件路径时必须开启 `--literal-pathspecs`，避免 `[id].tsx`、`*` 等动态路由文件名被当作 pathspec 通配符误伤同目录文件；在 POSIX 平台（`path.sep === '/'`）解析 Git 路径时只按 `'/'` 切分，不可将合法文件名字符 `\` 视为目录分隔符。
- Git 合并/变基/摘取及常规暂存区的父子路径安全约束：执行 `stage` 与 `unstage` 的全部入口（含 `all: true`、`excludeConflicted: true` 与单路径/多路径列表）必须按父子双向层级 `touchesPathHierarchy` 核对未解决冲突路径，仅跳过冲突耦合项并保留无关普通项可操作；冲突行内明确点击「标记已解决并暂存」传入 `allowConflicted: true`，必须重新核对该路径当前仍处于未合并状态（若已在外部解决并暂存则拒绝旧请求并刷新，防止后续工作区草稿覆盖原暂存结果），且仅允许精确命中的非子模块、非目录冲突文件写入阶段 0；扩展源路径 `oldPath` 仅限重命名（`status === 'R'`），严禁对复制（`status === 'C'`）重置源文件独立暂存版本；无冲突下当所选路径会覆盖未选关联父/子条目的独立暂存版本时必须拒绝并列出关联路径。`GitHost` 在 `stage` 执行时刻同步加载 `localIgnoreStore` 并读取仓库 `core.ignorecase`（按 UTF-8 路径字节匹配 `?` 与 `[...]`、限定 `**` 仅在斜杠边界跨目录，且仅对 ASCII 字母 `A-Z`/`a-z` 做大小写折叠以对齐 Git `wildmatch`）；普通更改行、目录树「暂存目录」及「全部暂存」均传入 `respectLocalIgnore: true`（展开「已本地忽略」分组单项暂存不传），批量或父级暂存前核对候选路径是否会因目录替换文件而连带在索引中删除已本地忽略的受跟踪子/父项；对路径列表暂存时，若原跟踪文件变为目录则拆分为 `git rm --cached -q`（同批兼有 `rm --cached` 与 `add -A` 时排他获取 `.git/index.lock` 在临时 `GIT_INDEX_FILE` 上执行，并在 `rename(lockPath, indexPath)` 成功后停止清理 `lockPath`），若原未跟踪文件变为非子模块目录则直接拒绝暂存。推送统一显式限定当前分支与其上游 `HEAD:<mergeRef>` 并附带 `--no-follow-tags`。
- Git 字节、工作树写入、合并草稿与非目标边界约束：所有 UTF-8 解码统一使用 `new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })`（反向补丁保留首字符 `\uFEFF`）；工作树局部按块/按行放弃（`target: 'discard'`）及合并正文写回（`resolveConflict` `content`）经 `writeWorktreeFileAtomically` 原子替换目标（保护硬链接备份与 `EFBIG` 失败现场，macOS 下局部放弃通过 `/bin/cp -p` 克隆同目录临时 inode 尽力保留现有文件属性，新建/恢复已删除文件遵循进程 `umask`）；**整文件检出/还原（`discard` 整文件）与子模块切换/移除明确对齐原生 Git 对象模型语义（GIT-R37 非目标边界），不额外托管或扫描 Git 对象模型之外的 OS 专属附属数据流（如 macOS Resource Fork `..namedfork/rsrc`、整文件 Finder `xattr` 或自定义 ACL）**。恢复已删除文件须在 64 MiB 上限内完整取得 `git cat-file --filters :0:<path>` 的成功输出；反向补丁按清洗前后逐行对比匹配选择性 `clean` 行尾转换，并在空文件或无尾换行文件重建时参考索引检出规则还原 CRLF/LF；JSX 开标签探测遵循 HTML/JSX 规范对引号属性不启用 `\` 字符串转义；子模块切换预检建立 $O(1)$ 哈希前缀表避免大子模块阻塞事件循环，并保护嵌套 `160000` gitlink 转为普通目录时的本地私有文件；三路合并编辑器在外层按路径缓存未保存草稿与块选择（跨冲突文件往返不丢失手稿），并在全文编辑距离超预算时对冲突块局部窗口执行 `xdl_change_compact` 精确对齐共同祖先面板。
- RSS 子资源请求（配图代理、全文抓取、订阅源自动发现）统一继承所属订阅源 `feed.url` 的 `allowLocal` 权限，底层 `fetchSafe` 默认 `allowLocal: false`；仅 `301`/`308` 永久重定向推进持久化订阅地址，`302`/`303`/`307` 仅作为当次文档解析基址。
- 后台服务 SSH 隧道与监护熔断约束：结构化隧道（`ServiceDefinition.tunnel`）在 `ServiceRunner.spawn` 拉起子进程前必须校验 `config`/`identity` 文件存在性及 POSIX 私钥权限（`mode & 0o077 === 0` 且属主为当前用户或 root），不合规直接记为 `start_failed`（`identity_permission` / `ssh_file_missing`）且不在 `ServicesHost` 注册自动重启监护；通过 OpenSSH 配置或脚本启动的服务若退出日志含 `UNPROTECTED PRIVATE KEY FILE!` 或 `bad permissions`，`superviseTick` 同样立即解除监护停止自动重启，避免因仓库内未忽略 `.pem` 文件经 `git stash push -u` 恢复成 `0644` 后陷入重启死循环。
