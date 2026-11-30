# FTR-2026-11-30-terminal-git-and-ssh-speed 技术查证与约束笔记

## 1. Context7 文档查证记录（2026-11-30）

### Git CLI（Context7 `/git/htmldocs`）
- **Reflog 格式化占位符**（`git-log` / `pretty-formats`）：
  - `%H` / `%h`：完整 / 缩写提交哈希；`%ct`：committer UNIX 时间戳；`%s`：提交标题。
  - `%gd`：简短 reflog 选择器（如 `HEAD@{0}`、`main@{1}`）；`%gs`：reflog 动作摘要（如 `pull: Fast-forward`、`reset: moving to ...`、`commit: ...`）。注意 `%g*` 占位符必须在遍历 reflog（`git log -g` 或 `git reflog`）时才会输出非空内容。
- **Stash 含未跟踪文件与恢复冲突语义**（`git-stash`）：
  - `git stash push -u -m <msg>`（`--include-untracked`）：将工作区已跟踪修改、暂存区以及所有未跟踪文件一并打包为 stash 提交，并用 `git clean` 清理工作区。
  - `git stash pop` / `git stash apply`：当应用补丁遇到冲突时，Git 退出码非 0 且**不会**从 stash 栈删除该条目，但会在工作区冲突文件中写入冲突标记并使索引处于 unmerged 状态。
  - 因此在生产回退场景中，不能让失败的 `apply` 把冲突标记留在工作区：先用 `git stash push -u` 取得确切的 `stash_sha=$(git rev-parse --verify refs/stash)`，执行 `git reset --hard "$target_sha"` 后尝试 `git stash apply --index -q "$stash_sha" || git stash apply -q "$stash_sha"`；若成功，核对 `$(git rev-parse --verify "stash@{0}") = "$stash_sha"` 后执行 `git stash drop -q "stash@{0}"` 完成吐回（注意：`git stash apply` 支持直接传 commit SHA，但 `git stash drop` 仅接受 `stash@{N}` 选择器，传裸 SHA 会报 `not a stash reference`）；若失败则立即执行 `git reset --hard -q "$target_sha" && git clean -fdq` 抹平冲突痕迹，使线上源码保持 100% 干净的目标版本，同时原始改动完好保留在 `stash@{0}`。
  - 此外，生产发布机常未配置全局 `user.name`/`user.email`，执行 `git stash push` 前先用 `git var GIT_COMMITTER_IDENT` 检测，缺失时通过 `-c user.name=reiPanel -c user.email=reipanel@localhost` 临时注入身份，避免报 `Please tell me who you are`。

### PM2 CLI 与 Programmable API（Context7 `/unitech/pm2`、`/websites/pm2_keymetrics_io`）
- **`PM2_HOME` 隔离机制**（`paths.js`）：
  - `PM2_HOME` 决定 `pm2.pid`、`rpc.sock`、`pub.sock`、`logs/` 等全部守护进程文件路径；未设置时默认 `$HOME/.pm2`。
- **`require('pm2').custom` 多实例 API**（`https://pm2.keymetrics.io/docs/usage/pm2-api/`）：
  - `const PM2 = require('pm2').custom; const client = new PM2({ pm2_home: resolvedHome });` 可在不污染全局单例的前提下连接指定 `PM2_HOME`。
  - 注意：`client.connect(cb)` 在守护进程未运行时会自动拉起新守护进程；因此在调用 `connect` 前必须先校验 `$PM2_HOME/pm2.pid` 进程存活且 `$PM2_HOME/rpc.sock` 为有效 Unix Socket，不满足时直接返回 `inactive` 且不调用 `connect`。
  - `client.list((err, list) => ...)` 返回的每项含 `pm_id`、`name`、`monit: { cpu, memory }` 与 `pm2_env: { status, restart_time, pm_out_log_path, pm_err_log_path }`，可在远端常驻 Node 进程内直接投影 6 个精简字段并直接按偏移读取日志文件最后 64 KiB / 100 行，完全省去冷启动 `pm2` CLI 和传输百 KB 环境变量的开销。

## 2. 已核对的代码事实与性能根因

1. **PM2 每次重载 `nvm.sh` 根因**：
   - `src/main/terminal-software.ts` 的 `softwarePath` 在非交互 `/bin/sh` 中每次找不到 `pm2` 或 `node` 时都会 `. "$nvm_script"`（不带 `--no-use`，全量解析与切换默认版本）。
   - 优化要点：① 快速路径直接检查 `$NVM_DIR/alias/default`（递归解析单行别名链如 `lts/*` 若命中目录则直接拼入 `$NVM_DIR/versions/node/<ver>/bin`，否则取 `$NVM_DIR/versions/node/` 下最高版本或回退一次 `. "$nvm_script" --no-use`）；② `PanePm2` 实例缓存已解析成功的 `pm2` 与 `node` 所在 `PATH` 目录，后续轮询与操作直接注入该 `PATH`，完全跳过 `nvm.sh`。
2. **Nginx 重复全机扫描根因**：
   - `src/main/terminal-nginx-script.ts` 第 41–121 行在任何 `mode` 下都会先跑 `nginx -V`、`ps -A`（或遍历 `/proc`）和 `awk` 解析主配置。
   - 优化要点：`status` 阶段除了输出状态外一并输出解析好的 `binary`、`base`、`config`、`sites` 以及首个站点详情（如有）；`PaneNginx` 缓存该静态路径元组并在 `site` / `preview` / `logs` / `probe` 时传入脚本跳过前置探测。
3. **纯 `bash` SSH 会话目录定位**：
   - `src/main/terminal-remote-shell.ts` 第 33–35 行中，`ssh-bootstrap.sh` 若因远端无 `zsh` 调用 `native_shell()` 直接 `exec "$fallback" -il`，原本在它后面的 `echo "$$" > "$d/session.pid"` 不会执行！
   - 修复要点：将临时目录创建与 `session.pid` 记录提前到 `ssh-bootstrap.sh` 的 `native_shell` `exec` 之前（由于 `exec` 复用同一进程 PID，`$$` 即为后续长期运行的交互式 `bash` 进程 PID），这样在 Linux（`readlink /proc/$pid/cwd`）和 macOS（`lsof -a -p $pid -d cwd -Fn`）上均能无侵入读取纯 `bash` 会话当前 `cd` 到的目录。
4. **UI 与安全硬约束**：
   - 页面 CSP 为 `style-src 'self'`，组件严禁使用内联 `style={{ ... }}`。
   - 遵循根目录 `AGENTS.md`：严禁上下左右任何方向的单边色条（含 `border-left`、单侧 `inset box-shadow`、伪元素色条）；选中行、当前指向与上次指向卡片统一采用整块柔和底色、胶囊徽标或完整闭合边框。
   - 纯图标按钮不写原生 `title`，统一写中文 `aria-label` 以启用 `icon-button-hints.ts` 的快速悬浮提示。
