# F-P07 项目的链接与信息

更新日期：2026-10-24。

## 1. 交付状态与入口

| 项目 | 内容 |
| --- | --- |
| 文档／核心状态 | 已实现：schema 18、Worker 存取、IPC、共享 Mock |
| UI 状态 | 已接入：项目页“概览”底部的“链接与信息”区块和编辑对话框；边缘面板“链接”标签 |
| 契约／版本 | Organization 0.4.0（`ProjectsClient` 新增 `getLinks`、`setLinks`，`Project` 结构不变）；schema 18 |
| 对应需求 | [PROJECT-R41、R42](../../modules/projects.md) |
| 核心代码 | [迁移](../../../src/core/schema/0018-project-links.sql)、[TaskStore](../../../src/core/task-store.ts)（`readProjectLinks`、`storeProjectLinks`）、[契约](../../../src/contracts/organization.ts)（`projectLinkSchema`） |
| 公共入口 | `window.reiPanel.projects.getLinks`、`window.reiPanel.projects.setLinks` |
| Mock | `createMockWorkspaceClient({ initialProjectLinks: [{ projectId, items }] })` |
| 界面代码 | [project-links.tsx](../../../src/renderer/pages/project-links.tsx)、[dock-card.tsx](../../../src/renderer/dock/dock-card.tsx) |

## 2. 功能目的与范围

给项目存一组常用链接（Jira、官网、设计稿）和短文字（工单前缀之类），在项目页和边缘面板里一点就打开或复制。

不包含：图标抓取、分组、链接可用性检查、存放密钥。

## 3. 数据对象与字段

- `ProjectLink`：`{ id, kind: 'link', name, url }` 或 `{ id, kind: 'text', name, value }`。名称 1–60 字、不能换行；网址沿用备注链接的规则（http、https、mailto，最长 8192）；文字 1–2000 字。
- `ProjectLinks`：`{ projectId, items }`，最多 50 条，`id` 不能重复，数组顺序即显示顺序。
- 数据库：`projects.links_json TEXT NOT NULL DEFAULT '[]'`，CHECK 要求是 JSON 数组。旧项目升级后为空列表。

## 4. 操作

| 方法 | 输入 | 返回 | 说明 |
| --- | --- | --- | --- |
| `projects.getLinks` | `{ id }` | `ProjectLinks` | 项目不存在：`PROJECT_NOT_FOUND` |
| `projects.setLinks` | `{ id, expectedRevision, items }` | `Project` | 整表替换；内容不变时不改修订、不发事件；修订不符：`PROJECT_CONFLICT`；校验失败：`VALIDATION_ERROR` |

保存成功时发出 `project.changed`（`reason: 'updated'`），项目修订加 1，所以和改名、归档、主目录共用一个修订号。

## 5. 界面规则

- 概览：网格显示，链接显示去掉协议的地址，文字显示内容；点击链接用 `projectContent.openLink` 打开，点击文字复制。
- 编辑对话框：每行选择“链接 / 文字”，填写名称和内容，上下移动、删除；网址没有协议时补 `https://`；保存前逐行校验并在行下提示。
- 边缘面板：见 PROJECT-R42。标签选择存在 dock 窗口的 `localStorage`（`reipanel.dock-tab.<projectId>`）。

## 6. 验证

见 [mini plan](../../../ai-wiki/mini-plans/MINI-2026-10-24-project-links.md)。
