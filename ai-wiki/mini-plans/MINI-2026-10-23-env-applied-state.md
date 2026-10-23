# MINI-2026-10-23-env-applied-state：显示 env 当前应用的配置

## 目标（Goals）

- env 页面能看到每个目标文件当前应用的是哪几套配置；如果文件在应用后被外部改过，要能看出来。
- 边缘面板的项目速览里也能看到这个状态。

## 背景与决策

- env 核心不记录“应用了哪些配置”：准备阶段选的配置只放在内存里，`env_operations` 表只存目标文件内容的哈希。
- 用户选择：记录存为本地 JSON 文件，不改数据库。外部修改要显示为“已被外部修改”。

## 影响范围（Files/Modules）

- `src/contracts/env-applied.ts`、`src/client/env-applied-client.ts`（新增）：记录的 schema、IPC 通道 `env:get-applied`、客户端。
- `src/main/env-host.ts`：记下每次准备所选的配置，提交成功（`committed` 且 `matchesIntended`）后调用新端口 `written`。
- `src/main/env-applied-store.ts`（新增）：`userData/env-applied.json` 的读取和串行写入。
- `src/main/json-file.ts`（新增）：从 `dock-store.ts` 抽出的 JSON 读取与原子写入，两处共用。
- `src/main/app.ts`：
  - `written` 端口：读取目标当前的哈希并写入记录，然后补发一次 `env.changed`；
  - `env:get-applied` IPC。
- `src/preload/index.ts`、`src/contracts/desktop.ts`：bridge 新增 `envApplied`。
- `src/renderer/pages/env.tsx`：
  - 新增 `appliedState()`、`useEnvApplied()`；
  - 左侧目标列表显示应用状态；
  - 配置卡片头部显示状态行；
  - 应用中的配置标出“应用中”徽标。
- `src/renderer/dock/dock-card.tsx`、`dock.css`：速览新增 env 栏，只读。
- `docs/modules/env.md` ENV-R20，`docs/modules/projects.md` PROJECT-R40。

## Checklist

- [x] 主进程记录应用与恢复
- [x] env 页面显示状态与“应用中”徽标
- [x] 边缘面板显示 env 状态
- [x] typecheck、契约测试、核心测试
- [ ] 用户在应用内手动验收

## Validation

- 已执行：
  - `npm run typecheck` 通过。
  - `npm run test:contracts`：362/362 通过，新文件已加入浏览器打包检查。
  - `npm run test:core`：371 条中 370 条通过。新增的 `ENV-R20` 测试和 dock-store 回归测试都通过；唯一失败的是 `subtasks.test` 的 schema 断言，来自提交 67c5b9d，与本次无关。
- 说明：新增测试是在实现之后补的，没有先确认它会失败。
- 未执行：应用内手动验收、`test:smoke` / `test:desktop`。

## Implementation Log

### 实施结果（2026-10-23）

**Impact analysis**

- 只有通过 reiPanel 成功应用或恢复之后才会写记录；没有改动数据库，也没有改动 env 核心的契约（`env-wire` 和 mock 均未改）。
- 主进程在写完记录后补发一次 `env.changed`：核心的广播早于记录写入，补发能让各个窗口重新读取。各视图会因此多刷新一次。
- 侧栏的每个目标按钮会各自读取配置列表和应用记录，目标较多时请求会增加。

**Regression risks**

- 准备的记录只保存在主进程内存里。如果结果为 `unknown`，之后通过 `getOperation` 确认为成功，只要主进程没有重启，仍会补上记录；应用重启后再确认的，不会补记录，界面会显示为“外部修改”。
- 在 reiPanel 之外把文件改回与应用时完全相同的内容，仍然会显示为“应用中”，因为判断依据只是内容哈希。
- 记录文件损坏时视为没有记录，界面显示“还没有通过 reiPanel 应用过”。
- `dock-store.ts` 改为使用共用的 `json-file.ts`，已有测试通过。

**Test checklist（建议自测）**

- [ ] 应用单套配置后，左侧列表和卡片头部都显示“应用中：配置名”，该配置有“应用中”徽标。
- [ ] 多套组合应用后，按合并顺序显示“A + B”。
- [ ] 用编辑器修改目标 .env 后，显示“上次应用：…，之后已被外部修改”，徽标消失。
- [ ] 恢复原始内容后，显示“当前是原始内容”。
- [ ] 应用后修改或删除某套配置，名称后出现“（已改动）”或显示“已删除的配置”。
- [ ] 重启应用后状态保留。
- [ ] 边缘面板速览里出现 env 栏，状态与 env 页一致；没有接管 env 的项目不显示这一栏。
