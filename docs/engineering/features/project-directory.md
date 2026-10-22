# F-P06 项目主目录

更新日期：2026-10-22。

## 1. 交付状态与入口

| 项目 | 内容 |
| --- | --- |
| 文档／核心状态 | 已实现：schema 16、Worker 存取、主进程对话框与磁盘检查、IPC、共享 Mock、选择器起始目录、Git 自动登记 |
| UI 状态 | 已接入：新建项目对话框、项目页标题下的目录行（见 [UI 交付说明](../ui-first-release.md) 第 14 节） |
| 契约／版本 | Organization 0.3.0（新增 `ProjectDirectoryClient`，`Project` 结构不变）；schema 16；Git、Env、Services 的选择器输入新增可选 `projectId` |
| 对应需求 | [PROJECT-R31—R34](../../modules/projects.md) |
| 核心代码 | [迁移](../../../src/core/schema/0016-project-directory.sql)、[TaskStore](../../../src/core/task-store.ts)（`readProjectDirectory`、`storeProjectDirectory`）、[ProjectDirectoryHost](../../../src/main/project-directory-host.ts)、[wire](../../../src/contracts/project-directory-wire.ts) |
| 公共入口 | `window.reiPanel.projectDirectory`：`choose`、`get`、`set`；`window.reiPanel.git.registerProjectDirectory` |
| Mock | `createMockWorkspaceClient({ projectDirectory: { directories, missing, initial } })`；Git Mock 通过同一份目录登记 |
| 分工／最近验证 | Claude 交付核心与 UI；验证见第 11 节 |

## 2. 功能目的与范围

项目可以记录一个本机目录作为主目录（可选）。之后在项目里选择 env 文件、服务运行目录和 Git 仓库目录时，对话框从这里打开；新建项目时如果它在 Git 仓库中，自动登记该仓库。

不包含：在 Finder 中显示、按目录自动发现 env 或服务、更换主目录后自动登记 Git。

## 3. 数据对象与字段

- `ProjectDirectory`：`{ projectId, directory, state }`。`directory` 为绝对路径或 null；`state` 为 `none`（未设置）、`ok`、`missing`（目录不在了，或已变成文件）。`state` 由主进程在每次读取时检查磁盘，不存入数据库。
- `ProjectDirectorySelection`：`{ canceled, selectionId, displayPath }`，与 Git、服务的目录选择相同。
- 数据库：`projects.directory TEXT NULL`，CHECK 要求以 `/` 开头、长度至少 2、不含 NUL。旧项目升级后为 NULL。

`Project` 对象本身没有新增字段，现有读取、列表、日程投影不受影响。

## 4. 查询能力

| 方法 | 输入 | 返回 | 说明 |
| --- | --- | --- | --- |
| `projectDirectory.get` | `{ id }` | `ProjectDirectory` | 项目不存在：`PROJECT_NOT_FOUND` |

## 5. 操作能力

| 项目 | `projectDirectory.choose` | `projectDirectory.set` | `git.registerProjectDirectory` |
| --- | --- | --- | --- |
| 输入 | `{ projectId? }` | `{ id, expectedRevision, selectionId \| null }` | `{ id, projectId }`（`id` 为新登记的 ID） |
| 行为 | 打开原生目录对话框；传 `projectId` 时从该项目当前主目录打开；返回一次性令牌 | 用令牌设置主目录，`null` 清除；同一目录不改修订 | 主目录在仓库内时登记仓库根目录 |
| 成功 | 令牌（同一窗口之前的令牌作废） | `Project`，修订加 1，发出 `project.changed`/`updated` | `GitRepository`，发出 `git.changed`/`registered` |
| 失败 | 选择器不可用：`FILE_UNAVAILABLE` | 令牌失效或属于其他窗口：`SELECTION_EXPIRED`；修订不一致：`PROJECT_CONFLICT`；回包丢失：`OUTCOME_UNKNOWN` | 没有主目录、目录不存在或不在仓库里：`GIT_NOT_A_REPOSITORY`；仓库已登记：`GIT_REPOSITORY_EXISTS`（带已有登记的 `repositoryId`） |

**选择器起始目录（PROJECT-R32）**：`env.chooseTarget({ mode, projectId })`、`services.chooseDirectory({ projectId })`、`git.chooseRepository({ projectId })`。主目录存在时作为 `defaultPath`（新建 env 位置为 `<主目录>/.env`）；未设置或不存在时不传，系统用默认位置。不传 `projectId` 的旧调用行为不变。

**新建项目的顺序（PROJECT-R33）**：`projects.create` → `projectDirectory.set({ expectedRevision: 1 })` → `git.registerProjectDirectory`。后两步失败不回滚项目，只提示；`GIT_NOT_A_REPOSITORY` 不提示。

## 6. 状态与 UI 对应行为

| 当前状态 | UI |
| --- | --- |
| `none` | 标题下显示“没有设置项目目录”和“设置目录” |
| `ok` | 显示路径、“更换”、“清除”（清除前确认，说明不影响磁盘、Git 登记和 env 目标） |
| `missing` | 路径划掉，标“目录不存在”，按钮改为“重新选择”，仍可清除（PROJECT-R34） |
| 窗口重新获得焦点 | 重新 `get`，在 Finder 中移动目录后能看到变化 |

