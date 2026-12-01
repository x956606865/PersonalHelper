# 终端轻量 Git 版本回退面板与 SSH 运维工具提速（M1–M4）

- Workstream ID：`FTR-2026-11-30-terminal-git-and-ssh-speed`
- 创建日期：2026-11-30
- 状态：已完成（M1–M5 全量完成，待归档）

## 背景

在日常 SSH 生产运维中存在两类高频痛点：

1. **SSH 旁路运维工具（PM2、Nginx 等）响应显著慢于终端手敲命令**：
   - 虽然底层 `SshConnection` 已启用 OpenSSH `ControlMaster` 连接复用，但每次面板请求均启动全新的非交互 `/bin/sh -c`：
   - **PM2 面板**：`softwarePath` 在非交互环境下找不到 `nvm` 管理的 `node`/`pm2` 时，每次请求（含每 5 秒轮询、点选日志、操作按钮）都会全量执行一次约 4000 行的 `. "$HOME/.nvm/nvm.sh"`（单次耗时可达 0.5～2 秒）；同时前端选中进程时先请求 `list`、等返回后再串行请求 `logs`，将远端冷启动耗时直接翻倍。
   - **Nginx 面板**：`nginxShell` 无会话缓存，每次点击站点、预览配置或读取日志都会从头执行 `nginx -V`、`ps -A` 全机进程扫描（或遍历 `/proc`）、`systemctl show` 及主 `nginx.conf` 的 `awk` 解析；同时首屏打开先调 `status` 再串行调 `site`，白白增加一轮往返。
2. **纯 `bash` 服务器跑发布脚本（`git pull` + 构建 + Prisma + PM2）出问题后缺少直观安全的 Git 版本回退入口**：
   - 生产发布机通常仅有 `bash`（无法安装 `zsh`，不具备 Zsh 命令块钩子），且一次 `git pull` 往往拉入多个 commit，人工排障时难以快速确认“执行脚本前停留在哪个 commit”。
   - 若服务器上存在临时修改的本地配置文件，直接 `git reset --hard` 会误删本地修改；若盲目 `git stash pop` 遇到冲突又会把 `<<<<<<<` 冲突标记写进生产源码导致编译/启动报错。

---

## 目标（Goals）

1. **M1 — SSH 旁路工具提速（PM2 / Nginx 会话级缓存与串行请求合并）**：
   - **PM2 提速**：优先通过 `$NVM_DIR/alias/default` 与版本目录快速定位 `node`/`pm2` 路径，仅在必要时回退加载一次 `nvm.sh --no-use` 并在 `PanePm2` 会话内缓存已解析的二进制目录（执行报找不到二进制时自动失效重探，保持在线安装流程兼容）；同时支持 `list` 请求可选附带当前选中进程的日志参数，单次远端调用同时返回进程列表与最新日志，消除串行二次请求。
   - **Nginx 提速**：在 `PaneNginx` 会话内缓存首次探测成功的静态拓扑（`binary`、`version`、`base`、`config`、`sites` 目录）；后续 `site`、`preview`、`logs`、`probe` 请求复用已验证路径直接读写目标文件，跳过重复 `nginx -V` 与全机 `ps -A` 扫描；同时在首次 `status` 响应中直接附带默认首站配置 `initialSite`，消除首屏串行二次请求。
2. **M2 — 终端轻量「Git 版本与回退」契约与单趟 `/bin/sh` 执行引擎**：
   - 新增 `src/contracts/terminal-git.ts` 与 `src/main/terminal-git.ts`，完全基于 `/bin/sh` + `git` 运行，100% 兼容本机 Mac 与无 `zsh` 的纯 `bash` SSH 服务器。
   - **单次合并探测（`inspect`）**：支持纯 `bash` SSH 会话自动探测远端 shell 当前工作目录（及显式指定目录），一次脚本调用返回仓库根目录、当前分支与 `HEAD` 详情、工作区未提交变更统计（含未跟踪文件）、基于 `ORIG_HEAD` 与 `git reflog` 提炼的 **「上次拉取/变动前指向（`previousHead`）」**（含相差提交数），以及最近提交/Reflog 候选列表。
   - **安全一键回退与自动 Stash 吐回（`rollback`）**：校验 `expectedHead` 一致后，若勾选保留本地未提交修改，单趟自动执行 `git stash push -u` → `git reset --hard <targetSha>` → 尝试 `git stash apply`：无冲突时自动 `drop` 临时 Stash 无感恢复本地修改；若与旧版本存在冲突则立即重置回干净的 `<targetSha>` 并清理未跟踪残留，绝不向生产源码写入 `<<<<<<<` 冲突标记，同时将用户修改安全保留在 `stash@{0}` 并明确告知前端。
