# MINI-2026-12-01-git-ai-commit-message：Git 工作台 AI 生成英文提交说明

## 目标（Goals）

- 在 Git 工作台左侧提交说明输入框提供类似 VS Code 的 ✨ AI 一键生成 Commit Message 能力。
- **暂存区门禁**：默认仅针对暂存区（Staged）变更生成；当暂存区为空（且未勾选 `Amend`）时默认禁用生成，避免把未打算提交的工作区杂项混入说明。
- **默认英文输出**：默认生成符合 Conventional Commits 规范的英文提交说明（`<type>(<scope>): <summary>`，多文件/复杂改动自动附精简 `- ` 要点列表），并参考仓库近期 `git log` 的模块命名习惯。
- **草稿意图融合与流式控制**：若输入框已有用户随手敲的提示词（支持中文或英文短句），将其作为意图提示结合真实 Diff 扩写为规范英文 Commit Message；支持流式实时写入、中途点击停止生成，以及一键还原生成前的旧草稿。

## 架构与技术决策

- **方案选型（方案 A）**：直接复用项目内置的 `AiSettingsHost`（`src/main/ai-settings.ts`）与 `streamGeneration`（`src/main/ai-generation.ts`），无需引入新依赖或外部 CLI。
- **多凭据自动寻路**：按「已连接活跃 ChatGPT 账号 → 自定义 OpenAI 兼容服务商 → 快速决策（`decision`）绑定模型」顺序自动选取可用模型，对支持思考档位的模型自动请求低延迟档位（`minimal` / `low`）。
- **两层 Diff 分级压缩**：完整保留 `git diff --cached --name-status` 与 `--numstat` 增删统计，自动剔除锁文件（`package-lock.json` / `pnpm-lock.yaml` 等）与构建产物的冗余补丁正文，单文件补丁限高 90 行、总补丁上限 12 KB，兼顾大提交准确度与 1～2 秒首字响应速度。
- **UI 规范**：严格遵循 `AGENTS.md`，零内联 `style` 属性、零单边色条，键盘焦点与禁用态提示清晰可辨。

## 阶段进度（Milestones）

- **M1（已完成）**：暂存区 Diff 分级压缩纯函数（`src/core/git-commit-message.ts`）与 `GitRunner.collectCommitContext` 实现及先行单测。
- **M2（已完成）**：`aiActionSchema` 扩展 `generateCommitMessage`，打通 `app.ts` 与 `ai-settings.ts` 流式生成与凭据自动寻路。
- **M3（已完成）**：`git-changes.tsx` / `git.tsx` 提交框 ✨ AI 生成、自适应行数展开、流式停止与还原草稿交互及组件回归测试。
- **M4（已完成）**：桌面打包、本地 SSE 模型模拟端到端（E2E）烟测与 4 张真实截图视觉审查。

## Checklist

- [x] M1：编写 `tests/git-commit-message.test.ts` 与 `GitRunner.collectCommitContext` 测试并实现通过
- [x] M2：打通 `generateCommitMessage` IPC 与流式生成通道
- [x] M3：实现提交框 UI 按钮、禁用提示、流式回填、停止与草稿还原及组件测试
- [x] M4：完成 `npm run package`、`scripts/git-ai-commit-smoke.mjs` 与真实截图核验

## 验证记录

- `./node_modules/.bin/tsc --noEmit`：0 错误通过。
- `node scripts/test-contracts.mjs`：508 / 508 测试全部通过（含 `tests/git-commit-message.test.ts` 与 `tests/git-layout-alignment.test.tsx`）。
- `GitRunner.collectCommitContext` 集成单测（`tests/git-runner-workbench.test.ts`）：验证暂存区为空拒绝生成、锁文件补丁剔除与 `Amend` 净暂存区差异采集通过。
- `npm run package` + `node scripts/git-ai-commit-smoke.mjs`：针对打包产物的全部 5 个端到端场景（空暂存区禁用与 Hover 提示、英文 Conventional Commits 流式生成与锁文件降噪、中文草稿意图扩写与一键还原、暗色主题下中途停止生成、`Amend` 净暂存区激活）全部通过，零 CSP 违规、零单边色条，并已逐张核验 `.cache/git-ai-commit-shots/01..04` 真实截图。
