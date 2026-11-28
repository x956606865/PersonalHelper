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
- Git 合并/变基/摘取及常规暂存区的父子路径安全约束：执行 `stage` 与 `unstage` 的全部入口（含 `all: true`、`excludeConflicted: true` 与单路径/多路径列表）必须按父子双向层级 `touchesPathHierarchy` 核对未解决冲突路径，仅跳过冲突耦合项并保留无关普通项可操作；冲突行内明确点击「标记已解决并暂存」传入 `allowConflicted: true`，仅允许精确命中的非子模块、非目录冲突文件写入阶段 0，仍拒绝波及父/子其他冲突的耦合路径；扩展源路径 `oldPath` 仅限重命名（`status === 'R'`），严禁对复制（`status === 'C'`）重置源文件独立暂存版本；无冲突下当所选路径会覆盖未选关联父/子条目的独立暂存版本时必须拒绝并列出关联路径。`GitHost` 在 `stage` 执行时刻同步加载 `localIgnoreStore` 并读取仓库 `core.ignorecase`（仅对 ASCII 字母 `A-Z`/`a-z` 做大小写折叠以对齐 Git `WM_CASEFOLD`，禁止使用正则 Unicode `'i'` 折叠导致非 ASCII 反向规则误放行）；通过 `respectLocalIgnore: true` 区分「全部暂存」与展开本地忽略分组后的单项「暂存」，且批量/全部暂存前须核对候选路径是否会因目录替换文件而连带在索引中删除已本地忽略的受跟踪子/父项；对路径列表暂存时，若原跟踪文件变为目录则拆分为 `git rm --cached -q`（同批兼有 `rm --cached` 与 `add -A` 时排他获取 `.git/index.lock` 在临时 `GIT_INDEX_FILE` 上执行，并在 `rename(lockPath, indexPath)` 成功后停止清理 `lockPath`），若原未跟踪文件变为非子模块目录则直接拒绝暂存。推送统一显式限定当前分支与其上游 `HEAD:<mergeRef>` 并附带 `--no-follow-tags`。
- Git 字节、工作树原子写入与语义/合并解析约束：所有 UTF-8 解码统一使用 `new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })`（反向补丁内存匹配统一保留首字符 `\uFEFF`，禁止预先剥离 BOM）；工作树按块/按行放弃（`target: 'discard'`）及合并正文写回（`resolveConflict` `content`）统一经 `writeWorktreeFileAtomically` 原子替换目标（保护硬链接备份不在原地被改写，且 `EFBIG` 等中途写入失败时原文件逐字节不变；macOS 下对已有文件先用 `/bin/cp -p` 克隆独立同目录临时 inode 再截断写入以完整保全扩展属性 `xattr`、资源分支 `..namedfork/rsrc` 与原权限位，重建已删除文件则以 `0o666`/`0o777` 打开且不额外 `chmod` 以严格遵循当前进程 `umask`）；恢复已删除工作树文件时必须在 64 MiB 上限内完整取得 `git cat-file --filters :0:<path>` 的成功输出才允许落盘（`smudge` 失败或超限时明确拒绝并保持路径缺失，严禁回退写出索引模板字节），部分行恢复遇到内容型 `smudge` 时在写前明确拒绝；当未启用行尾转换（`core.autocrlf=false` 且无文本行尾转换属性或 `-text`）时，反向补丁按补丁内精确 `\r` 标记还原索引 LF/CRLF 并保留选区外原字节；JSX 开标签探测与词法扫描须支持跨行双/单引号属性并在标签结构歧义或未闭合时回退退出纯格式候选，整个 JSX 文本节点按文本扫描（保留 `&copy;`、`[end,]`、引号与跨行词间空白），带锚点/多行续行的 YAML 标量、Shell 跨行引号以及 Go 词法自动分号换行均排除出纯格式识别；默认 `resolveSafeRepoPath` 拒绝非目录祖先保护工作树 `discard`，纯索引操作（`stage`/`unstage`/`diff` 及 `applyPatch` 的 `stage`/`unstage`）允许跨过普通文件祖先；子模块（`160000`）强删前及切换 `ours`/`theirs` 提交前（针对将被改写、删除或层级碰撞的已跟踪路径），均通过流式 SHA-1 与 `git cat-file --filters` 流式 SHA-256 比对确认任意体积（含超 8 MiB `eol=crlf` 大文件）的工作树原始字节可从 Git 完整恢复；三路合并采用指数级扩展窗口（`16 -> 256 -> 全量`）兼顾无上限重同步与 24,000+ 行线性耗时，支持手工解决前序冲突后的游标重同步与阶段字面量教程保护，并通过 `xdl_change_compact` 左移压缩精确对齐 `diff3` 共同祖先面板，同时在左侧冲突列表与右侧解决器中均按实际存在的阶段区分 `AU`/`UA`/`UD`/`DU`/`DD` 文案。
- RSS 子资源请求（配图代理、全文抓取、订阅源自动发现）统一继承所属订阅源 `feed.url` 的 `allowLocal` 权限，底层 `fetchSafe` 默认 `allowLocal: false`；仅 `301`/`308` 永久重定向推进持久化订阅地址，`302`/`303`/`307` 仅作为当次文档解析基址。
