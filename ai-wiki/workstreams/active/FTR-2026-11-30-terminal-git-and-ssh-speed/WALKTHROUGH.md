# 终端轻量 Git 版本回退面板与 SSH 运维工具提速完成说明（M1–M4）

- Workstream ID：`FTR-2026-11-30-terminal-git-and-ssh-speed`
- 完成日期：2026-11-30

## 1. 概述

### 用户视角
1. **SSH 下的 PM2 与 Nginx 面板显著提速**：
   - 解决了远端通过 `nvm` 安装 Node/PM2 时每次请求（及每 5 秒轮询）重复加载 4000 行 `nvm.sh`、以及点击进程时串行发两次 SSH 请求的问题，切换与日志加载直逼终端手敲命令体感。
   - 解决了 Nginx 面板首屏打开串行请求两次、以及切换站点/预览配置/看日志时每次重新扫描全机进程表（`ps -A`）和 `nginx -V` 的耗时问题。
2. **终端顶栏新增可固定的「Git 版本」轻量面板（兼容本机与纯 `bash` SSH 服务器）**：
   - 打开即看当前仓库路径、分支、当前 `HEAD` Commit 指向及工作区是否干净（含未提交与未跟踪文件统计）。
   - 自动从 `git reflog` 与 `ORIG_HEAD` 提炼出最近一次 `git pull` / `reset` / `merge` **执行之前**停留的 Commit，作为 **「上次变动前指向」** 置顶高亮（并显示中间拉入了多少个提交），无需人工去数一次 `git pull` 拉了几个 commit，即可一键回退。
   - 下方同时提供「部署与变动轨迹」与「最近提交列表」双视图，支持任意特定历史 Commit 一键回退。
   - **未提交本地修改自动 Stash 与安全恢复**：当服务器上存在未提交修改时，确认框默认开启保留本地修改——底层单趟自动完成 `git stash push -u` → `git reset --hard <目标>` → 尝试恢复：无冲突时自动恢复本地修改并清掉临时 Stash；若与目标旧版本发生冲突，则立即还原干净的目标版本代码（绝不向生产源码写入 `<<<<<<<` 冲突标记），同时将原修改安全保留在 `stash@{0}` 并在面板醒目提示。
   - **纯 `bash` SSH 目录定位与常用目录记忆**：无 `zsh` 的服务器会自动通过 `session.pid` 读取远端交互式 `bash` 当前所在目录，且面板按主机自动记忆最近打开过的仓库路径，即使刚连上停在主目录也能自动或一键切入项目仓库。

### 系统视角
- **SSH 通用常驻 `/bin/sh` 帧管道**（`RemoteShell.execPersistent`）：为每个 SSH 会话按需维持 **1 个**常驻 `/bin/sh` 循环进程（采用 `@` 前缀 Base64 字节无损参数帧与 `\x02REI_SH\t` 响应帧隔离 `.bashrc` 欢迎杂音），使 `PaneGit`、`PaneNginx`、监听端口、系统性能监控、进程采样、定时任务与系统服务全部共享同一条持久管道，彻底消除每次请求新建 SSH 子通道与重复触发远端登录 `.bashrc` 的开销。
- **PM2 常驻 Node RPC 守护桥与尾部日志直读**（`PanePm2`）：支持模糊 `nvm` 版本别名（如 `22`、`node`、`lts/*`）及宝塔/fnm/volta 零子进程快速定位，在目标主机维持 **1 个**常驻 Node 进程，通过 `require('pm2').custom` 长连接挂在 `$PM2_HOME/rpc.sock` 上（守护进程未运行时先校验 `pm2.pid` + `rpc.sock`，直接秒回 `inactive` 不偷启守护进程），在远端直接投影 6 个精简字段并直接按偏移 `fs.readSync` 读取日志文件最后 64 KiB / 100 行，彻底告别每次冷启动重型 `pm2` CLI 与百 KB 全量环境变量传输。
- 新增 `src/contracts/terminal-git.ts`、`src/main/terminal-git.ts`（`PaneGit`）与 `src/renderer/pages/terminal-git.tsx` / `terminal-git.css`，通过 `terminal:git` IPC 通道无缝运行。

---

## 2. 关键决策

