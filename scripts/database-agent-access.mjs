import assert from 'node:assert/strict';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {mkdir} from 'node:fs/promises';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const shots=path.resolve(process.env.REI_DB_ACCESS_SHOTS??'docs/plans/assets/database-agent-access');
const button=(p,name)=>p.getByRole('button',{name,exact:true});
const purpose='核对预发布订单的来源';
export async function startMcp(app,page,shares=[]){
  await button(page,'AI 访问').click();
  for(const name of shares)await page.getByRole('checkbox',{name,exact:true}).check();
  await button(page,'启用 MCP').click();
  await button(page,'复制客户端配置').waitFor();
  return app.evaluate(async({clipboard,BrowserWindow})=>{
    // Keep the test configuration off the operator’s system clipboard.
    let copied;const original=clipboard.writeText;
    clipboard.writeText=s=>{copied=s;};
    try{await BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('index.html')).webContents.executeJavaScript(
      "Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='复制客户端配置').click()");
      for(let i=0;i<100 && !copied;i++)await new Promise(resolve=>setTimeout(resolve,25));
      return Object.values(JSON.parse(copied).mcpServers)[0];
    }finally{clipboard.writeText=original;}
  });
}
export async function exercise(app,page,psql,remote){
  await mkdir(shots,{recursive:true});
  psql(remote,`CREATE TABLE ops.orders AS SELECT * FROM ops."Service checks";
    GRANT SELECT ON ops.orders TO browser;
    ALTER TABLE ops.orders ENABLE ROW LEVEL SECURITY;
    CREATE FUNCTION ops.order_visible() RETURNS boolean LANGUAGE plpgsql AS $$
      BEGIN PERFORM pg_advisory_xact_lock_shared(42731); RETURN left(current_user,8)='rei_mcp_'; END $$;
    CREATE POLICY mcp_orders ON ops.orders FOR SELECT USING (ops.order_visible());
    CREATE TABLE ops.billing (id int); GRANT SELECT ON ops.billing TO browser`);
  const config=await startMcp(app,page);
  assert.equal((await fetch(config.url,{method:'POST'})).status,403);
  const client=new Client({name:'external-db-acceptance',version:'1'});
  try{
    await client.connect(new StreamableHTTPClientTransport(new URL(config.url),{requestInit:{headers:config.headers}}));
    assert.deepEqual((await client.listTools()).tools.map(t=>t.name).sort(),['access_status','describe_table','get_readonly_connection','get_reviewed_connection','list_connections','list_tables','propose_update','query_sql','read_query_result','read_rows','read_script_results','request_access','request_script_run','request_update_connection','script_run_status','update_status']);
    const call=(name,args={})=>client.callTool({name,arguments:args});
    const data=async(name,args)=>{const r=await call(name,args);assert.ok(!r.isError,r.content[0]?.text);return JSON.parse(r.content[0].text);};
    const catalog=await data('list_tables');
    assert.equal(catalog.connection,'远端预发布库');assert.equal(catalog.database,'inventory');
    const table={schema:'ops',name:'orders'},other={schema:'ops',name:'billing'};
    assert.ok(catalog.tables.some(t=>t.name===other.name));
    await button(page,'关闭').click();
    const denied=await data('request_access',{purpose:'检查费用表',tables:[other]});
    await button(page,'拒绝').click();assert.equal((await data('access_status',{id:denied.id})).status,'denied');
    const {id}=await data('request_access',{purpose,tables:[table,other]});
    const read={id,table,limit:2,filter:{column:'id',value:'1'}};
    assert.equal((await call('read_rows',read)).isError,true);
    const dialog=page.getByRole('dialog',{name:'AI 数据库访问'});
    await dialog.getByLabel('ops.billing',{exact:true}).uncheck();
    await dialog.screenshot({path:path.join(shots,'approval.png')});
    const role='rei_mcp_'+id.replaceAll('-','');
    const exists=()=>psql(remote,"SELECT EXISTS(SELECT FROM pg_roles WHERE rolname='"+role+"')");
    await button(dialog,'批准任务权限').click();
    await dialog.getByRole('alert').filter({hasText:'CREATEROLE'}).waitFor();
    assert.equal(exists(),'f');assert.equal((await data('access_status',{id})).status,'pending');
    psql(remote,'ALTER ROLE browser CREATEROLE; GRANT USAGE ON SCHEMA ops TO browser WITH GRANT OPTION; GRANT SELECT ON ops.orders TO browser WITH GRANT OPTION; GRANT SELECT(id) ON ops.billing TO PUBLIC');
    await button(dialog,'批准任务权限').click();await dialog.getByRole('alert').filter({hasText:'PUBLIC'}).waitFor();
    assert.equal(exists(),'f');
    psql(remote,'REVOKE SELECT(id) ON ops.billing FROM PUBLIC');
    await button(dialog,'批准任务权限').click();await button(dialog,'撤销授权').waitFor();
    assert.deepEqual((await data('access_status',{id})).approved,[table]);
    assert.equal(psql(remote,"SELECT rolcanlogin OR rolcreaterole OR rolsuper OR rolbypassrls FROM pg_roles WHERE rolname='"+role+"'"),'f');
    await dialog.screenshot({path:path.join(shots,'postgres-role.png')});
    const deniedSql=async sql=>assert.rejects(promisify(execFile)('docker',['exec',remote,'psql','-X','-U','postgres','-d','inventory',
      '-v','ON_ERROR_STOP=1','-v','VERBOSITY=verbose','-c','BEGIN READ WRITE; SET LOCAL ROLE '+role+'; '+sql+'; ROLLBACK']),
      e=>e.stderr.includes('42501') && e.stderr.includes('permission denied for table'));
    assert.ok(psql(remote,'BEGIN; SET LOCAL ROLE '+role+'; SELECT origin FROM ops.orders WHERE id=1; ROLLBACK').includes('REMOTE'));
    await deniedSql('SELECT * FROM ops.billing');
    await deniedSql("UPDATE ops.orders SET note='changed' WHERE id=1");
    assert.equal(psql(remote,'SELECT note IS NULL FROM ops.orders WHERE id=1'),'t');
    console.log('PASS: PostgreSQL NOLOGIN role reads orders; unapproved SELECT and approved-table UPDATE both rejected with 42501');

    assert.equal((await call('read_rows',{id,table:other})).isError,true);
    assert.equal((await data('read_rows',{id,table,limit:2})).more,true);
    const {queryRef,...preview}=await data('read_rows',read);
    assert.ok(Number.isSafeInteger(queryRef)&&queryRef>0);
    assert.deepEqual(preview,{columns:['id','origin','note'],rows:[['1','REMOTE',null]],more:false});
    // Hold a fixture lock so revocation overlaps a real in-flight PostgreSQL read.
    const locked=promisify(execFile)('docker',['exec',remote,'psql','-U','postgres','-d','inventory','-v','ON_ERROR_STOP=1',
      '-c',`BEGIN; SELECT pg_advisory_xact_lock(42731); SELECT pg_sleep(6); COMMIT`]);
    const waitFor=async(sql)=>{
      for(let i=0;i<30;i++){if(psql(remote,sql)==='t')return;await delay(50);}
      assert.fail('Expected fixture wait state');
    };
    await waitFor("SELECT EXISTS(SELECT FROM pg_stat_activity WHERE wait_event='PgSleep' AND query LIKE 'BEGIN; SELECT pg_advisory_xact_lock(%')");
    const interrupted=call('read_rows',read);
    await waitFor("SELECT EXISTS(SELECT FROM pg_stat_activity WHERE application_name='reiPanel MCP "+id+"' AND wait_event='advisory' AND query LIKE 'SELECT r.*%')");
    await button(dialog,'撤销授权').click();
    assert.equal((await interrupted).isError,true);
    await waitFor("SELECT NOT EXISTS(SELECT FROM pg_stat_activity WHERE application_name='reiPanel MCP "+id+"')");
    await locked;assert.equal(exists(),'t');await button(dialog,'清理角色').click();await dialog.getByText(/PostgreSQL 角色 · 已清理/).waitFor();assert.equal(exists(),'f');
    assert.equal((await data('access_status',{id})).status,'revoked');
    assert.equal((await call('read_rows',read)).isError,true);
    psql(remote,`UPDATE ops.orders SET note='changed after revoke' WHERE id=1`);
    const approveAnother=async purpose=>{
      const next=await data('request_access',{purpose,tables:[table]});
      await button(dialog,'批准任务权限').click();
      await dialog.locator('.db-access-card').filter({hasText:purpose}).getByText('已授权',{exact:true}).waitFor();
      return data('access_status',{id:next.id});
    };
    const expiring=await approveAnother('验证授权到期');
    assert.equal(expiring.expires-expiring.decided,15*60000);
    // Advance only the isolated Electron main-process wall clock for one MCP request.
    await app.evaluate((_,expires)=>{globalThis.restoreAccessClock=Date.now;Date.now=()=>expires+1;},expiring.expires);
    try{assert.equal((await call('read_rows',{...read,id:expiring.id})).isError,true);}
    finally{await app.evaluate(()=>{Date.now=globalThis.restoreAccessClock;delete globalThis.restoreAccessClock;});}
    const expired=dialog.locator('.db-access-card').filter({hasText:'验证授权到期'});
    await expired.getByText('已过期',{exact:true}).waitFor();
    assert.equal(psql(remote,"SELECT count(*) FROM pg_roles WHERE rolname='"+expiring.role+"'"),'1');
    await button(expired,'清理角色').click();
    await expired.getByText(/PostgreSQL 角色 · 已清理/).waitFor();
    assert.equal(psql(remote,"SELECT count(*) FROM pg_roles WHERE rolname='"+expiring.role+"'"),'0');
    const {role:remaining}=await approveAnother('验证工作台退出后保留角色');
    assert.equal(psql(remote,"SELECT count(*) FROM pg_roles WHERE rolname='"+remaining+"'"),'1');
    await button(dialog,'关闭').click();
    return remaining;
  }finally{await client.close();}
}
export async function afterRestart(page){
  await button(page,'AI 访问').click();
  const card=page.locator('.db-access-card').filter({hasText:purpose});
  await card.getByText('已撤销',{exact:true}).waitFor();
  await button(card,'查询记录').click();
  const dialog=page.getByRole('dialog',{name:'查询记录'});
  const success=dialog.locator('.db-access-card').filter({hasText:'参数 [3,"1"]'}).filter({hasText:'查看留档结果'});
  await button(success,'查看留档结果').click();
  await success.getByText(/执行角色 rei_mcp_/).waitFor();
  assert.deepEqual(await success.locator('tbody td').allTextContents(),['1','REMOTE','NULL']);
  assert.ok(await success.locator('tbody').evaluate(el=>{
    const visible=el.closest('.db-access-body').getBoundingClientRect(),row=el.getBoundingClientRect();
    return row.top>=visible.top-1 && row.bottom<=visible.bottom+1;
  }),'Archived row should be visible immediately after opening');
  await dialog.screenshot({path:path.join(shots,'archived.png')});
  await button(dialog,'关闭').click();
  console.log('PASS: external MCP, SSH scope, deny, partial approval, bounded reads, revoke, original result retained after restart');
}