## 7. 事件与流

不新增事件。设置或清除主目录发出 `project.changed`（`reason: 'updated'`），订阅 `projects.subscribe` 即可。

## 8. 错误与恢复

见第 5 节。`set` 回包丢失时重新 `get` 核对，不重发（令牌已被消耗）。

## 9. 调用示例与 Mock 场景

```ts
const picked = await api.projectDirectory.choose();
const project = await api.projects.create({ id, name, category: 'software' });
if (picked.ok && !picked.value.canceled && project.ok) {
  await api.projectDirectory.set({ id, expectedRevision: 1, selectionId: picked.value.selectionId! });
  await api.git.registerProjectDirectory({ id: newTaskId(), projectId: id });
}
```

| 场景 | 夹具 | 结果 |
| --- | --- | --- |
| 新建并自动登记 | `projectDirectory.directories: ['/r']`，`git.repositories: [{ root: '/r', … }]` | 登记 `/r` |
| 仓库已在其他项目 | 同上，且 `/r` 已被登记 | `GIT_REPOSITORY_EXISTS` |
| 目录不存在 | `initial: { [projectId]: '/gone' }`，`missing: ['/gone']` | `state: 'missing'`；Git 登记返回 `GIT_NOT_A_REPOSITORY` |

## 10. 跨模块影响与实施结果

**影响范围（Impact analysis）**

- 数据库：schema 16 给 `projects` 加一列，只增不改；schema 版本断言同步改为 16。
- 契约：新增 `project-directory-wire.ts`、`ProjectDirectoryClient`；`chooseEnvTargetSchema`、`services.chooseDirectory`、`git.chooseRepository` 输入加可选 `projectId`；Git 新增 `registerProjectDirectory`。
- 主进程：新增 `ProjectDirectoryHost`；`EnvHost`、`ServicesHost`、`GitHost` 的选择器端口多一个 `projectId` 参数，`app.ts` 据此传 `defaultPath`。
- Mock：工作区和 Git Mock 各加一部分；`WorkspaceClient` 多了 `projectDirectory`。
- UI：新建项目对话框、项目页目录行、env／服务／Git 三处选择器传 `projectId`。

**可能回归点（Regression risks）**

- 迁移会在用户的数据库上执行 `ALTER TABLE projects ADD COLUMN`；按协作规则由用户运行。
- `app.ts` 的 env 对话框在 smoke 测试的原生选择模式下仍使用原来的固定路径，未改。
- 选择器多了一次读取主目录（Worker 请求和一次 `stat`），读取失败时静默退回默认位置。
- `projectDirectory.set` 回包与请求的项目 ID 不一致时按“结果未知”处理。

## 11. 验证与验收

| 用例 | 需求 | 结果 |
| --- | --- | --- |
| schema 16 升级保留旧数据和迁移记录，CHECK 拒绝相对路径、`/`、含 NUL | PROJECT-R31 | 已编写 `tests/project-directory-schema.test.ts`（`npm run test:task-schema`），**未运行** |
| 令牌只限本窗口、只用一次；设置／清除修订递增；目录删除后为 `missing` 且不再作为起始目录 | PROJECT-R31、R32、R34 | 已编写 `tests/project-directory.test.ts`（`npm run test:core`），**未运行** |
| 其余 schema 版本断言 15 → 16 | — | 已修改，**未运行** |
| 共享 Mock 中的新建、自动登记、已登记提示、目录不存在、重新选择、清除，以及三个选择器接受 `projectId` | PROJECT-R31—R34 | 已在内置浏览器中验证通过 |
| 真实对话框的起始目录、真实仓库的根目录解析 | PROJECT-R32、R33 | 未验证，需要真实应用 |

已执行：`npx tsc --noEmit`、`npm run build` 通过。

**建议自测（Test checklist）**

1. `npm run test:task-schema`、`npm run test:contracts`、`npm run test:core`（会在内存或临时目录创建 SQLite）；`npm run test:desktop` 的 schema 断言也已改为 16。
2. `npm run start`（数据库升级到 schema 16），新建“软件开发”项目，选择某个 Git 仓库的子目录：名称自动填为目录名，创建后提示已登记仓库，Git 标签里登记的是仓库根目录。
3. 再新建一个项目选同一仓库：提示已登记在其他项目，没有重复登记。
4. 在这个项目的 env、服务、Git 标签里打开选择器，确认从主目录开始。
5. 在 Finder 中把主目录改名，切回窗口：目录行显示“目录不存在”；选择器从默认位置打开；“重新选择”后恢复。
6. 清除主目录后，已登记的 Git 仓库和 env 目标仍在。

## 12. 已知限制与变更记录

- 主目录只在新建项目时用于自动登记 Git；之后更换不会自动登记。
- 主目录可以和 Git 仓库根目录不同（例如选了子目录）；起始目录用的是主目录本身。

| 日期／版本 | 变化 | 对 UI 的影响 |
| --- | --- | --- |
| 2026-10-22 / Organization 0.3.0、schema 16 | 首次交付 | 新接口 |
