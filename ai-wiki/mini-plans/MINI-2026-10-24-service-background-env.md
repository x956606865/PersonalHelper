# MINI-2026-10-24-service-background-env：服务页优化（后台服务、环境变量、zsh 报错、日志）

## 目标（Goals）

- 新建服务时，运行目录默认用项目主目录。
- 启动服务不再在日志里出现 zsh 的 `can't change option: monitor`、`gitstatus failed to initialize` 等报错。
- 支持 `db_tunnels.sh start/stop/status` 这类“启动后在后台运行”的服务。
- 每项服务可以配置环境变量和加到 PATH 前面的目录。
- 长时间运行的服务输出很多时，日志视图仍然流畅，并说明保留上限。

## 背景与决策

- **zsh 报错的根因**：服务原来用 `zsh -i -l -c` 执行。没有终端时，`.zshrc` 里的 powerlevel10k/gitstatus 初始化失败，错误写进了日志。实测 `TERM=dumb` 不能消除这些报错；直接去掉 `-i` 又会让 PATH 从 36 条减到 18 条（Homebrew、nvm 的 Node、pyenv 都来自 `.zshrc`）。
- **用户选择**：和 Git 一样，先用 `-i -l` 读一次环境（`readLoginEnvironment`，按 shell 缓存在运行器里），再用这个环境以 `-c` 非交互执行。实测 PATH 仍是 36 条，`node`、`brew`、`pyenv` 都能找到，stderr 为空。代价是 `.zshrc` 里的函数和别名（`nvm use` 等）不能直接用，修改 `.zshrc` 后要重启应用；第一次启动服务时多花约 2.5 秒读取环境。
- **日志上限原本就有**：核心每次运行保留最近 5000 行或 2 MB，界面显示最近 3000 行。这次只优化渲染，并在标题里说明上限。
- **后台服务**（用户选择）：配了端口就按端口判断，没有端口时用状态命令的退出码判断；退出 reiPanel 时不停止。`db_tunnels.sh` 的 `status` 无论隧道是否在运行都以 0 退出，所以这个服务要配置端口。
- **环境变量**（用户选择）：变量列表加 PATH 追加目录，以明文存进数据库，界面提示密钥放 env 文件。
- 需求见 [SERVICE-R18（修订）、R38—R41](../../docs/modules/services.md)，R14、R27、R31 同步修订。

## 影响范围（Files/Modules）

- 第一批（不改数据库）
  - `src/main/service-shell.ts`：`spawnShellCommand` 改为 `-c`；注释说明环境来自 `readLoginEnvironment`。
  - `src/main/service-runner.ts`：按 shell 缓存登录环境。
  - `src/contracts/services.ts`、`src/main/services-host.ts`、`src/mocks/services.ts`、`src/main/app.ts`：`create` 的 `directorySelectionId: null` 表示用项目主目录；主目录不存在时返回 `VALIDATION_ERROR`。
  - `src/renderer/pages/services.tsx`：新建对话框预填项目目录；日志行 `memo`，标题显示“最近 3000 行”。
  - `src/renderer/app.css`：`.log-line` 使用 `content-visibility: auto`，屏幕外的行不参与布局和绘制。
- 第二批（schema 17）
  - `src/core/schema/0017-service-background-env.sql`：`services` 增加 `kind`、`status_command`、`env_json`。跨列规则用触发器实现，因为 `ALTER TABLE` 不能添加表级 CHECK。
  - `src/contracts/services.ts`（Services 0.2.0）：`kind`、`statusCommand`、`environment`（创建时都有默认值）、`serviceBackgroundRules`；运行时新增 `background`；客户端新增 `checkStatus`。
  - `src/contracts/services-wire.ts`：`services.checkStatus`；核心 schema 和运行计划带上 `kind` 与 `environment`。
  - `src/core/service-store.ts`：读写新列；更新时按合并后的定义校验后台规则；运行中的前台服务不能切换类型。
  - `src/main/service-runner.ts`
    - `runBackground`：启动、停止、状态命令都不记录，也不在 `owned` 里。启动命令结束后不向进程组发信号；停止和状态命令结束后清理自己的进程组。
    - `refreshStatus`：静默检查，不会重叠执行。
    - `commandEnvironment`：合并服务自己的变量和 PATH 目录。
    - 前台服务的停止命令也会带上服务环境。
  - `src/main/services-host.ts`：按端口或状态命令合成 `background`；没有端口的后台服务每 15 秒执行一次状态命令（只在被查看且窗口可见时）。
  - `src/mocks/services.ts`：模拟后台服务（`runningBackground` 夹具），支持 `checkStatus`。
  - `src/renderer/pages/services.tsx`
    - 新增 `backgroundStatus`、`serviceStatus`、`serviceRunning`。
    - 后台服务的详情页提供启动、停止、重启、查看状态，并显示失败提示。
    - 对话框新增类型、状态命令、环境变量和 PATH 目录。
  - `src/renderer/dock/*`：边缘面板改用 `serviceStatus` 和 `serviceRunning`，后台服务的启动、停止命令失败时也会显示红点。
