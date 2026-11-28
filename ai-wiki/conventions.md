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
- Git 合并/变基/摘取及常规暂存区的父子路径安全约束：执行 `stage` 与 `unstage` 的全部入口（含 `all: true`、`excludeConflicted: true` 与单路径/多路径列表）必须按父子双向层级 `touchesPathHierarchy` 核对未解决冲突路径，仅跳过冲突耦合项并保留无关普通项可操作；扩展源路径 `oldPath` 仅限重命名（`status === 'R'`），严禁对复制（`status === 'C'`）重置源文件独立暂存版本；无冲突下当所选路径会覆盖未选关联父/子条目的独立暂存版本时必须拒绝并列出关联路径。`GitHost` 在 `stage` 执行时刻同步加载 `localIgnoreStore` 并读取仓库 `core.ignorecase`；对路径列表暂存时，若原跟踪文件变为目录则拆分为 `git rm --cached -q`（同批兼有 `rm --cached` 与 `add -A` 时排他获取 `.git/index.lock` 在临时 `GIT_INDEX_FILE` 上执行，并在 `rename(lockPath, indexPath)` 成功后停止清理 `lockPath`），若原未跟踪文件变为非子模块目录则直接拒绝暂存。推送统一显式限定当前分支与其上游 `HEAD:<mergeRef>` 并附带 `--no-follow-tags`。
- Git 字节、工作树原子写入与语义/合并解析约束：所有 UTF-8 解码统一使用 `new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })`（反向补丁内存匹配统一保留首字符 `\uFEFF`，禁止预先剥离 BOM）；工作树按块/按行放弃（`target: 'discard'`）须先在同目录排他创建临时文件写满字节并 `chmod` 后再 `rename` 原子替换目标（保护硬链接备份不在原地被改写，且 `EFBIG` 等中途写入失败时原文件逐字节不变）；恢复已删除工作树文件时结合 `git cat-file --filters :0:<path>` 对齐整块原生检出转换（`smudge` 与 `eol=crlf`），部分行恢复遇到内容型 `smudge` 时在写前明确拒绝；整个 JSX 文本节点按文本扫描（含 `default`/`yield`/`await` 等表达式前缀后的 JSX 开标签，保留 `&copy;`、`[one,]`、引号与跨行词间空白），带锚点/多行续行的 YAML 标量、Shell 跨行引号以及 Go 词法自动分号换行均排除出纯格式识别；默认 `resolveSafeRepoPath` 拒绝非目录祖先保护工作树 `discard`，纯索引操作（`stage`/`unstage`/`diff` 及 `applyPatch` 的 `stage`/`unstage`）允许跨过普通文件祖先；子模块（`160000`）强删前递归检查已初始化及未初始化/`deinit` 的非空嵌套子模块目录，并对所有受跟踪文件用原始 SHA-1 与 `git cat-file --filters` 确认工作树原始字节可从 Git 完整恢复；三路合并无 512 行重同步上限，支持手工解决前序冲突后的游标重同步与阶段字面量教程保护，并通过 `xdl_change_compact` 左移压缩精确对齐含重复空行/`}` 的 `diff3` 共同祖先面板，同时按实际存在的阶段区分 `AU`/`UA`/`UD`/`DU`/`DD` 界面说明；本地忽略规则读取仓库实际 `core.ignorecase` 配置，遵守父目录排除语义并支持 POSIX 字符类。
- RSS 子资源请求（配图代理、全文抓取、订阅源自动发现）统一继承所属订阅源 `feed.url` 的 `allowLocal` 权限，底层 `fetchSafe` 默认 `allowLocal: false`；仅 `301`/`308` 永久重定向推进持久化订阅地址，`302`/`303`/`307` 仅作为当次文档解析基址。
