# PostgreSQL 只读浏览 · macOS 打包版验收

入口为主导航「数据库」。已有自定义导航的用户可在「设置 → 功能模块」启用。保存连接时可以测试数据库地址、库名、账号、密码及访问方式。数据库密码通过 Electron safeStorage 加密后保存在当前用户的工作台配置中。

SSH 模式复用终端保存的主机配置，在打开数据库时建立专用隧道。数据库地址由 SSH 主机解析。主机密钥需要已被 OpenSSH 信任。连接成功后，主进程核对服务端返回的库名和事务只读状态。数据按每页 50 行展示，优先按主键排序。单元格最多预览 4096 个字符。

## 2026-11-24 打包实测

在隔离的应用配置下启动 macOS arm64 打包版。使用两个独立的 PostgreSQL 17 容器和一台 SSH 跳板。本机数据库仅映射到 Mac 回环地址，远端数据库只在 Docker 内部网络开放。两个实例均创建数据库 `inventory` 和表 `ops."Service checks"`，各写入 53 行，浏览账号仅有目标 schema 的使用权和该表的 SELECT 权限。

| 操作 | 实测结果 |
| --- | --- |
| 测试、保存连接 | 错误数据库密码返回认证失败。正确密码通过直连和 SSH 测试。两个连接各保存一份，配置文件未出现测试密码明文。 |
| 查看两个同名库 | 本机首页 50 行全部为 LOCAL，远端首页 50 行全部为 REMOTE。页头一直显示当前连接名和 inventory。 |
| 切换 schema、检查列及翻页 | 切到 public 显示无可读表，切回 ops 恢复目标表。核对 id 为 integer 主键且不可空，note 可空，NULL 正常展示。远端第二页仅有第 51–53 行。 |
| 退出再开 | 两份已保存的连接都能重新查询，分别返回各自的数据。 |
| 主动断开、重连 | 在远端连接点「断开连接」，再点「重新连接」，重新读取到 REMOTE。 |
| SSH 意外断开 | 实际停止跳板容器。浏览器自动显示远端已断连，清除表格并保留连接名、库名及重连入口。再切回本机，首页 50 行为 LOCAL，翻页可继续读取第 51–53 行。 |

验收使用 SSH 密钥、隔离的测试凭据和测试钥匙串。数据库 TLS 未在本轮场景中启用。

[测试连接](assets/database-postgres/connection.png) · [列结构](assets/database-postgres/columns.png) · [远端第二页](assets/database-postgres/remote.png) · [SSH 断连](assets/database-postgres/disconnect.png) · [断连后的本机查询](assets/database-postgres/local.png)

复测使用 `postgres:17-alpine` 和仓库 SSH 测试镜像。安装依赖后运行以下命令。

```sh
docker build -t reipanel-ssh-smoke:local scripts/fixtures/ssh-zsh
npm run typecheck
npm run package
node scripts/database-postgres-smoke.mjs
```

## 表数据筛选和排序

在「数据」页点击「筛选」，选择列和条件后按「应用」。点击条件可以编辑，点旁边的 × 清除。首次点击列头按升序排列，再点同一列改为降序。修改筛选或排序会回到第一页，清除筛选会保留排序。翻页继续沿用当前条件。

打包版通过 SSH 浏览 Docker PostgreSQL 17 的 `ops.job_runs`。表中有 200 条记录，每页 50 条。按默认主键顺序，第 79 和 164 条为 failed，首页 50 条均为 passed。

| 操作 | 实际结果 |
| --- | --- |
| 筛选 status 等于 failed | 仅返回 ID 79 和 164，下一页不可用。 |
| 点击 checked_at 列头两次 | 升序从 79 开始。降序时 ID 164（09:16）在 ID 79（09:07）之前。 |
| 清除筛选并翻完四页 | 保留时间降序，逐页核对全部 200 个 ID，未重复或遗漏。 |
| 从末页筛选 note 包含 `_%` | 回到第一页。按字面匹配 100 条，往返两页后条件和排序仍然有效。 |
| 分别筛选 note 为空、等于空字符串 | 前者仅命中 ID 121 的 SQL NULL，后者仅命中 ID 122 的空字符串。 |

复测入口为 `node scripts/database-postgres-smoke.mjs --filter-sort`，使用前述打包版和 Docker 镜像。[筛选后按时间倒序的打包版截图](assets/database-postgres/filters/failed-by-time.png)

## 只读 SQL 查询

选择已连接的数据库，打开「SQL 查询」，在编辑器按 ⌘Enter 或点「执行」。每次执行一条 SQL，返回上限默认 100 行，可选 50、100 或 500 行。草稿按连接和库名保存在当前工作台窗口的内存中。切换连接会清除结果，并在查询尚未结束时停止它。切回来可以继续编辑原草稿。

在 macOS arm64 打包版和两套 Docker PostgreSQL 17 上实测。两个库都叫 `inventory`，都有 `ops.service_runs`。本机通过回环端口直连，远端仅能经过 SSH 跳板访问。两边都放入 20 条两小时前的失败和 20 条最近的成功记录。

```sql
SELECT service, count(*) AS failures
FROM ops.service_runs
WHERE status = 'failed' AND started_at >= now() - interval '1 hour'
GROUP BY service
ORDER BY failures DESC, service;
```