- 测试
  - 新增 `tests/service-background-schema.test.ts`（已加入 `test:task-schema`）。
  - `tests/service-runner.test.ts` 新增后台服务与环境变量用例。
  - 其他测试补上新字段，schema 版本断言从 16 改为 17。

## Checklist

- [x] 新建服务预填项目目录
- [x] 非交互执行加登录环境缓存，消除 zsh 报错
- [x] 日志渲染优化与上限说明
- [x] schema 17、契约、存储、运行器、主机、Mock
- [x] 服务页和边缘面板 UI
- [x] 需求修订（SERVICE-R14、R18、R27、R31，新增 R38—R41）
- [x] typecheck、build、共享 Mock 预览
- [x] 用户运行测试：`test:task-schema`、`test:contracts`、`test:core`、`test:desktop`（2026-10-24 用户确认通过）
- [ ] 用户在应用内手动验收

## Validation

已执行：
- `npx tsc --noEmit`、`npm run build` 通过。
- 用 esbuild 打包一个探针脚本，验证 `readLoginEnvironment` 加 `-c`：PATH 有 36 条，能找到 node、brew、pyenv，stderr 为空，读取环境用了约 2.5 秒。
- 测试用的后台进程靠 `exec -a` 给 `sleep` 起唯一名字，已确认在 macOS 的 `/bin/sh` 下可用。匹配时用 `[r]eipanel-…` 这种方括号写法，免得 `pgrep`/`pkill -f` 匹配到执行它们的那个 shell；已确认能找到并停掉这个进程。
- 内置浏览器、共享 Mock 中验证：
  - 后台服务的列表和详情状态（运行中、未运行）。
  - 停止后变为“未运行”；查看状态会把命令和输出追加到日志；启动后恢复“运行中”，端口显示监听中。
  - 编辑对话框有类型、状态命令、环境变量、PATH 目录；改成后台但没有停止命令时会提示。
  - 新建服务预填“（项目目录）”，创建后运行目录就是项目目录。
  - 刷新后控制台没有错误。
- 预览脚手架补充了 `dock`、`didaImport`、`envApplied` 的空实现，主窗口现在依赖这些接口。

未执行：
- 所有涉及 SQLite 的测试套件（会创建或迁移数据库，由用户运行）。
- 真实应用中的后台脚本和端口检查。

## Implementation Log

**Impact analysis**：服务的执行方式改变，所有服务都会受影响：命令改为非交互执行，环境来自缓存的登录环境。schema 17 只增不改，旧服务都变为前台、没有额外变量。主窗口和边缘面板的服务状态改用新的共用函数。

**Regression risks**
- 依赖 `.zshrc` 里函数或别名的启动命令（如 `nvm use 18 && npm run dev`）会失败，需要改写，例如直接写 node 的路径，或把版本写进 `.nvmrc` 后由 PATH 决定。
- 登录环境按 shell 缓存，修改 `.zshrc` 后要重启应用才生效。
- 后台服务的启动命令如果其实是前台命令，60 秒后提示，但不会被终止，需要用户自己停止或改类型。
- 遗留进程的停止命令不带服务自己的环境变量，因为运行记录里没有保存。
- 后台进程如果继承了启动命令的输出管道（没有重定向），reiPanel 退出后它再写输出可能收到 SIGPIPE；ssh/autossh 会忽略，其他程序不一定。启动脚本应把后台进程的输出重定向，或使用 `nohup`。自测第 4 步（启动后退出再打开）用来确认这一点。
- `content-visibility` 让屏幕外的日志行在第一次滚动到时才渲染；超长单行的高度估算可能让滚动条短暂跳动。

**Test checklist（建议自测）**
1. 运行 `npm run test:task-schema`、`npm run test:contracts`、`npm run test:core`；`npm run test:desktop` 的 schema 断言已改为 17。
2. `npm run start`（数据库升级到 schema 17）。启动一个前台服务，日志里不再出现 `can't change option` 和 gitstatus 报错；`node -v` 之类的命令仍然可用。
3. 新建服务：运行目录显示“（项目目录）”，不选目录也能创建。
4. 把 `db_tunnels.sh` 配成后台服务：启动命令 `./tunnel/db_tunnels.sh start`，停止命令 `./tunnel/db_tunnels.sh stop`，状态命令 `./tunnel/db_tunnels.sh status`，端口 54321、54325。
   - 启动后两个端口都在监听，显示“运行中”。
   - 点“查看状态”，输出追加到日志里。
   - 停止后显示“未运行”。
   - 启动状态下退出 reiPanel，不弹确认；重新打开后仍显示“运行中”，可以停止。
5. 给一个服务加环境变量 `FOO=bar` 和 PATH 目录 `./node_modules/.bin`，用自定义操作执行 `echo $FOO; which <工具>`，确认两者都生效。
6. 让一个服务持续输出几千行，日志视图滚动流畅，标题显示“（最近 3000 行）”。
