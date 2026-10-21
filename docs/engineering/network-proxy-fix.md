# 修复：联网下载不走系统代理

更新日期：2026-10-21。影响作品发售日历读取（`releases.refresh`）与节假日更新（`holidays.refresh`）。

## 现象

开着系统代理时，作品发售读取一直返回 `network`（界面显示“网络连不上”），而浏览器能正常打开 Google 日历。

## 根因

两项下载都在任务 Worker（`node:worker_threads`）里用 Node 自带的 `fetch` 发出。Node 的 HTTP 栈不读取 macOS 系统代理（含 PAC／自动配置），也不会默认使用 `HTTPS_PROXY`，于是直连 `calendar.google.com`，在需要代理的网络中失败。节假日源在国内可直连，所以此前没有暴露。

## 修复方式

Worker 不再自己联网，而是把请求转给主进程，由 Electron 的 `net.fetch`（Chromium 网络栈，默认会话，跟随系统代理）执行：

| 层 | 代码 | 责任 |
| --- | --- | --- |
| 消息 | [net-fetch-wire.ts](../../src/contracts/net-fetch-wire.ts) | Worker→主进程 `fetch`／`fetch-abort`；主进程→Worker `fetch-head`／`fetch-chunk`／`fetch-end`／`fetch-error`，全部严格校验 |
| Worker | [bridged-fetch.ts](../../src/core/bridged-fetch.ts) | 提供标准 `fetch`，返回由转发分块组成的 `Response`；中止和取消会通知主进程 |
| 主进程 | [net-fetch-relay.ts](../../src/main/net-fetch-relay.ts) | 只转发 HTTPS GET（`net.fetch` 也能读 `file:` 与自定义协议，必须拦住）；只回传 `content-length`／`content-type`；不带 cookie；32 MB 硬上限；失败只报“失败”，不带 URL |
| 接线 | [task-core.ts](../../src/main/task-core.ts)、[tasks-worker.ts](../../src/core/tasks-worker.ts)、[app.ts](../../src/main/app.ts) | `TaskCore` 新增可选 `fetch`；传入时 Worker 通过 `workerData.netFetch` 启用转发；应用传入 `net.fetch` |

两个刷新模块本来就接受注入的 `fetcher`，所以 15 秒超时、10 MB 上限、日历格式判断、失败分类和“日志不含地址”都没有改动，仍在 Worker 内按原逻辑执行。

不使用 `undici` 的 `ProxyAgent`：需要新增依赖，且不支持 PAC。

## 影响范围（Impact analysis）

- 应用内的作品发售与节假日下载改走主进程网络栈，遵循系统代理；直连网络下行为不变。
- `taskWorkerMessageSchema` 新增两种 Worker 消息；未启用转发的 `TaskCore`（测试与夹具）收到它们会按原规则判定 Worker 故障。
- 未传 `fetch` 的 `TaskCore` 不启用转发，Worker 仍用全局 `fetch`：现有测试和替换全局 `fetch` 的夹具（如 `holiday-http-worker`）行为不变。
- 没有新增依赖，没有改数据库、契约版本或渲染端。

## 可能回归点（Regression risks）

- 下载数据经主进程中转，多一次跨线程复制；日历文件通常远小于 10 MB，影响可忽略。
- `net.fetch` 使用默认会话：若以后给默认会话加 `webRequest` 拦截，会影响这些请求。
- 节假日源若出现跳转，`redirect: 'error'` 由 Chromium 执行，失败仍归为 `network`，与之前一致。
- `releases.refresh` 的 IPC 请求超时是 10 秒，而下载超时是 15 秒；走代理变慢时，界面可能先得到“结果不确定”，再通过重新读取看到最终结果。这是原有设定，本次未改。

## 验证

已执行：

- `npx tsc --noEmit`、`npm run build` 通过；打包后的主进程与 Worker 都包含转发代码。
- 新增 `tests/net-fetch-relay.test.ts`（已加入 `test:core`，不用数据库）单独运行 2 项通过：响应状态、头和分块正文完整还原且只转发两个头；网络失败与非 HTTPS 地址均表现为不含 URL 的 `TypeError`，且不会调用 `net.fetch`；Worker 侧中止会取消主进程请求。

未执行（会创建或打开 SQLite，按协作规则由你运行）：

```bash
npm run test:core
```

```bash
npm run test:contracts
```

以及真实应用里的代理验证。

## 建议自测（Test checklist）

1. 保持系统代理开启，`npm run start` 后在设置 → 作品发售点“立即读取”，应得到“读取成功，共 N 个事件”。
2. 关闭代理且网络无法直连 Google 时再读取，应显示“网络连不上”，日历条目保留。
3. 设置 → 节假日数据 → 检查更新，在有代理和无代理时都能完成。
4. 运行 `npm run test:core` 与 `npm run test:contracts`，确认原有用例全部通过。