| 操作 | 实际结果 |
| --- | --- |
| 两边按 ⌘Enter 执行上述 SQL | 本机依次为 payments 5、worker 2，远端依次为 worker 7、payments 1。 |
| 分别追加不同的草稿注释，再来回切换 | 两个编辑器各自恢复原文，结果区为空，切换本身没有触发执行。 |
| 在有 UPDATE 权限的远端账号执行 UPDATE | PostgreSQL 返回 SQLSTATE 25006。额外尝试提交事务再更新的多语句也被拒绝。通过独立连接逐行核对两个库的服务名、状态和时间，均与操作前相同。 |
| 取消远端已开始的 15 秒慢查询 | 在 pg_stat_activity 观察到实际查询，再点取消。对应 PID 消失，同一远端连接可以继续查询。另一次慢查询中切回本机，远端活动查询也随之停止，本机草稿与查询结果正确。 |
| 将上限改为 50，查询 200 行 | 显示「仅显示前 50 行」，结果为 1 至 50。空结果返回 0 行并保留列头。 |

复测通过 `npm run typecheck`、`npm run package` 和 `node scripts/database-postgres-smoke.mjs --sql`。[本机结果](assets/database-postgres/sql/local.png) · [SSH 结果](assets/database-postgres/sql/remote.png) · [只读事务拒绝写入](assets/database-postgres/sql/readonly.png)

## 常用 SQL

在 SQL 编辑器点击「存为常用 SQL」，输入名称后保存当前草稿。条目保存在本机的工作台配置中，按连接和库名归档。「常用 SQL」支持按名称或 SQL 原文搜索，点选后填回编辑器，保留换行和引号。

在 macOS arm64 打包版、两个 Docker PostgreSQL 17 实例和 SSH 跳板上复测。两边的库名都是 `inventory`，分别使用 `pg_stat_statements` 统计测试账号执行失败排行查询的次数。

| 操作 | 实际结果 |
| --- | --- |
| 在远端保存「近一小时失败排行」，退出并重新打开工作台 | 本机同名库列表为空。远端按名称片段「失败排行」或 SQL 片段 `OPS.SERVICE_RUNS` 均能搜到，无关关键词返回空列表。 |
| 填回 SQL，把一小时改成三小时 | 填回时与保存的多行原文完全相同。修改后、执行前，两边数据库的排行查询次数均为 0。 |
| 在远端编辑器按一次 ⌘Enter | 本机累计 0 次，远端累计 1 次。三小时排行为 old-worker 20、worker 7、payments 1，包含了两小时前的 20 次失败。 |
| 再次填入该常用 SQL | 仍是一小时的原文，两边执行次数仍为 0 和 1。 |

复测命令为 `npm run typecheck`、`npm run package` 和 `node scripts/database-postgres-smoke.mjs --saved-sql`。[远端按 SQL 原文搜索](assets/database-postgres/saved-sql/search.png) · [修改为三小时后的执行结果](assets/database-postgres/saved-sql/three-hours.png)

## 数据库活动与锁等待

