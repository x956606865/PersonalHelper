# Electron / better-sqlite3 最小技术验证

验证日期：2026-10-19（Asia/Taipei）  
状态：原技术验证阶段在本机 arm64 通过，保留 better-sqlite3。本文保存该阶段证据；普通任务随后已[接入真实核心](task-core.md)，下面运行命令与代码入口已同步到当前版本。

## 1. 结论与边界

已贯通 React → sandboxed preload → Electron 主进程 → Node Worker → better-sqlite3。数据库连接只在 Worker 中创建，主进程只负责宿主、路由、诊断报告与退出收尾。开发目录和 ASAR 打包应用均通过验证；Finder 手动退出再重开也保留了验证数据。

**发现并处理了真实安装问题：普通 `npm ci` 会误触发 better-sqlite3 的 node-gyp 编译。当前项目请用 `npm run setup` 安装。** 具体原因、处理和复现结果见第 4 节。安装流程的修复没有更换数据库驱动，也没有升级全局 Node/npm。

该验证阶段只交付诊断骨架，没有实现任务、日期规则、env、服务或附件能力；后续普通任务实现另见真实核心报告。诊断表不是生产 schema，不能把这次验证视为全部架构或业务接口已经冻结。未加入 ORM、第二个数据库适配器、HTTP 后端或正式 UI 框架。

## 2. 已验证环境与固定依赖

| 项目 | 实测版本／环境 |
| --- | --- |
| Mac | macOS 27.0，Build 26A428，arm64 |
| 开发工具 | Node 22.20.0，npm 10.9.3 |
| Electron | 44.9.0 |
| Electron 内置 Node / Chromium | 24.22.0 / 152.0.7977.167 |
| better-sqlite3 / 实际 SQLite | 13.0.3 / 3.53.4 |
| React / React DOM | 19.3.1 |
| TypeScript / esbuild | 7.0.2 / 0.28.2 |
| 打包工具 | @electron/packager 20.3.0 |

直接依赖使用精确版本，传递依赖由根目录 `package-lock.json` 固定。类型定义版本见 [package.json](../../package.json)。当前构建只验证本机 arm64；Xcode 已安装，但受控安装流程没有调用原生编译。

## 3. 运行与复现

在仓库根目录执行：

```sh
npm run setup
npm run typecheck
npm run test:smoke
npm run package
npm run test:packaged
```

打开开发诊断窗口：

```sh
npm run start:spike
```

原验证产物为 `out/reiPanel Storage Spike-darwin-arm64/reiPanel Storage Spike.app`，其 Finder 结果保留在本报告。当前打包产物为 `out/reiPanel-darwin-arm64/reiPanel.app`，默认打开任务核心页；`test:packaged` 带诊断参数启动同一产物。关闭窗口或 Cmd+Q 退出应用。当前没有菜单栏常驻入口和服务退出确认，因为这些正式功能尚未实现。

`test:smoke` 和 `test:packaged` 各自创建一个空的独立数据目录，再启动两个真实 Electron 进程。每次等待 React 显示结果并经 preload 确认后才保存报告和退出；脚本核对全部检查成功、运行方式正确、相同持久化标识及计数 1 → 2。它们不是普通 Node 脚本加载 SQLite 的替代测试，也不依赖浏览器中的 Mock。

| 内容 | 路径／行为 |
| --- | --- |
| 开发窗口数据 | `.spike-data/development/data/spike.sqlite` |
| 自动验证数据 | `.spike-data/development-*`、`.spike-data/packaged-*`，每次新目录 |
| Finder 启动数据 | `app.getPath('userData')`：本机为 `~/Library/Application Support/reiPanel Storage Spike` |
| 诊断报告 | 各数据目录的 `latest-report.json`；自动测试另留 `launch-1/2.json` 和对应日志 |
| 下载缓存 | `.cache/npm`、`.cache/electron` |
| 可追踪验证摘要 | [本轮验证证据](evidence/storage-spike-2026-10-19.json) |

这些位置专用于验证，不使用未来正式 reiPanel 的数据目录，不读取真实任务、项目 env、附件、来源账号或服务。诊断检查会写入并清理测试记录，每次应用启动将验证计数加一；重复读取报告不会再写数据库。验证产物、缓存和数据库都被 `.gitignore` 排除。

## 4. 安装问题与解决方式

