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
- Git 合并/变基/摘取进行中执行“全部暂存”、“全部取消暂存”及单路径取消暂存时，禁止无路径执行 `git add -A --` 或 `git reset -q HEAD --`；`unstage` 的单路径分支必须同时核验精确与父子前缀冲突（如旧暂存行 `dir` 与子项 `dir/old` 冲突）并仅对当前仍处于 `staged` 的叶子条目操作；除冲突行显式的“标记已解决并暂存”外，“全部暂存”及未暂存区的 `+`/“暂存文件”必须附带 `excludeConflicted: true`。`GitHost` 在 `stage` 执行时刻同步加载 `localIgnoreStore`；对路径列表暂存时，若原跟踪文件变为目录则拆分为 `git rm --cached -q`（同批兼有 `rm --cached` 与 `add -A` 时排他获取 `.git/index.lock` 在临时 `GIT_INDEX_FILE` 上执行，并在 `rename(lockPath, indexPath)` 成功后停止清理 `lockPath` 以免误删后续并发进程的锁），若原未跟踪文件变为非子模块目录则直接拒绝暂存。推送统一显式限定当前分支与其上游 `HEAD:<mergeRef>` 并附带 `--no-follow-tags`。
- Git 字节与快照完整性约束：所有 UTF-8 解码必须使用 `new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })`；补丁文件头按 Unicode 码点对控制字符、引号或反斜杠做 C-style 转义与解析；读取未暂存工作区文本通过隔离临时 `GIT_OBJECT_DIRECTORY` 应用 clean 过滤器，工作树按块/按行部分放弃（`target: 'discard'`）在无损校验后直接在主进程内存中按原始工作区行与每行原始 CRLF/LF 行尾反向打补丁写回，严禁调用会触发 `smudge` 或全文换行重写的 `git apply` 改写选外字节；JSX 可见子文本引号及跨行词间换行、带锚点/多行续行的 YAML 标量、Shell 跨行引号以及 Go 词法自动分号换行均排除出纯格式识别；未暂存快照令牌纳入 `git hash-object --path=<relPath>` 输出 OID；默认 `resolveSafeRepoPath` 拒绝任何非目录祖先（保护工作树 `discard` 不覆盖同名普通父文件如 `cfg`），仅纯索引操作（`stage`/`unstage`/`diff`）显式允许普通文件祖先以支持目录变文件暂存；删除未跟踪文件遇到权限错误或残留时如实报错拒绝；子模块（`160000` gitlink）冲突删除与快照令牌递归巡检外层及嵌套子模块的脏状态、`ls-files --others -z` 忽略文件及 `ls-files -v` 中 `assume-unchanged`/`skip-worktree` 隐藏修改，选侧检出显式传入 `-c submodule.recurse=false` 与 `--no-recurse-submodules` 并结合卷大小写敏感性实测拦截碰撞；三路合并支持跨单侧新增含字面标记教程块的局部重同步并按 `:1:` 精确界定冲突行祖先范围；本地忽略规则存储于 `userData`，遵守父目录排除优先于子文件 `!` 反选的原生 Git 语义（UI 取消子文件忽略时自动展开父目录规则）并支持 POSIX 字符类 `[[:digit:]]` 等语法。
- RSS 子资源请求（配图代理、全文抓取、订阅源自动发现）统一继承所属订阅源 `feed.url` 的 `allowLocal` 权限，底层 `fetchSafe` 默认 `allowLocal: false`；仅 `301`/`308` 永久重定向推进持久化订阅地址，`302`/`303`/`307` 仅作为当次文档解析基址。
