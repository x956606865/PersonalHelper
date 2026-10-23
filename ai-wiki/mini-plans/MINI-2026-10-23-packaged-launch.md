# MINI-2026-10-23-packaged-launch：打包版双击没反应

## 目标（Goals）

- 打包出的 `reiPanel.app` 代码签名有效。
- 应用已在运行时，在 Finder 双击或点 Dock 图标，一定能唤起主窗口。

## 影响范围（Files/Modules）

- `scripts/package.mjs`：打包后进行 ad-hoc 签名并校验。
- `src/main/app.ts`：新增 `showMainWindow()`，并处理 `activate`；托盘、`second-instance` 和 dock 的“在 reiPanel 中打开”统一使用它。

## 现象与根因

- **现象**：打包版经常双击后没有任何反应。
- **根因一（已复现）**：旧进程还在退出时双击，LaunchServices 报 `-600`，不会启动新进程。退出最长要等服务停止、git 命令结束，约 10 秒（`QUIT_STOP_DEADLINE_MS`），这段时间里双击都会失败。应用代码无法改变这一点。
- **根因二（隐患）**：`osxSign: false` 时，packager 改写了 Electron.app 但没有重新签名。`codesign --verify` 报 `code has no resources but signature indicates they must be present`，签名标识仍是 `Electron`。每次重新打包都覆盖同一路径时，macOS 对无效签名的处理不可预测。
- **根因三（隐患）**：主进程没有监听 `activate`。macOS 会把对运行中应用的再次打开交给 `activate`，而不是 `second-instance`。另外，原 `second-instance` 只做 show/focus，不会恢复最小化的窗口。

## 追加排查（2026-10-23，用户复测后）

签名修复后，在 Finder 里双击仍然无效，Dock 菜单里“退出”也很慢。用 `/usr/bin/log stream --level debug` 抓取用户复现时的日志（注意：zsh 里的 `log` 是内置命令，必须写全路径）：

- **双击无效的真正原因**：Finder 打开时报错 `LSCopyDefaultApplicationURLForURL() => error "该文件不存在。"`，同时有 `getattrlist(...) = 2`，之后没有发出任何启动请求。
  - packager 的 `overwrite: true` 每次都会删除并重建 `out/reiPanel-darwin-arm64`。
  - 已打开的 Finder 窗口仍引用被删掉的旧应用包，所以双击静默失败。
  - `open` 按路径重新解析，因此不受影响。
- **Dock 退出慢**：
  - Dock 在 18:55:22.788 发出 `aevt,quit`。
  - 转发 Apple Event 的系统服务 appleeventsd 查找应用端口花了 4.6 秒。
  - 应用收到后约 70 ms 就退出了。
  - 这属于系统侧的问题，应用代码无法处理。⌘Q 在应用内部直接退出，所以很快。
- **修复方式**：packager 改为输出到 `.cache/package-staging`，再用 `rsync -a --delete` 同步进现有的 `out/reiPanel-darwin-arm64/`，最后在目标位置签名并校验。这样应用包目录不会被删除重建，Finder 的引用一直有效。

## 修复方式

1. 打包后对整个应用包执行 `codesign --force --deep --sign -`，再执行 `codesign --verify --deep --strict`，校验失败就让打包失败。不使用 osx-sign 的 `identity: '-'`，因为它默认开启 hardened runtime，ad-hoc 签名下可能触发库校验问题。
2. `showMainWindow()` 的行为：没有主窗口就新建，有就恢复最小化、显示并聚焦，同时返回该窗口。
   - `activate` 和 `second-instance` 共用 `reopen`，以下情况跳过：首个窗口创建之前、退出中（`closing`）、smoke 运行时。
   - 跳过首个窗口之前的触发，是为了避免与启动流程重复建窗。

## Checklist

- [x] package 脚本加入签名与校验
- [x] 主进程加入 `activate`，统一 `showMainWindow`
- [x] typecheck
- [x] 用户授权后执行 `npm run package`
- [ ] 用户手动验证（见下方自测清单）

## Validation

- 已执行：
  - `npm run typecheck` 通过；`node --check scripts/package.mjs` 通过。
  - 对现有应用包的副本执行同样的签名命令：`valid on disk`、`satisfies its Designated Requirement`，标识变为 `dev.reipanel.desktop`。
  - 签名后的副本用 `open` 启动，约 3 秒后渲染进程起来，退出正常。
- 复现记录：退出后 0.3 秒调用 `open`，报 `-600`，没有新进程；冷启动 4 次全部正常。
- 经用户授权执行了 `npm run package`，结果如下：
  - 打包成功，脚本内的签名校验通过；
  - 手动执行 `codesign --verify --deep --strict`：`valid on disk`、`satisfies its Designated Requirement`，标识为 `dev.reipanel.desktop`，flags 为 `adhoc`；
  - 用 `open` 启动，约 3 秒后渲染进程起来；
  - 运行中再次 `open`，返回 0，仍是同一个进程，没有启动第二个实例。
- 改成 staging + rsync 之后，经用户授权再次执行了 `npm run package`：
  - 打包前后，`out/reiPanel-darwin-arm64` 和 `reiPanel.app` 的 inode 相同（621660919 / 621660921），`app.asar` 已更新为新构建；
  - `codesign --verify --deep --strict` 通过；
  - `diff -rq` 确认 Resources 与 staging 一致；
  - 用 `open` 启动正常，约 2 秒后渲染进程起来，退出正常。
- 未执行：`test:packaged` / `test:desktop:packaged`。“最小化后双击恢复”没有自动验证，因为读取窗口状态的 System Events 调用卡在权限上，需要手动确认。

## Implementation Log

### 实施结果（2026-10-23）

**Impact analysis**

- 打包产物的签名从“无效的链接器签名”变为“有效的 ad-hoc 签名”。
- 打包脚本多一步签名，耗时略增；签名校验失败时，打包直接失败。
- 主窗口的唤起入口统一为 `showMainWindow()`。
  - 托盘“显示 reiPanel”行为不变，只是新建窗口后也会 show/focus。
  - `second-instance` 现在也会恢复最小化窗口、在没有主窗口时新建。

**Regression risks**

- 改变签名后，macOS 可能把它当作新应用，重新询问一次辅助功能、文件夹访问等隐私权限。
- `activate` 在应用启动或切回前台时也可能触发。已有窗口时只会 show/focus，会把最小化的主窗口恢复出来。
- 退出过程中双击仍然无效（`-600`），属于系统行为。
- 打包时如果旧应用仍在运行，rsync 会直接替换它正在使用的文件，运行中的旧进程可能出错。重新打包前应先退出应用。
- 打包会在 `.cache/package-staging` 多保留一份产物（约 364MB，该目录已被 gitignore）。

**Test checklist（建议自测）**

- [ ] `npm run package` 成功，`codesign --verify --deep --strict out/reiPanel-darwin-arm64/reiPanel.app` 无输出。
- [ ] 冷启动双击能打开。
- [ ] 应用运行时最小化主窗口，再在 Finder 双击或点 Dock 图标，主窗口恢复。
- [ ] 主窗口在其他桌面空间时双击，切换过去并聚焦。
- [ ] 退出、等 Dock 图标消失后再双击，能正常打开。
- [ ] 托盘“显示 reiPanel”正常；dock 面板的“在 reiPanel 中打开”正常。
