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
- Git 合并/变基/摘取进行中执行“全部暂存”或“全部取消暂存”时，禁止无路径执行 `git add -A --` 或 `git reset -q HEAD --`（前者会把未解决冲突标记压入 stage 0，后者会抹除 `MERGE_HEAD` 与 stage 1/2/3）；必须显式展开目标分组路径并排除 `conflicted` 条目。前端“全部暂存”只提交当前已展示且未忽略的授权路径，`GitHost` 在 `stage({ all: true })` 执行时刻同步加载 `localIgnoreStore` 过滤匹配项；超过 200 条路径时通过单次进程 `--pathspec-from-file=- --pathspec-file-nul` 配合 `.git/index` 快照保护完成原子索引更新。推送统一显式限定当前分支与其上游 `HEAD:<mergeRef>` 并附带 `--no-follow-tags`，避免受仓库 `push.default=matching` 或 `push.followTags=true` 影响误推其他分支与本地附注标签。
- Git 字节与快照完整性约束：所有 UTF-8 解码必须使用 `new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })`；补丁文件头对含控制字符（`\t`、`\n`）、引号或反斜杠的路径统一按 Git C-style 双引号规则转义与解析；读取未暂存工作区文本时通过隔离的临时 `GIT_OBJECT_DIRECTORY` 执行 `git hash-object -w --path=<relPath>` 应用 clean 过滤器，转换失败时严禁回退原文并拦截按块暂存；单文件/批量还原前必须识别非子模块跟踪路径上的同名目录占用以保护目录内本地/忽略文件；丢弃更改（`expectedSnapshots`）、按块/按行补丁（`expectedSnapshotToken`）与三路合并提交均同时绑定索引对象、模式与工作树（含已初始化子模块内部脏状态）做 TOCTOU 校验；子模块（`160000` gitlink）冲突删除前拒删含本地修改的子模块，选侧保留时先校验子模块 `checkout --detach` 退出码再通过 `git update-index --cacheinfo` 更新父索引；三路合并严格匹配无尾空白的 `=======` 分隔行，手工编辑保留未修改行的原始 CRLF/LF，大文件拼接禁止使用展开运算符以防调用栈溢出；本地忽略规则存储于 `userData`（绝不触碰 `.git/info/exclude`），解除根路径忽略时不得误删跨目录同名规则而应追加锚定反选 `!/<escaped>`，并转义全部尾部空格与制表符。
- RSS 子资源请求（配图代理、全文抓取、订阅源自动发现）统一继承所属订阅源 `feed.url` 的 `allowLocal` 权限，底层 `fetchSafe` 默认 `allowLocal: false`；仅 `301`/`308` 永久重定向推进持久化订阅地址，`302`/`303`/`307` 仅作为当次文档解析基址。
