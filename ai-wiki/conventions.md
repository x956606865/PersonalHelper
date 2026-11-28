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
- Git 合并/变基/摘取进行中执行“全部暂存”或“全部取消暂存”以及单文件/路径取消暂存时，禁止无路径执行 `git add -A --` 或 `git reset -q HEAD --`，且 `unstage` 的单路径分支也必须实时核验并排除 `conflicted` 条目（防范外部 `git checkout -m` 重开冲突后被抹平 stage 1/2/3）；除冲突行显式的“标记已解决并暂存”外，“全部暂存”及未暂存区的 `+`/“暂存文件”必须附带 `excludeConflicted: true`。`GitHost` 在 `stage` 执行时刻同步加载 `localIgnoreStore`；对路径列表暂存时，若原跟踪文件在磁盘上已被同名目录取代则拆分为 `git rm --cached -q` 记录删除（当同批兼有 `rm --cached` 与 `add -A` 时，必须先排他获取 `.git/index.lock` 并在临时 `GIT_INDEX_FILE` 上完成两步后再原子提交锁文件，确保失败整批回滚且绝不覆盖并发外部暂存），若原未跟踪文件变为非子模块目录则直接拒绝暂存以防递归吸入本地忽略子文件。推送统一显式限定当前分支与其上游 `HEAD:<mergeRef>` 并附带 `--no-follow-tags`。
- Git 字节与快照完整性约束：所有 UTF-8 解码必须使用 `new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })`；补丁文件头按 Unicode 码点（`for...of`）对控制字符、引号或反斜杠做 C-style 转义与解析；读取未暂存工作区文本时通过隔离临时 `GIT_OBJECT_DIRECTORY` 执行 `git hash-object -w --path=<relPath>` 应用 clean 过滤器，转换失败禁止回退原文，体积超过 `1 MiB` 返回 `too-large`，非换行符内容发生有损/改写时标记 `cleanFiltered: true`，同时禁止整文件纯格式还原及块级/行级反向部分放弃（保护未展示的原始字节）；JSX 跨行子文本词间换行、YAML 块标量与 Shell 跨行引号尾空格均排除出纯格式识别；未暂存快照令牌纳入 `git hash-object --path=<relPath>` 输出 OID；放弃更改弹窗绑定逐路径 `targetKinds`（`tracked` / `untracked`），严禁前缀展开目录，且删除未跟踪文件遇到权限错误（如 `0555` 父目录）或残留时必须如实报错拒绝；历史只读查询使用 `normalizeSafeGitRelPath` 纯语法校验，`resolveSafeRepoPath` 允许目标在仓库内的悬空相对叶级符号链接以及磁盘父节点已变为普通文件的受跟踪旧子路径（如 `dir/old`）；子模块（`160000` gitlink）冲突删除与快照令牌递归巡检外层及全部已初始化嵌套子模块的脏状态与 `ls-files --others -z` 忽略文件，选侧 `checkout --detach` 前结合卷大小写敏感性实测做大小写不敏感路径碰撞拦截；三路合并按 `:1:`/`:2:`/`:3:` 支持跨单侧自动合并块的局部重同步与增量 $O(\text{块长})$ 扫描（4,800 块毫秒级解析且保留共有教程示例标记），保存前仅将 `<<<<<<<`/`>>>>>>>` 视为未决冲突标记，多行编辑使用有界编辑距离 `diffArrays` 与唯一锚点行回退无损保留大文件中间行的原始 CRLF/LF；本地忽略规则存储于 `userData`，支持非跨 `/` 字符类 `[...]` 且 `dir/` 仅匹配目录子路径而不误伤同名普通文件。
- RSS 子资源请求（配图代理、全文抓取、订阅源自动发现）统一继承所属订阅源 `feed.url` 的 `allowLocal` 权限，底层 `fetchSafe` 默认 `allowLocal: false`；仅 `301`/`308` 永久重定向推进持久化订阅地址，`302`/`303`/`307` 仅作为当次文档解析基址。