3. **M3 — 终端「Git 版本」面板 UI 与常用仓库路径记忆**：
   - 在终端顶栏「工具」菜单（`TerminalToolPicker`）新增可固定的 **「Git 版本」** 面板（`src/renderer/pages/terminal-git.tsx` + `terminal-git.css`）。
   - 面板清晰展示：① 当前仓库路径（支持手动切换并按主机记住最近使用的仓库路径）；② 当前 `HEAD` Commit 指向与工作区干净/脏状态；③ 置顶高亮的「上次变动前指向」卡片与一键回退按钮；④ 下方历史 Commit / 变动记录列表（支持一键回退至任意特定 Commit）；⑤ 极简回退确认弹窗（脏工作区默认勾选「保留未提交的本地修改并在回退后自动恢复」）。
4. **M4 — 全量单测、桌面打包、针对性 E2E 与真实截图逐张核验**：
   - 完成单测、类型检查、契约测试与打包构建，编写针对性 Playwright E2E 脚本覆盖 Git 面板（含多提交拉取识别、脏文件无感吐回、冲突安全保留 Stash、非仓库目录切换、深浅主题）与 PM2/Nginx 回归，输出真实截图并逐张用 `read_file` 核验后生成中文 `WALKTHROUGH.md`。

---

## 非目标（Non-goals）

- **不依赖远端安装 `zsh`**，不强制改造用户服务器上的 `deploy.sh` 发布脚本。
- **不耦合业务编译、Prisma 迁移或数据库操作**（严格遵循禁止自动操作数据库的红线，面板仅专注做好 Git 指向展示与安全版本回退）。
- **零新增 npm 依赖、零 SQLite 数据库 schema 变更**（常用目录偏好仅存前端 `localStorage`）。
- **严守 CSP（禁内联 `style={{ ... }}`）与 `AGENTS.md`（全项目严禁上下左右任何方向的单边色条）**。

---

## 影响范围（Change Map）

### 新增文件
- `src/contracts/terminal-git.ts`：终端 Git 面板请求（`inspect` / `rollback`）与视图响应的 Zod Schema 及 TypeScript 类型定义。
- `src/main/terminal-git.ts`：`PaneGit` 主进程实现与单趟 POSIX `/bin/sh` 探测/安全回退脚本（兼容本机与 `RemoteShell` SSH 多路复用通道）。
- `src/renderer/pages/terminal-git.tsx`：终端 Git 版本与一键回退面板组件及确认弹窗。
- `src/renderer/pages/terminal-git.css`：遵循工作台设计语言的面板样式（整项底色区分选中与高亮，无单边色条，无内联样式）。
- `tests/terminal-git.test.ts`：针对 `PaneGit` 的真实 Git 仓库集成单测（覆盖 `pull` 前指向识别、干净回退、带修改与未跟踪文件的自动吐回、冲突防污染保留 `stash@{0}`、并发 `expectedHead` 校验）。
- `tests/terminal-ssh-speed.test.ts`：针对 `PanePm2` 与 `PaneNginx` 缓存命中、失效重探及合并单趟调用的单元测试。
- `scripts/terminal-git-panel-smoke.mjs`：打包版终端 Git 面板端到端验收与多场景真实截图脚本。

