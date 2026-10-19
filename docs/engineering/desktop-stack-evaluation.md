# 桌面技术选型比较

核对日期：2026-10-19  
状态：用户已选择 Electron + React + TypeScript。本文保留选型依据与替代方案比较；随后已完成 Electron + better-sqlite3 的[本机技术验证](storage-spike.md)及[真实普通任务核心](task-core.md)，尚未进行框架间性能比较。完整设计见[核心架构](core-architecture.md)与[数据存储](data-storage.md)。

## 1. 选型依据

reiPanel 当前只支持 macOS，在本机保存数据，需要文件读写、env 外部修改检测、服务进程管理、持续日志和菜单栏入口。界面需要日历拖拽、任务列表、Markdown 与附件编辑、多种表单和清晰的状态反馈。

用户已说明 UI 开发者熟悉不同技术，应重点考虑 UI、交互和动效质量。核心由 Codex 开发，UI 和交互由其他开发者承担，每个功能需要完整对接文档。团队分工不强制要求某一种语言，也不要求部署独立服务。

Electron 是桌面框架，Python 和 Go 是语言，实际需要比较“宿主框架 + UI 技术 + 核心语言”的完整组合。

## 2. 已确认选型与理由

**已确认：Electron + React + TypeScript。** 核心采用 TypeScript／Node.js 并独立于 React 组件，具体运行结构见[核心架构草案](core-architecture.md)。

