# MINI-2026-10-24-service-log-readability：服务日志可读性

## 目标（Goals）

- 日志显示 ANSI 颜色和样式，而不是去掉颜色码后的纯文本。
- 可以只看警告和错误。
- pino、bunyan 这类整行 JSON 日志先显示消息，需要时再展开。

## 背景与决策

- 核心按 SERVICE-R33 原样保留 ANSI 颜色码，界面原来用正则去掉。
- 用户同意安装依赖。选了 anser 2.3.5（MIT，约 40 KB），没有选 ansi_up：页面 CSP 是 `style-src 'self'`，HTML 字符串里的 `style` 属性会被拦截；anser 能输出分段数据，由 React 渲染，256 色和真彩色走 React 的 `style` 属性（CSSOM，不受这条 CSP 限制）。anser 只在渲染层打包，和 react 一样放在 devDependencies。
- 16 色用主题内的 CSS 变量，亮度取中间值，浅色和深色背景都能读；黑色和白色分别映射到次要文字色和正文色，避免在对应主题下看不见。
- 级别只识别明确的写法，宁可漏掉也不误报：`[ERROR]`、`ERROR:`、`npm ERR!`、`level=warn`、行首 `error:`、JSON 的 `level`。stderr 不算错误，因为很多工具（如 vite）把普通输出写到 stderr。“构建完成，0 errors”这类小写词不会被识别。
- 需求见 [SERVICE-R42](../../docs/modules/services.md)。

## 影响范围（Files/Modules）

- `package.json`、`package-lock.json`：新增 devDependency `anser@2.3.5`。
- `src/renderer/lib/log-format.ts`（新增）
  - `lineInfo(entry)`：纯文本、级别、JSON 对象，按日志条目缓存在 WeakMap 里，筛选条件变化时不重复解析。
  - `ansiSpans(text)`：把一行拆成带类名或颜色的片段；xterm 256 色中前 16 色走主题类名。
- `src/renderer/pages/services.tsx`
  - `LogView`：搜索框旁边增加“全部 / 警告 / 错误”，筛选时显示“匹配数 / 总数”。
  - `LogLine`：渲染 ANSI 片段；JSON 行显示折叠按钮，收起时显示 `msg`/`message` 加其余字段，展开时显示格式化 JSON。
- `src/renderer/app.css`：`.log-view` 内的 ANSI 颜色变量和类名、警告和错误行左侧的色条、折叠按钮。
- 文档：`docs/modules/services.md` 新增 SERVICE-R42；`ai-wiki/external-apis.md` 记录 anser 的用法和注意点。

## Checklist

- [x] 安装 anser（用户同意）
- [x] ANSI 颜色和样式渲染
- [x] 级别筛选
- [x] JSON 行折叠
- [x] typecheck、build、共享 Mock 预览
- [x] 用户在应用内手动验收（2026-10-24 用户确认）

## Validation

已执行：
- `npx tsc --noEmit`、`npm run build` 通过。
- 用 Node 直接调用 anser，确认类名模式下各种颜色的输出：基础色、亮色、256 色（`ansi-palette-208`）、真彩色（`ansi-truecolor` 加 `fg_truecolor`）、背景色。
- 内置浏览器、共享 Mock（预览脚手架给日志快照追加了示例行）中验证：
  - 带颜色的 INFO 行、`[WARN]`、stderr 的 `ERROR`、256 色、真彩色、背景色都按预期显示；浅色和深色主题都能读。
  - 警告和错误行有左侧色条；`INFO` 行和 `0 errors` 没有被识别成警告或错误。
  - JSON 行收起时先显示消息，展开后是格式化 JSON；切换到“警告”后只剩 5 行，展开状态保持。
  - 控制台没有错误。

未执行：
- 现有测试不涉及日志视图的渲染，这次没有改核心和契约，所以没有运行测试套件。
- 真实应用中的服务输出。

## Implementation Log

**Impact analysis**：只影响服务页的日志视图（主日志和自定义操作的输出共用这个组件），不改核心、契约和日志缓冲。新增一个打包进渲染层的库。

**Regression risks**
- 颜色按行解析：如果程序开了颜色却在下一行才重置，下一行会恢复默认颜色。
- 级别识别是启发式的：不常见的格式（如 `E1024 …` 的单字母级别）只在“全部”里显示；“错误”这个词出现在普通文本中时，只有大写或位于行首加冒号才会被识别。
- stderr 行仍然整行显示为红色（原有行为）；带 ANSI 颜色的片段会覆盖这个颜色。
- 很长的 JSON 行（超过 64 KB）不折叠，按普通文本显示。
- 每行的解析结果按条目对象缓存。条目不会被修改，所以不会显示过时内容。

**Test checklist（建议自测）**
1. `npm run start`，启动一个会输出颜色的服务（如 `npm run dev` 的 vite），确认颜色正常，浅色和深色主题都清楚。
2. 让服务输出几行 `[WARN]` 和 `ERROR`，切换“警告”“错误”，确认行数和计数正确，再切回“全部”。
3. 启动一个输出 pino JSON 日志的服务（或用自定义操作 `echo '{"level":50,"msg":"boom","code":1}'`），确认收起时先显示 `boom`，展开后是格式化 JSON。
4. 在筛选状态下搜索，确认两个条件同时生效。
