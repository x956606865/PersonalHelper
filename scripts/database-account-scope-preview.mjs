import assert from 'node:assert/strict';
import path from 'node:path';
import {mkdir,writeFile} from 'node:fs/promises';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {startMcp} from './database-agent-access.mjs';

const dir=path.resolve('docs/plans/assets/database-account-scope-preview');
const button=(parent,name)=>parent.getByRole('button',{name,exact:true});
export async function exercise(app,page,psql,remote){
  await mkdir(dir,{recursive:true});
  const admin=sql=>psql(remote,sql);
  admin(`CREATE SCHEMA stats; CREATE EXTENSION pg_stat_statements WITH SCHEMA stats;
    CREATE TABLE ops.orders(order_no int,status text,phone text);
    INSERT INTO ops.orders VALUES(42,'等待发货','private-fixture');
    CREATE VIEW ops.shipment_summary AS SELECT status,count(*) AS orders FROM ops.orders GROUP BY status;
    GRANT SELECT(order_no,status) ON ops.orders TO browser;
    GRANT SELECT ON ops.shipment_summary TO browser;
    REVOKE SELECT ON ops."Service checks" FROM browser;`);
  const reads=()=>JSON.parse(admin(`SELECT coalesce(json_agg(json_build_object('sql',query,'calls',calls) ORDER BY query),'[]')
    FROM stats.pg_stat_statements WHERE userid='browser'::regrole`));
  const previewCount=()=>reads().filter(s=>s.sql.includes('has_any_column_privilege')).reduce((sum,s)=>sum+s.calls,0);
  const expected=[['ops.orders','表','order_no、status'],['ops.shipment_summary','视图','status、orders']];
  const state=()=>page.evaluate(()=>window.reiPanel.database.request({kind:'agentAccess',operation:{action:'state'}}));
  const report={};
  async function verifyPreview(parent,shot){
    const scope=page.getByRole('dialog',{name:'账号读取范围'});
    const versions=previewCount();
    assert.equal(await scope.count(),0);
    await button(parent,'查看读取范围').click();
    const objects=scope.getByRole('navigation',{name:'可读对象'});
    for(const [name,kind,columns] of expected){
      const [schema,relation]=name.split('.');
      await button(objects,schema+' '+relation).click();
      await scope.getByText(kind+' · '+schema,{exact:true}).waitFor();
      assert.deepEqual(await scope.getByRole('listitem').allTextContents(),columns.split('、'));
    }
    await scope.screenshot({path:path.join(dir,shot+'.png')});
    admin('REVOKE SELECT ON ops.shipment_summary FROM browser');
    await button(scope,'刷新读取范围').click();
    await scope.getByRole('heading',{name:'orders',exact:true}).waitFor();
    assert.equal(await objects.getByRole('button').count(),1);
    assert.deepEqual(await scope.getByRole('listitem').allTextContents(),['order_no','status']);
    assert.equal(previewCount(),versions+2);
    await button(scope,'关闭').click();
    return {before:expected,after:expected.slice(0,1)};
  }
  await button(page,'临时只读连接').click();
  await button(page,'创建临时连接').click();
  const manual=page.getByRole('dialog',{name:'创建临时只读连接'});
  await manual.getByLabel('用途').fill('核对发货权限');
  admin("SELECT stats.pg_stat_statements_reset('browser'::regrole)");
  report.manual=await verifyPreview(manual,'manual');
  assert.equal((await state()).grants.length,0);
  await button(manual,'取消').click();
  await button(page.getByRole('dialog',{name:'临时只读连接',exact:true}),'关闭').click();
  admin('GRANT SELECT ON ops.shipment_summary TO browser');
  const config=await startMcp(app,page);
  const mcp=new Client({name:'preview-qa',version:'1'});
  try{
    await mcp.connect(new StreamableHTTPClientTransport(new URL(config.url),{requestInit:{headers:config.headers}}));
    const result=await mcp.callTool({name:'request_access',arguments:{purpose:'检查订单汇总的读取权限'}});
    const {id}=JSON.parse(result.content[0].text);
    const dialog=page.getByRole('dialog',{name:'AI 数据库访问'});
    const card=dialog.locator('#db-approval-'+id);
    await button(card,'批准使用账号').waitFor();
    assert.equal(previewCount(),2);
    report.approval=await verifyPreview(card,'approval');
    await card.screenshot({path:path.join(dir,'refreshed.png')});
    const grants=(await state()).grants;
    assert.deepEqual(grants.map(g=>[g.id,g.status]),[[id,'pending']]);
    assert.equal((await mcp.callTool({name:'get_readonly_connection',arguments:{id}})).isError,true);
    assert.equal((await mcp.callTool({name:'list_tables',arguments:{id}})).isError,true);
    const statements=reads();
    for(const entry of statements)assert.doesNotMatch(entry.sql,/\bops\s*\.|\b(?:from|join)\s+(?:"?orders"?|"?shipment_summary"?)(?:\s|$)/i);
    assert.equal(previewCount(),4);
    report.catalogReads=4;report.accountStatements=statements;report.issued=0;
    report.pendingAgentReceivedUri=false;
    await writeFile(path.join(dir,'verification.json'),JSON.stringify(report,null,2)+'\n');
    await button(card,'拒绝').click();
    await button(dialog,'停止 MCP').click();await button(dialog,'关闭').click();
  }finally{
    await mcp.close();
    admin('GRANT SELECT ON ops."Service checks" TO browser');
  }
  console.log('PASS: both previews show current table, view and column ACLs; four catalog reads, no issued URI or business query.');
}