这是针对 reiPanel 的工程判断：目前功能包含多种复杂编辑和信息管理界面，采用 Web UI 便于组合这些交互；Electron 的固定浏览器运行时也便于 UI 团队围绕统一环境验证。代价是随应用分发浏览器和 Node 运行时，需要接受并实测其资源开销。Electron 的架构事实见[官方简介](https://www.electronjs.org/docs/latest/)。

选型时也比较了偏重原生 Mac 体验的 SwiftUI／AppKit，以及利用系统 WebView 的 Tauri 和 MyGo。用户已在这些取舍基础上选择 Electron，后续围绕该技术栈细化；下表中的替代方案定位保留为比较记录。

这不是对界面质量的绝对排名。好看的界面和流畅动效还取决于布局、输入响应、数据量、渲染方式和设计执行；不能由 Go、Rust 或 JavaScript 这一个因素决定。

## 3. 完整方案对比

表内“适合程度”和“主要代价”是结合项目需求的判断；框架能力由后面的官方资料支持。

| 方案 | 核心与 UI | 对 reiPanel 的适配 | 主要代价／需验证项 | 当前定位 |
| --- | --- | --- | --- | --- |
| Electron + React／TypeScript | Node／TypeScript 核心，Chromium 中的 Web UI | 适合自定义工作台、多编辑器、拖拽及复杂状态交互；两边可共享契约类型 | 浏览器运行时开销；持续日志、长列表与主进程工作不能拖慢 UI | 已选择 |
| Swift + SwiftUI／AppKit | Swift 核心模块，Apple UI 框架 | 适合强调 Mac 系统手感、窗口、键盘与原生控件的产品 | 日历、富编辑和复杂自定义控件仍需具体选型，可能混合 AppKit | 原生体验优先时首选 |
| Tauri 2 + React／TypeScript | Rust 核心，系统 WebView 中的 Web UI | 保留 Web UI 设计方式，原生能力集中在核心 | Rust／TS 双语言契约；目标 macOS 上的 WebKit 编辑、拖拽与动画兼容性 | 重视包体和资源时的主要替代 |
| MyGo + React／TypeScript | Go 核心，系统 WebView；也可走 Go UI 路线 | Go 与 UI 分工清晰，生成的 TS 客户端适合交接；Web 路线可沿用 Web 编辑器 | 需验证选定版本的绑定、退出流程、日志流、打包与 WebKit 表现；目前没有 reiPanel 实测 | Go 路线的直接候选 |
| Wails + React／TypeScript | Go 核心，系统 WebView 中的 Web UI | 同样适合 Go 核心与 Web UI 协作 | v2／v3 能力必须分别核对，尤其菜单栏、生命周期及版本状态 | Go 路线的另一候选 |
| Python + PySide6／Qt Quick | Python 核心，QML／Qt UI | 可以实现桌面工具和丰富动效；已有 Python 核心资产时有价值 | QML／Python 对接、部署及 Mac 细节需验证；当前项目没有需要复用的 Python 实现 | 可行，当前不作为默认方案 |

## 4. 各方案的关键事实与判断

### Electron

Electron 的主进程提供 Node.js 环境，renderer 负责页面，preload／contextBridge 用于受控通信。对本项目建议只暴露具名的业务能力，例如请求应用某组 env 配置；不向页面开放任意文件读写或原始 IPC 通道。参考[进程模型](https://www.electronjs.org/docs/latest/tutorial/process-model)及[上下文隔离](https://www.electronjs.org/docs/latest/tutorial/context-isolation)。

“核心与 UI 分开”可以通过模块和接口实现，不必一开始加入 Python 服务或 Go sidecar。若未来测得计算或隔离需求，再考虑 worker／独立进程；不能把复杂业务都同步塞进桌面主线程。

### SwiftUI／AppKit

SwiftUI 提供声明式界面和动画，并允许与 AppKit 混用；菜单栏入口有 MenuBarExtra。参考[SwiftUI 官方介绍](https://developer.apple.com/swiftui/)和[MenuBarExtra](https://developer.apple.com/documentation/swiftui/menubarextra)。

对本项目可把业务规则、存储和服务管理放进独立 Swift 模块，以协议、异步方法和事件流对接 UI。选择原生路线不影响人员分工，也不必为了分工再跨语言。复杂控件和跨版本表现仍需要原型验证。

### Tauri

Tauri 使用 Rust 核心和系统 WebView，macOS 为 WKWebView；前端可以调用核心命令，也有事件能力，系统托盘另有官方支持。参考[进程模型](https://v2.tauri.app/concept/process-model/)、[调用 Rust](https://v2.tauri.app/develop/calling-rust/)及[系统托盘](https://v2.tauri.app/learn/system-tray/)。

不捆绑完整浏览器有利于缩减分发负担，但不能据此保证 reiPanel 的实际内存或动画帧率。核心类型与 TS 类型也不会因为使用 `invoke` 就自动完全一致，需要统一契约和生成／校验机制。

### MyGo

用户记忆中的名称确实对应一个 Go 桌面框架：[egoist/mygo](https://github.com/egoist/mygo)。它有系统 WebView 和 Go 自绘 UI 两条路线；Web 路线支持从 Go 生成 TS 客户端。macOS Web 路线使用 WKWebView，并有菜单／托盘、事件和流式通道相关能力。参考[官方文档](https://mygo.egoist.dev/docs)及[架构说明](https://mygo.egoist.dev/docs/architecture)。

对 reiPanel 建议先评估 MyGo 的 Web 路线，便于独立 UI 开发及复杂内容编辑。其 Go 自绘 UI 不等同于 Apple 的 SwiftUI／AppKit 控件体系，不能仅凭“native”名称推定系统手感一致。目前未验证其在本项目中的稳定性，不依据官网演示数字承诺性能，也不凭框架知名度直接否定它。

### Wails

Wails 也采用 Go 与 Web UI 的组合。核对时官方 FAQ 写明：v3 仍为 beta，桌面 API 已稳定；v2 是当前稳定发布线。不能把 v3 的菜单栏等能力直接算成 v2 已具备。参考[官方 FAQ](https://v3.wails.io/faq/)及[v3 系统托盘](https://v3.wails.io/features/menus/systray/)。

如果选择 Go，应拿 MyGo 与明确版本的 Wails 对比同一组场景，而不是把所有 Go 框架合成一个“Go 方案”。

### Python／Qt

PySide6 提供部署工具 `pyside6-deploy`，使用 Nuitka，支持输出 macOS `.app`；Python 可以做独立桌面应用。参考[Qt 官方部署文档](https://doc.qt.io/qtforpython-6/deployment/deployment-pyside6-deploy.html)。

本项目的核心主要是日期规则、数据管理、文件操作和进程协调，目前未发现必须依赖 Python 生态的计算需求。因此不建议仅为了“有后端”而加一层 Python。若最终 UI 仍选 Web，再附加 Python 运行时意味着需要维护额外通信、进程退出和打包链路；只有实际收益明确时才采用。

## 5. 数据存储建议

建议优先评估 SQLite 保存结构化数据，附件与 env 原始备份使用受管理的本机文件。理由是单机使用，并且任务、清单、项目和来源关联需要一致更新；SQLite 的官方适用场景也包含桌面应用文件格式和本机应用存储。参考[SQLite 适用场景](https://www.sqlite.org/whentouse.html)。

后续讨论已确认 SQLite 优先使用 better-sqlite3，受阻再考虑内置 node:sqlite。具体版本、表结构、迁移和附件清理策略见[存储草案](data-storage.md)；附件复制和 env 明文保存已确认。SQLite 的原子事务不能替代对外部 `.env` 写入和进程操作的失败处理。整体导出／备份暂缓不影响 env 原始备份需求。

## 6. 如何验证 UI 与工程适配

技术栈选定后，建议在 Electron 中先做一组小型验证。以下是提议的验证范围，尚未执行，也未确定其为下一开发阶段。

| 验证场景 | 观察内容 |
| --- | --- |
| 今日任务列表 | 滚动、快速勾选、拖动排序、保存失败后的状态恢复，键盘焦点是否稳定 |
| 月／日日历 | 拖动改期、跨天内容、重复日程范围选择，以及密集数据下的响应 |
| Markdown 编辑 | 中文输入法、粘贴、图片、附件、长文输入和光标体验 |
| env 编辑 | 文本／表格切换、冲突选择、外部修改提示；使用临时文件验证写入失败 |
| 服务日志 | 使用可控测试进程持续输出，观察列表增长、滚动、订阅取消和重启后的隔离 |
| 桌面行为 | 菜单栏呼出、关闭窗口／Cmd+Q／菜单退出、取消退出后继续运行 |
| 分发 | 在目标 Mac 上打开已打包应用，检查路径、权限与运行时依赖 |

验证使用目标 Mac 和可重复的内容／输入脚本，并记录构建模式、应用及子进程总资源、测试版本，不将其他硬件的宣传数字当成本项目指标。

## 7. 尚未决定

- React 组件、编辑器、日历、样式与动效库，以及具体视觉方向。
- 是否把包体、常驻资源设为硬性指标，以及可接受预算。
- 框架和编辑／日历等依赖的固定版本、最低 macOS 版本及分发方式。
- 首版范围、验证顺序与实现排期。

Electron + React + TypeScript 已记为 TECH-001。当前正细化核心线程、模块与 SQLite 方案；实际目录、依赖版本、开发命令与打包流程待实现时建立，目前没有可运行命令。