实际过程是：首次 `npm install` 成功，better-sqlite3 包内已有 `prebuilds/darwin-arm64.node`；但从生成的锁文件执行干净 `npm ci` 时，npm 10.9.3 合成了 `node-gyp rebuild` 安装步骤，即使包声明了 `gypfile: false`。该步骤在当前受限执行环境尝试写入全局 node-gyp 缓存时失败。上游记录了相同的锁文件安装行为，因此不能把首次安装成功当作干净安装已验证。[better-sqlite3 #1516](https://github.com/WiseLibs/better-sqlite3/issues/1516)、[npm #9837](https://github.com/npm/cli/issues/9837)。

[setup.mjs](../../scripts/setup.mjs) 将安装固定为三个步骤：

1. `npm ci --ignore-scripts` 按锁文件进行干净安装，避免 npm 合成的多余编译步骤。
2. 检查本机架构的 better-sqlite3 预编译文件存在；没有则停止，不悄悄切换驱动。
3. 显式运行当前依赖集合需要的 esbuild 安装脚本与 Electron 下载脚本。Electron 44 的 npm 包在首次使用时才下载二进制，本项目提前完成下载，缓存放在项目内。

随后在真正的 Electron Worker 中完成加载及数据库验证，不仅检查文件存在。`npm run setup` 已从空的依赖安装结果成功执行，之后重新完成开发版和打包版测试；没有运行 `electron-rebuild` 或本地编译 SQLite。

这不是对所有依赖永久禁用脚本：`.npmrc` 没有全局设置 `ignore-scripts`。以后增减依赖或升级工具，需要审查它们的安装步骤并调整 setup；不要把未审查的新依赖安装需求交给这里的两个固定脚本猜测。普通 `npm ci` 的问题仍存在于本轮工具组合，不将其写为已被上游修复。

另外，首次 Electron 下载尝试写系统缓存受到限制，已改用该版本安装器实际支持的 `electron_config_cache`；受限执行环境启动 GUI 出现 SIGABRT，在允许本地 GUI 启动后正常运行。两者没有通过关闭 Electron sandbox、contextIsolation 或 webSecurity 来绕过。

## 5. 实际验证结果

| 验证项 | 实际结果 |
| --- | --- |
| 干净安装 | `npm run setup` 通过；普通 `npm ci` 的失败及处理见上文 |
| TypeScript | `npm run typecheck` 通过 |
| 构建／打包 | 主进程、preload、Worker、React 构建通过，生成本机 `.app` |
| Worker 加载 | threadId=1；better-sqlite3 预编译原生库在 Worker 中成功加载 |
| 配置 | WAL、foreign_keys=ON、synchronous=FULL、busy_timeout=2000ms 实际值符合预期 |
| 基本数据操作 | 插入、读取、更新、删除验证通过 |
| 约束 | 非法外键、重复唯一值和非法 CHECK 值分别被拒绝 |
| 事务失败 | 前一步已插入、后一步触发外键错误时，前一步插入一起回滚 |
| 迁移 | v1→v2 成功、重复执行无变化；故意失败的 v3 不留下表或版本变化 |
| 新版 schema | 模拟较新版本时拒绝迁移；验证结束后原版本保持不变 |
| 关闭／重开连接 | 数据标识和计数保持；integrity_check=ok |
| 两次独立开发进程 | 8/8 检查通过，计数 1→2，持久化标识相同 |
| 两次独立打包进程 | 同样通过；app.isPackaged=true |
| Finder 双击／Cmd+Q／重开 | 真实 Application Support 数据目录下同样通过；界面显示第 2 次、8/8 |

ASAR 包中保留运行代码，整个 better-sqlite3 包解包到 `app.asar.unpacked/node_modules/better-sqlite3`；实际原生文件已检查存在。`require.cache` 中的路径仍显示 `app.asar/...`，由 Electron 的 ASAR 文件访问机制映射到解包文件，不能据此判断未解包。[Electron ASAR 说明](https://www.electronjs.org/docs/latest/tutorial/asar-archives)。

本轮未验证 Intel/x64、其他 macOS 版本、Developer ID 签名与公证、其他机器上的安装分发、断电耐久性、业务数据量下的性能及服务退出竞态。当前 `.app` 是本机验证产物，不据此宣称对外分发就绪。

## 6. 代码与诊断接口

| 文件 | 责任 |
| --- | --- |
| [main/spike.ts](../../src/main/spike.ts) | 独立数据位置、单实例、窗口／IPC、Worker 生命周期、报告和退出 |
| [preload/spike.ts](../../src/preload/spike.ts) | 仅暴露 `diagnostics.read()` 和 `diagnostics.rendered()` |
| [contracts/diagnostics.ts](../../src/contracts/diagnostics.ts) | 诊断结果类型及两个固定 IPC channel |
| [core/worker.ts](../../src/core/worker.ts) | 启动验证、保留数据库连接、退出时关闭 |
| [core/diagnostics.ts](../../src/core/diagnostics.ts) | 真实数据库验证及跨启动标识 |
| [core/migrations.ts](../../src/core/migrations.ts) | 两个诊断迁移和事务化版本推进 |
| [renderer/spike.tsx](../../src/renderer/spike.tsx) | 简单诊断界面，展示成功／检查失败／初始化失败 |
| [scripts](../../scripts) | 安装、构建、启动、打包及两次进程验证 |

诊断接口无输入、无订阅：`read()` 返回本次启动的缓存结果，成功为 `{ ok: true, report }`，初始化失败为 `{ ok: false, error: { code: 'CORE_UNAVAILABLE', message } }`。其中 report 包含环境、数据库版本／位置、Worker ID、逐项检查、启动计数和持久化标识，字段以类型文件为准。`rendered()` 只供诊断页面在 React 提交后确认，主进程保存报告；自动测试模式随后退出。调用方不能指定路径、SQL、channel 或文件内容。

主进程校验发起请求的窗口、主 frame、精确页面 URL 和零参数约定，私有 Worker 返回结构也做校验。renderer 启用 sandbox、contextIsolation，禁用 nodeIntegration，禁止外部窗口与跨页面导航，设置本地资源 CSP。该骨架不提供生产业务 RPC、日志订阅或任务 Mock，不改变逐功能交付要求。

诊断迁移这里只用事务和 `user_version` 验证机制；普通任务的正式迁移已经另行实现版本／内容摘要校验，见[真实任务迁移](task-core.md#3-提交迁移与故障恢复)。所有测试表都以 `spike_` 开头，正式数据模型不应直接继承它们。

## 7. 下一步

最小技术验证后，已完成[普通任务契约与 Mock](task-foundation.md)，以及[SQLite 服务与 IPC](task-core.md)。原诊断模式继续保留作回归；完整首版范围、其他模块顺序和未定业务边界仍按需求文档讨论。