1. **走 `/bin/sh` 旁路通道而非绑定 `zsh` 命令块钩子**：生产发布服务器通常仅有 `bash` 且不允许安装额外 shell，复用 `RemoteShell.transferArgs`（`/bin/sh -c`）并将 `session.pid` 记录前置到 `ssh-bootstrap.sh` 降级 `exec` 之前，实现零侵入兼容。
2. **冲突零污染策略**：`git stash apply` 遇到冲突时会在工作树留下冲突标记，线上环境直接重启会引发语法报错。因此采用「先锁死 `refs/stash` 快照 → `reset --hard` 到目标 → 尝试 `apply`：成功则验明 `stash@{0}` 哈希后 `drop`，失败则立即 `reset --hard` + `clean -fdq` 还原干净旧版并保留 `stash@{0}`」，兼顾所有版本 Git 兼容性与线上代码洁净度。
3. **无 Git 全局身份兜底**：生产服务器常未配置 `user.name`/`user.email`，脚本内先用 `git var GIT_COMMITTER_IDENT` 检测，缺失时仅对该次 `stash push` 注入临时 `-c` 身份参数，不污染服务器配置。
4. **回退后状态原子刷新**：前端在 `rollback` 返回后同步拉取最新 `inspect` 快照再一并关闭弹窗与展示结果横幅，消除横幅与当前指向卡片之间的短暂帧撕裂。

---

## 3. 改动范围

- **契约与预加载**：
  - `src/contracts/terminal-git.ts`（新增）、`src/contracts/terminal-pm2.ts`、`src/contracts/terminal-nginx.ts`、`src/contracts/terminal.ts`、`src/preload/index.ts`
- **主进程引擎与脚本**：
  - `src/main/terminal-git.ts`（新增）、`src/main/terminal-software.ts`、`src/main/terminal-pm2.ts`、`src/main/terminal-nginx.ts`、`src/main/terminal-nginx-script.ts`、`src/main/terminal-remote-shell.ts`、`src/main/terminal-host.ts`、`src/main/app.ts`
- **渲染端 UI**：
  - `src/renderer/pages/terminal-git.tsx`（新增）、`src/renderer/pages/terminal-git.css`（新增）、`src/renderer/pages/terminal-pm2.tsx`、`src/renderer/pages/terminal-nginx.tsx`、`src/renderer/pages/terminal.tsx`
- **测试与验收脚本**：
  - `tests/terminal-ssh-speed.test.ts`（新增）、`tests/terminal-git.test.ts`（新增）、`tests/terminal-git-ui.test.tsx`（新增）、`scripts/test-contracts.mjs`、`scripts/terminal-git-panel-smoke.mjs`（新增）

---

## 4. 如何运行与验证

```bash
# 1. 全量 TypeScript 类型检查与契约/单元/UI 守卫测试（497 项全通）
./node_modules/.bin/tsc --noEmit
node scripts/test-contracts.mjs

# 2. 桌面应用构建与打包
npm run package

# 3. 打包版终端 Git 面板端到端验收与 6 场景真实截图生成
node scripts/terminal-git-panel-smoke.mjs --packaged
```

全部 6 张真实场景截图（非仓库目录定位、`git pull` 多提交后上次指向识别、脏工作区确认弹窗、无冲突自动吐回、冲突安全保留 `stash@{0}`、深色窄屏与键盘 `:focus-visible` 焦点环）均已逐张检视通过，无排版遮挡、无异常截断、无内联样式且严守禁单边色条规范。

---

## 5. 边界情况与已知限制

- **不自动回滚业务构建产物与数据库**：面板仅负责将 Git 源码树与分支指针安全切回目标版本；若发布脚本包含编译（如 `npm run build`）、`prisma generate` 或进程重启（`pm2 restart`），回退代码后仍需按项目流程重新构建并重启服务；若新版本已执行过破坏性数据库迁移，需人工评估表结构兼容性。
- **合并/变基进行中保护**：当检测到仓库存在未完成的 `MERGE_HEAD` / `REBASE_HEAD` / `CHERRY_PICK_HEAD` 时，面板会置灰回退按钮并提示先处理未完成状态，防止误抹除合并现场。
- **纯 `bash` 子进程目录限制**：远端 `session.pid` 读取的是交互式登录 `bash` 本身的 `cwd`（你在命令行 `cd` 到的目录）；若你在 `bash` 里又嵌套启动了子 shell 并在子 shell 内 `cd`，可通过面板顶部的路径输入或最近仓库胶囊一键切换。

---

## 6. 回滚说明

本特性零数据库变更、零新增第三方依赖。如需回滚，还原对应 Git 提交并重新执行 `npm run build` 即可；`localStorage` 中的 `reipanel.terminal.gitRecentDirs` 键互不影响。

---

## 7. Release Checklist

- [x] `./node_modules/.bin/tsc --noEmit` 零错误
- [x] `node scripts/test-contracts.mjs` 浏览器兼容性打包检查与 497 项单测全绿
- [x] `npm run package` 打包生成 `Rei 工作台.app` 成功
- [x] `node scripts/terminal-git-panel-smoke.mjs --packaged` 跑通且全部 6 张真实截图经人工视觉核验无误
- [x] 严守 CSP（无内联样式）与 `AGENTS.md`（无任何方向单边色条）