### 修改文件
- `src/main/terminal-software.ts`：优化 `nvm` 路径快速解析辅助逻辑（优先直接解析默认版本 `bin` 目录，回退时使用 `--no-use` 避免重型自动切换开销）。
- `src/contracts/terminal-pm2.ts`、`src/main/terminal-pm2.ts`、`src/renderer/pages/terminal-pm2.tsx`：支持 `PanePm2` 会话级二进制路径缓存，以及 `list` 请求可选合并拉取当前选中进程日志。
- `src/contracts/terminal-nginx.ts`、`src/main/terminal-nginx.ts`、`src/main/terminal-nginx-script.ts`、`src/renderer/pages/terminal-nginx.tsx`：支持 `PaneNginx` 会话级静态路径缓存（跳过非 `status` 请求的重复全盘扫描）及首次 `status` 合并返回 `initialSite`。
- `src/main/terminal-zsh/ssh-bootstrap.sh`、`src/main/terminal-remote-shell.ts`：在远端降级进入 `native_shell`（纯 `bash`/`sh`）前同样记录 `session.pid`，并提供轻量远端会话当前目录探测方法，使纯 `bash` SSH 窗格打开 Git 面板时也能自动定位当前所在目录。
- `src/contracts/terminal.ts`、`src/preload/index.ts`、`src/main/terminal-host.ts`、`src/main/app.ts`：打通 `terminal:git` IPC 通道与 `api.terminal.gitRequest` 客户端方法。
- `src/renderer/pages/terminal.tsx`：在 `TerminalToolPicker` 工具列表注册「Git 版本」面板并挂载渲染。
- `scripts/test-contracts.mjs`：纳入新增的 `terminal-git` 与更新后的 `terminal-pm2` / `terminal-nginx` 契约及单测。

---

## 实施步骤（Implementation Steps）

### M1：SSH 旁路工具提速 —— PM2 与 Nginx 缓存及请求合并（已完成）
1. **测试先行**：编写 `tests/terminal-ssh-speed.test.ts`，构造模拟远端执行器（计数调用次数与传入参数），验证：
   - `PanePm2` 首次探测成功后缓存 `pm2` 路径，后续 `list` / `restart` 不再重复执行 `nvm.sh` 探测；当远端返回二进制缺失时不会死缓存，安装后再次刷新能正常识别；
   - `PanePm2` 在携带选中进程日志参数调用 `list` 时，仅触发 **1 次**远端调用即同时返回 `processes` 与 `logs`；
   - `PaneNginx` 首次 `status` 返回站点列表的同时直接返回首站 `initialSite`，且后续调用 `site` / `preview` / `logs` 命中已缓存的 `binary`、`config`、`sites` 快速路径，不再重复跑全机进程扫描。
2. 更新 `src/main/terminal-software.ts`、`src/contracts/terminal-pm2.ts`、`src/main/terminal-pm2.ts` 与 `src/renderer/pages/terminal-pm2.tsx` 实现 PM2 路径缓存与列表+日志合并刷新。
3. 更新 `src/contracts/terminal-nginx.ts`、`src/main/terminal-nginx.ts`、`src/main/terminal-nginx-script.ts` 与 `src/renderer/pages/terminal-nginx.tsx` 实现 Nginx 会话缓存与首站合并加载。
4. 运行单测与类型检查确认 M1 绿灯。

### M2：终端轻量「Git 版本与回退」契约与执行引擎（已完成）
1. **测试先行**：编写 `tests/terminal-git.test.ts`，在临时目录创建真实上游与部署克隆仓库，覆盖：
   - 非 Git 目录优雅返回 `notRepository` 及当前解析路径；
   - 模拟部署执行 `git pull`（一次拉入 3 个新 commit）后，`inspect` 精准返回当前 `HEAD`、识别 `previousHead` 为拉取前的 commit 并给出中间相差 3 个提交的计数；
   - 干净工作区下执行 `rollback` 成功重置到目标 commit；
   - 含已修改跟踪文件 + 未跟踪新配置文件（如本地临时配置）时，开启 `preserveChanges: true` 执行 `rollback`，断言代码回退到旧 commit 且本地已修改文件与未跟踪文件均自动无损恢复、临时 Stash 已自动清理；
   - 含与旧版本同位置冲突的本地修改时，开启 `preserveChanges: true` 执行 `rollback`，断言代码干净回退到旧 commit、工作区文件**不含任何 `<<<<<<<` 冲突标记**，且原始本地修改完整保留在 `stash@{0}` 中（返回 `stashOutcome: 'kept_in_stash'`）；
   - `expectedHead` 不匹配时安全拦截并提示刷新。
