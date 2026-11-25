# 外部 AI 按表申请 PostgreSQL 只读访问

2026-11-26，macOS arm64 打包版。使用隔离的工作台配置、Docker PostgreSQL 17 和 SSH 跳板，外部客户端通过 MCP TypeScript SDK 发起工具调用。

## 使用方式

1. 在数据库模块打开「AI 访问」，选择一个已保存的连接，点「启用 MCP」。
2. 点「复制客户端配置」，把配置交给支持 Streamable HTTP 和 Authorization 请求头的 MCP 客户端。工作台只监听本机回环地址。停止并重新启用会生成新的地址和令牌。
3. 客户端用 `list_tables` 查看所选目标的表名，用 `request_access` 说明用途并列出所需表。工作台弹出审批，用户可以拒绝或勾选其中几张，授予 15 分钟或 1 小时的读取权限。
4. 客户端用 `access_status` 查看审批结果，获准后用 `read_rows` 读取指定表，可按一列的文本值筛选，每次最多 50 行。数据库连接密码与 SSH 私钥由工作台保管。
5. 在「AI 访问」中随时撤销授权。「查询记录」可查看 SQL、绑定参数、耗时、状态和返回给客户端的行。结果保存在本机用户专属的 SQLite 文件，包含原始字段值。

本版的临时授权由工作台签发。点击「批准并创建只读角色」后，工作台在目标库创建本次申请专用的 `NOLOGIN` 角色。每次读取在只读事务中执行 `SET LOCAL ROLE`，核对 PostgreSQL 的 `current_user` 后才访问业务表。查询记录保存实际执行角色。客户端继续使用 MCP 配置。

签发账号需要 `CREATEROLE`，并有能力向新角色授予所选表的 SELECT 和对应 schema 的 USAGE。工作台会核对角色实际获得的业务表权限；如果 PUBLIC 已开放额外的表或列，签发事务会回滚。单次启用一个连接。

时限由工作台执行。撤销、到期和正常退出会中断该授权的读取并删除角色。若断网或进程异常结束留下角色，原连接下次启用 MCP 时重试清理。授权卡显示清理状态和失败原因。获准后也可[查看字段、关联和执行参数化只读查询](../database-agent-query/acceptance.md)。逐条审批写入留待后续。

## 验收

本轮运行 `npm run package` 和 `node scripts/database-postgres-smoke.mjs --agent-access`。另加 `--sql` 可同时复测既有 SQL 编辑器。

| 操作 | 打包版结果 |
| --- | --- |
| 连接与发现 | 本机和 SSH 都有 inventory 库。MCP 指向远端预发布库，列出远端表。缺少 Bearer 令牌的请求返回 403。 |
| 拒绝与缩减权限 | 拒绝第一份费用表申请。第二份同时申请订单表与费用表，批准前读取被拒；只勾选订单表后，读取费用表仍被拒。 |
| 签发前置条件 | 普通 browser 账号缺少 CREATEROLE 时审批失败，角色未创建。随后为 browser 配置签发权限，并给 PUBLIC 临时授予费用表单列的 SELECT，工作台发现额外权限并回滚。收回 PUBLIC 的额外授权后审批成功。 |
| PostgreSQL 表权限 | 在独立的读写事务切换到实际签发的角色，读 ops.orders 成功，读 ops.billing 与 UPDATE ops.orders 都返回 SQLSTATE 42501；原值仍为 NULL。测试库的行策略仅向临时角色返回订单。 |
| 参数查询 | 按 id 匹配 1，返回列 id、origin、note，值为 1、REMOTE 和 NULL。未筛选时限制两行，结果标明仍有更多行。 |
| 活动查询中撤销 | 通过行级策略里的 advisory lock 让实际 SELECT 等待，核对 pg_stat_activity 后点撤销。服务端会话消失，MCP 调用以错误结束，角色被删除，同一客户端再读也被拒绝。 |
| 时限与正常退出 | 将隔离打包版的主进程时钟移至批准的 15 分钟期限之后，再读被拒，确认状态已过期、角色已删除。另批准一份申请，保留至正常退出，重开前从 pg_roles 核对该角色已删除。 |
| 审计与重开 | 修改远端源行后退出、重开工作台。授权显示已撤销；原查询的 SQL 和绑定参数仍可见，留档行仍为 1、REMOTE、NULL。审计文件权限为 0600。 |
| 既有 SQL 编辑器 | 本机与远端同一条排行查询分别得到 payments 和 worker，UPDATE 被只读事务拒绝，取消远端查询和结果限行均通过。 |

![按表缩减授权](approval.png)

![生效中的 PostgreSQL 角色](postgres-role.png)

![重开后查看撤销前的结果](archived.png)