打开「活动与锁等待」会读取当前连接、当前数据库的会话快照；点击「刷新」会重新读取。运行时长指当前活动 SQL 的执行时间。选中会话可查看阻塞 PID 和账号可见的 SQL，空闲会话显示最近 SQL。面板沿用已建立的只读连接，查看范围由 PostgreSQL 当前登录角色决定。[PostgreSQL 活动统计](https://www.postgresql.org/docs/17/monitoring-stats.html#MONITORING-PG-STAT-ACTIVITY-VIEW) · [阻塞 PID](https://www.postgresql.org/docs/17/functions-info.html#FUNCTIONS-INFO-SESSION-TABLE)

在 macOS arm64 打包版和两套 Docker PostgreSQL 17 的同名库 `inventory` 中实测。远端通过 SSH 跳板连接。工作台使用普通账号 `browser`。

| 操作 | 数据库与界面核对 |
| --- | --- |
| A 开启事务，锁住库存行；B 更新同一行 | 数据库报告 B（stock-worker，PID 135）在等 A（inventory-reconciler，PID 121）。面板显示相同的阻塞 PID、等待事件 Lock / transactionid，以及 B 正在执行的 UPDATE。 |
| 点开其他角色的 A | 显示「当前账号不可见」，没有展示 A 的 SQL。 |
| 切换到本机 inventory，再切回远端 | 本机仅显示 local-monitor，远端详情清空。回到远端仍可查看原等待关系。远端另一数据库中的测试会话也未出现在 inventory 列表中。 |
| A 提交事务，点击刷新 | 同一 B 会话转为空闲，阻塞 PID 显示「无」，UPDATE 显示为最近 SQL。独立查询确认库存从 8 变为 7。 |

复测通过 `npm run typecheck`、`npm run package` 和 `node scripts/database-postgres-smoke.mjs --activity`。[远端等待](assets/database-postgres/activity/remote-wait.png) · [本机同名库](assets/database-postgres/activity/local.png) · [释放后刷新](assets/database-postgres/activity/released.png)

## SQL 耗时排行

在当前连接打开「SQL 耗时排行」，默认查看总执行耗时最高的 50 条统计。点击平均耗时或调用次数列头可切换排序。输入 SQL 片段后按回车查找，或勾选「仅我的 SQL」。PostgreSQL 先按库、账号与可见 SQL 筛选，再排序取前 50 条。点一条可见语句即可展开 PostgreSQL 记录的规范化 SQL 文本。数据来自当前库的 `pg_stat_statements` 累计统计。

在 macOS arm64 打包版和 Docker PostgreSQL 17 上验收。本机和 SSH 远端的库均为 `inventory`，远端扩展安装在自定义 schema `monitoring`。以下为最后一次打包版实测。

| 已结束的远端查询 | 调用次数 | 总耗时 | 平均耗时 |
| --- | ---: | ---: | ---: |
| order_events | 20 | 2.08 s | 103.77 ms |
| stock_snapshot | 1 | 505.61 ms | 505.61 ms |

- 按总耗时排序时 order_events 在前，按平均耗时排序时 stock_snapshot 在前。查看详情、筛选和刷新后，两个查询的累计次数仍为 20 和 1。
- 创建额外的 55 种查询后，确认 reconciliation_queue 已排在前 50 条之外。按大写片段查找，恰好返回其一条记录。
- 普通账号可以查看自己的 SQL，其他账号的受限文本显示「当前账号不可见」，用其中的表名也搜不到。「仅我的 SQL」只列出当前账号的数据。
- 切到本机同名库只看到本机的测试负载。远端另一数据库的查询也未混入 inventory。
- 实测区分当前库未安装扩展、服务端未预加载以及没有读取权限。测试端安装扩展或恢复 schema 权限后，点刷新即可读取。

复测通过 `npm run typecheck`、`npm run package` 和 `node scripts/database-postgres-smoke.mjs --statement-stats`。同批回归覆盖表数据筛选排序、SQL 取消与只读保护、常用 SQL 跨重启、活动与锁等待，以及 SSH 断连后的本机查询。

[总耗时与 SQL 详情](assets/database-postgres/statement-stats/remote-total.png) · [平均耗时排序](assets/database-postgres/statement-stats/remote-mean.png) · [跨前 50 条查找](assets/database-postgres/statement-stats/search.png)

## 查看 SQL 执行计划

在 SQL 编辑器输入一条查询，点击「查看计划」。工作台通过当前只读连接配置打开查询会话，用 PostgreSQL 的 EXPLAIN（JSON 格式，ANALYZE 关闭）返回预计执行计划，按父子层级显示节点类型、表、索引和预计行数。修改草稿或切换连接时，旧计划会从界面消失。

在 macOS 打包版、Docker PostgreSQL 17 和 SSH 跳板上验收。两个 inventory 库的 ops.request_log 各有 120,000 行，数据相同。只给远端 request_key 建普通索引，两边均已更新表统计。查询按 request_key = 74618 精确筛选并对 duration_ms 求和。

| 操作 | 实际结果 |
| --- | --- |
| 本机直连查看计划 | Aggregate 下为 Seq Scan，表为 ops.request_log，扫描节点预计输出 1 行。 |
| SSH 远端查看同一草稿的计划 | Aggregate 下为 Index Scan，索引为 request_log_key_idx，扫描节点预计输出 1 行。 |
| 核对执行次数 | 用 pg_stat_statements 查询 browser 账号的目标语句累计调用次数，包含以 PREPARE 开头记录的统计文本。两边查看计划后均为 0。 |
| 在远端追加第二条 SQL 后查看计划 | 隐藏旧计划并显示语句错误，两边目标查询次数仍为 0。恢复原文按一次 ⌘Enter 后，本机 0 次、远端 1 次，结果为 618。 |

复测通过 `npm run typecheck`、`npm run package` 和 `node scripts/database-postgres-smoke.mjs --explain`。[本机顺序扫描](assets/database-postgres/explain/local.png) · [远端索引扫描](assets/database-postgres/explain/remote.png)

## Schema 结构缓存与字段显示

首次打开 Schema 会缓存其中所有可读表的列、默认值、约束、表结构 DDL 预览和索引定义。缓存按连接、目标端点、账号、库和 Schema 保存在本机，记录采集时间。重连时先核对系统目录版本。断连后可选已缓存的 Schema 查看结构快照，表数据仍须在线读取。表结构预览用于查阅，未涵盖权限、触发器、存储参数等完整迁移所需的对象属性。

「表浏览」可见时每 12 秒检查当前 Schema 的系统目录，检测到变化后重新取定义。表列表旁的刷新按钮可立即重新读取。SQL 编辑器继续使用只读事务，验收中的 DDL 由独立的 psql 会话执行。

| 打包版操作 | 验收结果 |
| --- | --- |
| 在直连与 SSH 的 inventory 库创建同名的 ops.deployments | 远端表自动出现在列表。IDENTITY、CHECK、主键和索引可查，两台机器显示各自的索引。 |
| 在远端新增 region 列，删除原索引并新建 region 索引 | 保持 DDL 页打开即可看到新列、新索引和旧索引消失。本机增加 local_note 后点击刷新，立即看到该列。 |
| 查看 details，再把远端 healthy 的显示方式改为原文 | JSON 可以展开。远端布尔值显示 true，本机同名列仍按类型显示「是」。 |
| 退出重开，再断开 SSH 跳板 | 字段偏好仍在。远端的本地快照能查看 region 定义和对应索引，断连页面没有数据预览。 |

复测命令为 `npm run typecheck`、`npm run package` 和 `node scripts/database-postgres-smoke.mjs --metadata`。使用独立测试配置、Docker PostgreSQL 17 和 SSH 隧道。[在线 DDL](assets/database-postgres/schema-cache/remote.png) · [字段显示](assets/database-postgres/schema-cache/fields.png) · [断连快照](assets/database-postgres/schema-cache/offline.png)

## SQL 表名与列名补全

在只读 SQL 编辑器输入 `FROM ops.` 可选择表。为表声明别名后，输入 `WHERE d.` 可选择列并查看类型。候选来自当前连接和库的 Schema 缓存，继续输入可筛选。↑↓ 选择，Tab 或鼠标点击填入，Esc 收起并保留草稿。第一版支持显式 Schema 和简单 SELECT 的表别名。

在 macOS 打包版与两个 Docker PostgreSQL 17 的同名 inventory 库实测：

| 操作 | 实际结果 |
| --- | --- |
| 在 SSH 连接输入 `FROM ops.`，用方向键、Esc 和 Tab 操作 | 上下移动选中项，Esc 保留原草稿。继续输入 de 后只剩 deployments，Tab 填入后可继续输入别名和 WHERE。 |
| 在两个连接输入同一段 `WHERE d.` | 远端显示 id 和 region，本机显示 id 和 local_note。 |
| 在远端填入 region，追加筛选条件 | 两边 pg_stat_statements 中目标查询次数均为 0。按一次 ⌘Enter 后返回 id 42，本机 0 次，远端 1 次。 |
| 在草稿中间点选带空格的表名 | 填入 `"Service checks"`，光标位于右引号后，后面的 WHERE 保留。行注释和字符串内输入 `FROM ops.` 时列表保持关闭。 |
| 在远端新增列并刷新 Schema | 远端可筛选并填入 `"release tag"`，本机的同名表仍只有本机字段。 |

类型检查、macOS 打包和 `node scripts/database-postgres-smoke.mjs --completion` 通过。[SSH 候选](assets/database-postgres/sql-completion/remote.png) · [本机候选](assets/database-postgres/sql-completion/local.png)

## 从外键值查看关联记录

在表数据里点击外键值旁的链接图标，会用当前只读连接打开目标记录。详情显示目标 Schema、表、连接名和库名。点击「返回」或按 Esc 回到来源表。外键为空、键值预览被截断时，单元格不提供跳转。

macOS 打包版通过本机直连和 SSH 隧道访问两个独立的 Docker PostgreSQL 17。两边库名均为 inventory，ops.deployments.service_id 引用 registry.services.service_id。每个库各有 120 条部署和一条 ID 为 42 的服务。

| 操作 | 实测结果 |
| --- | --- |
| 远端筛选 status 等于 failed，按 id 降序翻至第二页，点击第一行的 42 旁的链接 | 详情为远端预发布库的 registry.services，service_id 为 42，name 为 REMOTE。 |
| 点击「返回 deployments」 | 筛选仍为 failed，排序仍为 id 降序，页脚仍为第 51–60 行。逐行核对 ID 为 20、18、16、14、12、10、8、6、4、2。 |
| 在返回页拖选第一行的 42 并按 ⌘C | 原生文本选区和系统剪贴板内容均为 42。详情保持关闭。ID 为 18 的部署外键为空，没有链接。 |
| 切换本机开发库，点击同表的 42 | 同一目标表的服务名为 LOCAL。按 Esc 返回。 |

验证命令为 `npm run typecheck`、`npm run package` 和 `node scripts/database-postgres-smoke.mjs --foreign-keys`。[远端关联记录](assets/database-postgres/foreign-keys/remote-record.png) · [返回第二页并复制](assets/database-postgres/foreign-keys/remote-return.png) · [本机关联记录](assets/database-postgres/foreign-keys/local-record.png)

## 跨连接对比表结构

从「DDL 与索引」打开「对比表结构」，选择另一个已保存的连接。左右两侧分别显示连接名、库名和快照采集时间，对比相同 Schema 下的同名表。按对象名称匹配列、约束和索引，列出单侧存在或定义不同的项。对比期间两份快照固定，任一侧的刷新按钮只重新采集该侧。

macOS 打包版分别直连、经 SSH 隧道连接两个 Docker PostgreSQL 17 的 inventory 库。两个 ops.deployments 初始都有 id 主键、默认值为 queued 的 status 列以及同名的 valid_status 检查约束。

| 操作 | 打包版结果 |
| --- | --- |
| 从本机选远端作为对比连接 | 两侧均显示 inventory，各自显示连接名和采集时间。初始为 0 处差异。 |
| 远端新增 region text、deployments_region_idx 索引，将 status 默认值改成 ready，刷新远端 | 仅列出三项。region 和索引仅远端存在；status 左侧为 queued、右侧为 ready。相同的主键及检查约束未列出，左侧快照时间保持原值。 |
| 停留 13 秒后在本机补齐三项，只刷新本机 | 归零，左侧时间更新，右侧时间保持原值。通过 pg_stat_statements 核对，停留期间两侧的结构检查与采集次数均未增加，本机刷新期间远端次数也未增加。 |
| 独立检查约束分组 | 仅改变远端 valid_status 的检查表达式，刷新远端后只出现一条同名约束的定义差异。 |

复测命令为 `npm run typecheck`、`npm run package` 和 `node scripts/database-postgres-smoke.mjs --table-compare`。[三处差异](assets/database-postgres/table-compare/differences.png) · [本机刷新后归零](assets/database-postgres/table-compare/aligned.png)

## 区间 SQL 耗时排行

在「SQL 耗时排行」点「开始观测」，结束时再次采样。每次采样限定当前库，按账号、queryid 和顶层执行标记匹配记录。先计算全部可识别语句的执行次数与总耗时增量，再按区间总耗时取前 50 条。区间平均耗时为总耗时增量除以执行次数增量。普通账号只展示其有权识别的 SQL。[PostgreSQL 统计视图](https://www.postgresql.org/docs/17/pgstatstatements.html)

同一工作台窗口切到本机再回到 SSH 连接，可以继续结束原来的观测。起止采样执行只读查询，未调用服务器统计重置函数。

| 打包版与 Docker PostgreSQL 17 场景 | 实测结果 |
| --- | --- |
| SSH 的 inventory 预先执行 A（order_events）6 次、B（stock_snapshot）2 次，并放入 52 条其他查询 | A 的累计总耗时排第一，B 在累计前 50 名之外。 |
| 开始观测，远端再执行 3 次较慢的 B；切到本机 inventory 执行 B 5 次和本机探针 3 次，再切回远端结束 | B 在区间榜第一，仅计 3 次。逐项以服务器计数器差值核对总耗时及均值。A 和本机探针均未出现在区间榜。 |
| 回看服务端累计值 | 远端 A 的 6 次及总耗时保持原值，远端 B 累计 5 次，本机 B 也单独累计 5 次。 |

通过 `npm run typecheck`、`npm run package` 和 `node scripts/database-postgres-smoke.mjs --observation`。[开始前的累计榜](assets/database-postgres/observation/cumulative.png) · [结束后的区间榜](assets/database-postgres/observation/interval.png)

## 从耗时排行查看预计执行计划

在累计榜或区间榜点开 SQL，选择「查看计划」。窗口显示来源连接名、库名和统计中的 SQL 文本。PostgreSQL 识别参数类型，用户按位置填写示例值。使用当前连接的账号和示例值生成预计计划，展示各节点、表、索引及预计行数。查看期间始终使用只读事务和 `ANALYZE FALSE`。

用 macOS 打包版访问两个独立的 Docker PostgreSQL 17。两个 inventory 库均有 12 万行 ops.request_samples，只有 SSH 一侧有 request_samples_key_idx。分别开始观测，通过 PostgreSQL 绑定参数实际执行同一条 `SELECT duration_ms FROM ops.request_samples WHERE request_key = $1`，两边各执行一次。

| 从区间详情填写 74618 | 扫描节点 | 索引 | 预计行数 | 服务端目标 SQL 次数（查看前 → 后） |
| --- | --- | --- | ---: | --- |
| 本机开发库 · inventory | Seq Scan | 无 | 1 | 1 → 1 |
| 远端预发布库 · inventory | Index Scan | request_samples_key_idx | 1 | 1 → 1 |

两边点击「返回排行」后，逐项比对区间起止时间、榜单内容及选中 SQL。再回到 SQL 编辑器，两份原始草稿分别与测试前一致。本机先给整数参数输入 abc，看到类型错误后可以改为 74618 并重新生成。另从远端累计榜查找同一条 SQL 并生成计划，按 Esc 返回，两边的目标执行次数仍为 1。

通过 `npm run typecheck`、`npm run package` 和 `node scripts/database-postgres-smoke.mjs --ranked-plan --explain`。同次复测覆盖 SQL 编辑器原有的查看计划与显式执行入口。[本机顺序扫描](assets/database-postgres/ranked-plan/local.png) · [SSH 索引扫描](assets/database-postgres/ranked-plan/remote.png)

## 数据库模块的留白与对齐

在 macOS 打包版中分别以 1280 和 960 像素宽的内容视口检查数据库界面，数据来自临时 Docker PostgreSQL 17，覆盖本机直连与 SSH 跳板连接。

| 页面 | 实测 |
| --- | --- |
| 空 Schema、耗时排行缺少扩展 | 修复前空 Schema 的提示紧贴左右分栏线，排行提示距内容左边界为 0。复测两种宽度的提示距左边界均为 16 px，排行提示底部内距为 12 px。 |
| 表数据、列结构、筛选和分页 | 对 id 等于 42 应用筛选，结果为 REMOTE 的第 42 行。用实际文本坐标核对表名、首列表头、首列数据、筛选标签左缘和分页文字，横向偏差小于 1 px。 |
| DDL、索引和结构对比 | DDL 标题与上方分隔线间距 16 px，标题文字与代码块至少间隔 6 px。打开本机和 SSH 的同名表进行对比并返回，两种宽度的对比框均无横向溢出。 |
| SQL 编辑器、活动与锁等待、连接表单 | 从编辑器查看计划、保存与填入常用 SQL、执行后得到 42。保存表单的名称标签和输入框上下排列。切换活动页，打开 SSH 连接编辑表单并取消，两种宽度下页面均无横向溢出。 |

复测命令为 `npm run typecheck`、`npm run package` 和 `node scripts/database-postgres-smoke.mjs --layout`。[窄窗空 Schema](assets/database-postgres/layout/empty-narrow.png) · [窄窗表数据](assets/database-postgres/layout/table-narrow.png) · [DDL 与索引](assets/database-postgres/layout/ddl.png) · [窄窗排行提示](assets/database-postgres/layout/stats-narrow.png)

补充复测了真实锁等待、外键关联记录、SQL 补全、排行计划和 SSH 断连后的缓存 DDL。移除 PID 按钮自带的缩进后，PID 数字与列头左对齐，点击仍能展开对应会话。[锁等待与会话详情](assets/database-postgres/layout/activity.png)

## 表与索引空间占用排行

「空间占用」按当前库中可读物理表的总字节数降序排列，分区按实际存储数据的叶子表计入。表数据使用 `pg_table_size`，包含 TOAST 存储，索引使用 `pg_indexes_size`。鼠标停在排行数值上可查看精确字节数。展开表名后按索引大小展示精确字节数与完整定义。手动刷新同时更新排行和已展开表的索引。

macOS 打包版分别直连和通过 SSH 跳板连接两个 Docker PostgreSQL 17 的 inventory 库。两个 ops.request_events 均写入相同的 150,000 行并带有相同的主键。只有远端另外创建了 request_events_payload_idx。

| ops.request_events | 表数据（B） | 索引（B） | 总占用（B） | 排名 |
| --- | ---: | ---: | ---: | ---: |
| 本机和 SSH，新增索引前 | 10,272,768 | 3,391,488 | 13,664,256 | 2 |
| SSH，建索引后手动刷新 | 10,272,768 | 12,271,616 | 22,544,384 | 1 |
| 切回本机 | 10,272,768 | 3,391,488 | 13,664,256 | 2 |

远端展开的表在刷新后保留选中，新索引显示 8,880,128 B，与独立 psql 调用 pg_relation_size 的结果及总占用增量逐字节一致。两个索引的定义逐项匹配 pg_get_indexdef。切回本机只显示原主键索引。额外核对了无索引表的空状态和无 SELECT 权限的表不会进入排行。

通过 `npm run typecheck`、`npm run package` 和 `node scripts/database-postgres-smoke.mjs --space`。[SSH 新增索引后](assets/database-postgres/space/remote.png) · [切回本机](assets/database-postgres/space/local.png)

## 按连接查看 SQL 执行历史

在「SQL 查询」打开「执行历史」。工作台把编辑器实际发起的查询原文、开始时间、耗时及最终状态存入本机 SQLite，按保存的连接、数据库端点和库名归档。历史按开始时间倒序，每页 30 条。SQL 原文搜索可以与本地起止时间一起使用，起止分钟均包含在内。点击记录可预览原文，再点「填入草稿」可继续编辑。

macOS 打包版连接两个独立的 Docker PostgreSQL 17，同名库均为 inventory。两个连接先查看预计计划，再分别执行带 LOCAL 和 REMOTE 标记的多行 SQL。远端另执行一条缺少列的 SQL，并在 pg_stat_activity 确认慢查询已经运行后点击「取消查询」。

| 操作 | 实测结果 |
| --- | --- |
| 退出打包版后用同一测试配置重开 | 本机仅一条 LOCAL 成功记录。SSH 有 REMOTE 成功、缺少列失败、慢查询已取消三条，均显示开始时间和耗时。查看计划未产生历史项。 |
| 在 SSH 搜索 LOCAL，再用 SQL 片段和时间范围组合筛选 | LOCAL 无匹配。早于记录的结束时间或晚于记录的开始时间无匹配。起止设在目标记录所在的同一分钟，可以找到 REMOTE 原文。 |
| 预览并填入 REMOTE，再按 ⌘Enter | 填入保留行首空格和末尾换行。通过两台服务器各自的 pg_stat_statements 核对，重开和填入后目标执行次数始终为本机 1、远端 1；按 ⌘Enter 后为本机 1、远端 2，结果行来自 REMOTE，远端历史增加一条。 |

通过 `npm run typecheck`、`npm run package` 和 `node scripts/database-postgres-smoke.mjs --history`。[本机执行历史](assets/database-postgres/history/local.png) · [SSH 执行历史](assets/database-postgres/history/remote.png)

## 完整锁等待链

在「活动与锁等待」点选正在等锁的会话，详情逐层列出它等待的 PID、对应应用名、状态和当前账号可见的 SQL。事务内空闲的会话显示最近一条 SQL。所有层级取自当前连接、当前库的同一次查询。

macOS 打包版分别直连和通过 SSH 连接两个 Docker PostgreSQL 17 的 `inventory` 库。远端 A 锁住第一行，B 锁住第二行后更新第一行，C 再更新第二行。面板中的等待关系逐项核对了服务器的 `pg_blocking_pids` 结果。

| 操作 | 从 C 看到的结果 |
| --- | --- |
| 在远端点选 checkout-C | C（137）等 orders-B（123），B 等 inventory-A（109）。C 和 B 均显示等待锁和各自的 UPDATE，A 显示事务内空闲和最近的 SELECT … FOR UPDATE。 |
| 切到本机同名库 | 本机同名 checkout-C 只显示自己的 `SELECT 'LOCAL control';`，没有远端等待链。 |
| 回到远端选中 C，提交 A 后刷新 | 只剩 C 等 B。B 持有第二行的锁，状态变成事务内空闲。 |
| 提交 B 后刷新 | C 保持选中，详情显示无阻塞 PID，两条更新都已生效。 |

另用受限账号复测，能看到自己会话的 SQL，其他账号持锁会话的 SQL 显示为「当前账号不可见」。通过 `npm run typecheck`、`npm run package` 和 `node scripts/database-postgres-smoke.mjs --lock-chain --activity`。[完整链](assets/database-postgres/lock-chain/full.png) · [本机同名库](assets/database-postgres/lock-chain/local.png) · [提交 A 后](assets/database-postgres/lock-chain/shortened.png) · [提交 B 后](assets/database-postgres/lock-chain/released.png)

## 同一连接的多个 SQL 标签页

在「SQL 查询」点加号新建标签，双击标签名或点铅笔重命名。切换查询标签保留各自的草稿、结果、滚动位置和运行状态。⌘Enter 执行当前标签的 SQL，取消操作按本次查询的运行 ID 定位 PostgreSQL 后端。正在运行的标签须先取消或等查询结束才能关闭。

macOS 打包版通过 SSH 跳板连接隔离的 Docker PostgreSQL 17，在远端 inventory 的「失败排行」和「请求明细」标签实测。

| 操作 | 实测结果 |
| --- | --- |
| 运行排行，修改草稿并向下滚动，再到明细运行 90 秒慢查询 | 排行返回 80 行。切回后，未执行的注释、80 行结果及其顺序均保留，结果区的 scrollTop 仍为 612 像素。远端 pg_stat_statements 中排行只执行了一次。 |
| 明细运行期间用第三个标签查询当前账号，然后关闭第三个标签 | 第三个标签正常返回 browser；远端 pg_stat_activity 中明细仍是同一 PID。 |
| 回到明细点「取消查询」 | 慢查询 PID 消失，历史中只有该条标为已取消。排行的结果、草稿和滚动位置仍在。 |
| 在明细输入新 SQL，用左右方向键切换回明细，焦点在标签栏时按 ⌘Enter | 明细返回 inventory。服务器记录远端排行和新明细各执行 1 次，本机同名库中两者均为 0 次。 |

通过 `npm run typecheck`、`npm run package`、`node scripts/database-postgres-smoke.mjs --sql-tabs`。另用 `--sql` 回归跨连接草稿、只读事务拒绝写入、结果行数限制及切换连接时的查询清理。[明细运行时查看排行](assets/database-postgres/sql-tabs/ranking.png) · [取消明细查询](assets/database-postgres/sql-tabs/cancelled.png)

## 导出当前 SQL 标签的查询结果为 CSV

结果表上方的「导出这 N 行」保存当前标签已返回的列名和行，按屏幕上的列序和行序写入 UTF-8 CSV。默认文件名取自标签名称。修改草稿后仍可导出上一次的结果。文本字段用双引号包围，字段内的双引号写成两个双引号；字段内换行保留原样。SQL NULL 写成无引号的空字段，空字符串写成 `""`。

macOS 打包版通过 SSH 连接 Docker PostgreSQL 17 的 inventory 库。「失败排行」返回 80 行后，将草稿替换为另一条 SQL，随后在「请求明细」启动 90 秒慢查询，再切回排行导出。脚本代选系统保存面板的目标路径，打包版实际写出「失败排行.csv」。

| 核对项 | 实测结果 |
| --- | --- |
| 解析导出文件 | 用 Python 标准库 csv.reader 开启严格模式，按原始换行读取。3 个列名与 80 行共 240 个数据值逐格匹配，行序为 80 至 1，中文、英文逗号、双引号、LF 与 CRLF 均保留。 |
| 执行次数与后台查询 | 远端 pg_stat_statements 显示导出前后排行均为 1 次，新草稿为 0 次，本机同名库的排行也是 0 次。远端 pg_stat_activity 中明细始终为活动状态，PID 前后均为 104。 |
| 取消保存 | 取消后未生成文件，再次点击可正常保存。 |

通过 `npm run typecheck`、`npm run package` 和 `node scripts/database-postgres-smoke.mjs --csv-export`。[打包版导出截图](assets/database-postgres/csv-export/ranking.png)

## 重开工作台后恢复 SQL 标签和草稿

正常退出并用同一工作台配置重开，再进入「数据库」，会回到之前使用的 SQL 连接和标签。每个连接在本机按连接标识、数据库端点、库名、账号、TLS 和 SSH 目标分别保存标签名称、顺序、草稿、选中标签和文本选区。恢复时只加载编辑状态。

macOS 打包版分别直连与经 SSH 跳板连接两个 Docker PostgreSQL 17 的 inventory 库。本机与远端各运行一次基准 SQL，再在各自的「失败排行」标签留下不同的未执行草稿。远端新增「请求明细」，把光标停在第三行 `WHERE id = 2` 的数字后，保留第四行 `ORDER BY id;`，正常退出。

| 检查 | 打包版实测结果 |
| --- | --- |
| 重开并进入数据库模块 | 自动打开远端 inventory，依次显示「失败排行」「请求明细」，第二个标签选中。草稿逐字一致，焦点已在编辑器，选区起止偏移均为 76。 |
| 直接输入并切换连接 | 键入 `1` 后条件变为 `id = 21`。本机 inventory 仅有自己的「失败排行」和 sum 草稿，远端同名标签保留 avg 草稿。回到远端仍选中「请求明细」，光标偏移为 77。 |
| 核对 pg_stat_statements | 重开、输入和切换后，基准 SQL 两端仍各执行 1 次，两份排行草稿和明细查询均为 0 次。按 ⌘Enter 后明细计数从本机 0、远端 0 变为本机 0、远端 1，返回 REMOTE 和 check 21。 |

通过 `npm run typecheck`、`npm run package` 和 `node scripts/database-postgres-smoke.mjs --restore-tabs`。[重开后的远端标签](assets/database-postgres/restore-tabs/remote.png) · [本机同名库](assets/database-postgres/restore-tabs/local.png) · [远端执行结果](assets/database-postgres/restore-tabs/executed.png)

## 分批导出完整 SQL 查询结果为 CSV

在 SQL 标签结果表上方点击「重跑原查询并导出全部…」，选择目标 CSV 后，工作台在当前连接的独立只读事务中重新执行产生预览的 SQL。新查询反映导出时的数据。PostgreSQL 游标每批读取最多 1000 行，写完一批再读下一批。列名只写一次，全部写完后才替换目标文件。旁边的「导出这 N 行」仍直接保存上次显示的结果。

macOS 打包版通过 SSH 访问 Docker PostgreSQL 17 的 inventory 库。验收脚本代选系统保存面板的路径，打包版实际读库并写出文件，再用 Python 的 CSV 解析器逐格核对。

| 操作 | 实测结果 |
| --- | --- |
| 从 2507 条远端记录中预览前 500 行，修改草稿，另向库中新增第 2508 条 | 取消保存后没有发起查询。确认全量导出后，文件按原 SQL 顺序包含 2508 行和一份表头，包含新增记录，中文、逗号、换行、双引号和空字符串均与预期一致。界面仍显示 500 行及修改后的草稿。 |
| 核对执行次数，再点「导出这 500 行」 | 全量导出使远端原 SQL 的完成次数增加 1，草稿及本机同名库的执行次数均为 0。预览导出只保存前 500 行，完成次数保持不变。 |
| 第二次向同一文件导出，在第二批暂停时点「取消导出」 | 临时文件已写入一份表头与 1000 行，取消后查询后端退出，临时文件清除，已有的完整 CSV 逐字节保持一致。 |
| 恰好 1000 行和空结果 | 分别解析出一份表头与 1000 行、仅一份表头。 |

通过 `npm run typecheck`、`npm run package` 和 `node scripts/database-postgres-smoke.mjs --full-csv`。[全量导出完成](assets/database-postgres/full-csv/completed.png) · [分批导出中](assets/database-postgres/full-csv/running.png)

## 执行选区或光标所在的 SQL

在一个查询标签内写入多条 SQL 后，⌘Enter 和执行按钮优先执行选区原文；光标没有选中文字时，执行所在的语句。「查看计划」使用同一范围。执行历史记录实际提交的 SQL。全量 CSV 始终重跑产生当前结果的 SQL。

macOS 打包版通过 SSH 连接 Docker PostgreSQL 17 的 inventory 库，在同一草稿写三条查询。第二条包含字符串 `'告警;仍在运行'`。用键盘把光标移到字符串内的分号后，再选中第三条的查询正文。

| 操作 | 实测结果 |
| --- | --- |
| 在第二条查看预计计划，然后按 ⌘Enter | 查看计划后三条查询完成次数均为 0。执行后返回完整字符串和最大 ID 53，执行次数为 0、1、0。 |
| 选中第三条，按 ⌘Enter | 得到 REMOTE，远端三条的完成次数为 0、1、1，本机为 0、0、0。执行历史正好两项，分别逐字匹配第三条的选区和第二条完整 SQL。 |
| 光标回到第一条，点击「重跑原查询并导出全部…」 | 验收脚本代选保存路径，解析实际 CSV 得到列 scope_third 和值 REMOTE，远端计数变为 0、1、2。 |
| 从较大的查询中选中内层 SELECT，点执行按钮 | 返回内层查询定义的列 picked。另用带嵌套块注释、美元引号、双引号列名和转义字符串的 SQL 实测，字段内的分号均正常保留。 |

通过 `npm run typecheck`、`npm run package` 和 `node scripts/database-postgres-smoke.mjs --statement-scope`。另用 `--completion --explain` 和 `--sql` 回归补全、预计计划、只读拒写及多语句选区校验。[光标所在语句](assets/database-postgres/statement-scope/caret.png) · [选区和结果](assets/database-postgres/statement-scope/selection.png) · [实际执行历史](assets/database-postgres/statement-scope/history.png)