2. 实现 `src/contracts/terminal-git.ts` 与 `src/main/terminal-git.ts`，并补齐纯 `bash` SSH 会话的 `session.pid` 记录与远端当前目录探测（`ssh-bootstrap.sh`、`terminal-remote-shell.ts`）。
3. 在 `src/contracts/terminal.ts`、`src/preload/index.ts`、`src/main/terminal-host.ts`、`src/main/app.ts` 注册 `terminal:git` IPC（严格执行 `verifySender` 与参数 Schema 校验）。

### M3：终端「Git 版本」面板 UI 与目录记忆（已完成）
1. 实现 `src/renderer/pages/terminal-git.tsx` 与 `src/renderer/pages/terminal-git.css`：
   - 顶部展示主机名、当前仓库路径胶囊（点击可展开路径切换栏，支持手动输入远端绝对路径并从按主机持久化的最近仓库列表中快速点选）、刷新与关闭按钮；
   - 展示「当前指向」信息卡（分支、短 Hash、提交说明、时间、工作区干净或脏文件数徽标）；
   - 当检测到 `previousHead`（且不同于当前 `HEAD`）时，置顶渲染「上次变动前指向」卡片，标明变动来源（如 `pull` 前）与相差提交数，提供一键「回退到此指向」主操作；
   - 渲染最近版本列表（融合近期变动轨迹与提交记录），每项支持点击「回退」切至特定 Commit；
   - 实现回退确认 `Dialog`：展示当前与目标 Commit 对比，工作区非干净时默认勾选「保留未提交的本地修改（自动暂存并在回退后恢复）」，执行完成后在面板展示结果提示（尤其是冲突转存 `stash@{0}` 时的提示横幅）。
2. 在 `src/renderer/pages/terminal.tsx` 将「Git 版本」接入 `TerminalToolPicker`（支持固定到终端工具栏，切换窗格时跟随当前聚焦窗格）。
3. 自检所有新增样式与按钮属性：零内联 `style`、零单边色条、纯图标按钮使用中文 `aria-label` 且不写原生 `title`。

### M4：桌面打包、针对性 E2E 与真实截图验收（已完成）
1. 执行 `./node_modules/.bin/tsc --noEmit`、`node scripts/test-contracts.mjs` 与新增单测全绿。
2. 执行 `npm run package` 生成最新桌面打包产物。
3. 编写并运行 `node scripts/terminal-git-panel-smoke.mjs`（针对打包版应用），覆盖并截图：
   - 终端工具栏打开并固定「Git 版本」面板，展示当前 `HEAD` 与模拟 `git pull` 多提交后的「上次变动前指向」；
   - 存在本地修改与未跟踪文件时打开回退确认框（展示默认勾选的保留修改选项）；
   - 执行回退并自动吐回本地修改后的面板状态；
   - 模拟行级冲突回退后工作区保持干净且面板显示「本地修改已保留在 Stash」的安全提示态；
   - 深色主题与较窄分屏窗格下的排版表现。
4. 使用 `read_file` 逐张亲自检视全部 E2E 截图，确认无文字截断、无遮挡、焦点清晰且无任何单边色条后，生成中文 `WALKTHROUGH.md` 并更新 `ai-wiki`。

### M5：SSH 常驻长连接管道与 PM2 常驻 Node RPC 直连桥（已完成）
1. **测试先行**：扩展 `tests/terminal-ssh-speed.test.ts`，验证：
   - `RemoteShell.execPersistent` 在连续多次调用（如 Git `inspect`、Nginx `status`/`site`/`preview`/`logs`）时全程仅 `spawn` **1 个**持久远端进程，且即使远端登录 Shell 启动首屏带有 `.bashrc` 欢迎杂音也能通过 `\x02REI_FRAME:` 帧协议精确解包；子进程异常退出后下次请求可自动透明重建；
   - `PanePm2` 在连续多次 `list`、`logs`（含 `all`/`out`/`err` 三通道尾部直读）、`restart`、`stop` 及切换 `PM2_HOME` 时全程仅建立 **1 个**持久远端进程，直连 `PM2.custom({ pm2_home })` 或单次复用并直接从 `pm_out_log_path`/`pm_err_log_path` 读取尾部 100 行，且在 `inactive` 目录下绝不自动拉起守护进程。
2. 在 `src/main/terminal-remote-shell.ts` 与 `src/main/terminal-ssh.ts` 实现常驻 `/bin/sh` 管道 `execPersistent` 与会话关闭自动回收，并将 `PaneGit`、`PaneNginx` 接入该长连接管道。
3. 重构 `src/main/terminal-pm2.ts` 为常驻 Node Worker 桥（通过 `require('pm2').custom` 长连接复用 `rpc.sock` + 远端精简字段投影 + 64 KiB 尾部日志直读，窗格关闭时 `dispose()` 清理）。
4. 重新执行全套单测、`npm run build`、`npm run package` 与 E2E 验证。

---

## Progress Checklist

### M1：SSH 旁路工具提速 —— PM2 与 Nginx 缓存及请求合并（已完成）
- [x] 编写 `tests/terminal-ssh-speed.test.ts` 覆盖缓存命中、失效重探与单趟合并请求
- [x] 实现 `softwarePath` / `PanePm2` 路径缓存及 `list + logs` 单趟合并查询
- [x] 实现 `PaneNginx` 静态拓扑缓存与首次 `status + initialSite` 合并返回

### M2：终端轻量「Git 版本与回退」契约与执行引擎（已完成）
- [x] 编写 `tests/terminal-git.test.ts` 覆盖 `inspect` 与干净/无冲突吐回/冲突保 Stash 三种 `rollback` 路径
- [x] 补齐纯 `bash` SSH 会话 `session.pid` 记录与远端当前目录探测
- [x] 实现 `src/contracts/terminal-git.ts`、`src/main/terminal-git.ts` 并打通 `terminal:git` IPC

### M3：终端「Git 版本」面板 UI 与目录记忆（已完成）
- [x] 实现 `terminal-git.tsx` 与 `terminal-git.css`（当前指向、上次变动前指向、历史列表、目录切换记忆与确认弹窗）
- [x] 在 `terminal.tsx` 接入「Git 版本」工具按钮与面板挂载，完成无单边色条及 Hover 提示核查

### M4：桌面打包、针对性 E2E 与真实截图验收（已完成）
- [x] 通过 `tsc --noEmit`、`test-contracts.mjs` 及终端相关回归测试
- [x] 完成 `npm run package` 与 `scripts/terminal-git-panel-smoke.mjs` 跑通并输出多场景截图
- [x] `read_file` 逐张核验真实截图无 UI 违规，补齐中文 `WALKTHROUGH.md` 并同步 `ai-wiki`

### M5：SSH 常驻长连接管道与 PM2 常驻 Node RPC 直连桥（已完成）
- [x] 扩展 `tests/terminal-ssh-speed.test.ts` 覆盖常驻 Shell 管道抗杂音复用、断线重连及 PM2 常驻桥单进程复用与日志直读
- [x] 实现 `RemoteShell.execPersistent` 常驻 `/bin/sh` 管道并接入 `PaneGit` / `PaneNginx` / 端口 / 性能监控 / 定时任务 / 系统服务
- [x] 实现 `PanePm2` 常驻 Node RPC 直连与日志文件尾部直读桥，接入 `TerminalHost` 会话销毁清理
- [x] 通过全量单测、重新编译打包与 `scripts/terminal-pm2-bridge-smoke.mjs` 真实 PM2 E2E 回归验证

### M6：`ca2b482..c44b9c9` 代码审查 22 项问题全量修复（已完成）
- [x] 修复终端与 Git 安全问题（`#1` 暂存索引回退保护、`#2` `.gitignore` 忽略文件防覆盖与定向清理、`#5` 确认弹窗保留修改常驻开关、`#13` 纯索引 Stash 同步判定一致、`#15` 容器常驻通道退出回收、`#16` PM2 合并日志文件去重、`#17` 常驻队列串行超时隔离、既有侧栏 Stash 丢弃 `requireSynced` 守卫）
- [x] 修复多级表格数据、公式与导入导出逻辑（`#6` 逗号单选标签、`#7` `ifEmpty` 独立判空、`#8` 超 5,000 行 CSV 拦截提示、`#9` 全列样本类型推断、`#10` CSV 导出不固化父行汇总、`#11` 二维粘贴非法值保留原值、`#12` 模板 1,000 行示例标注、`#14` 撤销保留表格元数据）
- [x] 修复多级表格菜单、长文与看板交互（`#3` 菜单按键隔离、`#4` 长文超限草稿保留、`#18` 末级看板诚实落点、`#19` Esc 后粘贴防误写、`#20` 虚拟滚动编辑草稿保留、`#21` 折叠分组 Shift 可见连选）
- [x] 完成桌面打包、`scripts/review-c44b9c9-smoke.mjs` / `terminal-git-panel-smoke.mjs` / `terminal-pm2-bridge-smoke.mjs` 三套 E2E 与 13 张真实截图核验，沉淀 `REVIEW_FIX_c44b9c9.md`

---

## Validation

- 类型检查：`./node_modules/.bin/tsc --noEmit`
- 单元测试：
  - `node scripts/test-contracts.mjs`
  - 新增 `tests/terminal-ssh-speed.test.ts` 与 `tests/terminal-git.test.ts`
- 打包与针对性 E2E 截图验收：
  - `npm run package`
  - `node scripts/terminal-git-panel-smoke.mjs --packaged`
  - 回归验证现有终端基础套件（如 `node scripts/terminal-nginx-smoke.mjs`）

---

## 风险 & 回滚（Risks & Rollback）

1. **远端中途安装/卸载软件导致缓存过期**：
   - 缓解：`PanePm2` 仅缓存已确认存在的二进制路径，遇到 `missing` 状态不缓存；若后续调用出现二进制不可执行错误则自动清空缓存重探一次。`PaneNginx` 在手动点击刷新（`status`）或执行 `apply` 后同步刷新状态，读取站点配置报路径不存在时自动清除拓扑缓存。
2. **老版本 Linux 发行版 Git 版本差异（如 Git 2.17 无 `--write-tree` 三路合并树）**：
   - 缓解：不依赖高版本专属子命令，采用全版本通用的「`git stash push -u` 落盘锁死快照 → `git reset --hard <target>` → 尝试 `git stash apply -q`：成功则 `drop`，失败则立即 `git reset --hard -q <target> && git clean -fdq` 还原干净现场并保留 `stash@{0}`」，兼容 Git 2.13+ 全部环境。
3. **纯 `bash` SSH 会话初始停留在 `$HOME` 而非业务仓库目录**：
   - 缓解：除了通过 `session.pid` 自动读取你在 `bash` 中 `cd` 过去的工作目录外，面板内置按主机记忆最近打开过的 Git 仓库绝对路径，即使刚登录在 `$HOME` 也能一键切到项目仓库。
4. **模块回滚方式**：
   - 新增能力集中在独立的 `terminal-git.*` 文件与 `PanePm2`/`PaneNginx` 内部缓存层，无需迁移任何持久化数据库，若需回滚可直接还原对应提交。

---

## Decision Log

- **2026-11-30**：创建 Workstream `FTR-2026-11-30-terminal-git-and-ssh-speed`。结合用户反馈的生产环境约束（发布机仅有 `bash` 无法安装 `zsh`，且使用全流程 shell 脚本发布），放弃依赖 Zsh 命令块钩子的重耦合方案，定型为纯粹基于 `/bin/sh` 旁路通道的「终端 Git 版本与一键回退面板（含自动 Stash 无损吐回与冲突保护）」，并将「PM2 / Nginx 的 SSH 会话缓存与串行请求合并提速」列为 M1 同批分阶段推进。
- **2026-11-30（追加 M5）**：根据真机 SSH 实测反馈，单纯缓存 `pm2` 路径但每次请求仍开新 SSH `exec` 通道存在两大固有瓶颈：① 远端 `sshd` 默认以登录 `/bin/bash -c` 包裹执行，在开启 `SSH_SOURCE_BASHRC` 的 Linux 发行版上每次请求仍会跑一遍 `~/.bashrc`；② 每次执行 `pm2 jlist` / `pm2 logs` 仍需在远端冷启动重型 `pm2` Node CLI（加载上千个模块耗时 ~1s）并传输全量 `pm2_env`。决定追加 M5，改为「`RemoteShell` 常驻 `/bin/sh` 帧管道 + `PanePm2` 常驻 Node RPC 守护桥（基于 Context7 查证的 `require('pm2').custom` 长连接复用 `rpc.sock` 并直接读取日志文件尾部）」，彻底消除按次冷启动。
