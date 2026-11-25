import assert from 'node:assert/strict';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {mkdir} from 'node:fs/promises';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const shots=path.resolve('docs/plans/assets/database-agent-access');
const button=(p,name)=>p.getByRole('button',{name,exact:true});
const purpose='定位预发布环境中服务检查的来源';
export async function exercise(app,page,psql,remote){
  await mkdir(shots,{recursive:true});
  psql(remote,'CREATE TABLE ops.billing (id int); GRANT SELECT ON ops.billing TO browser');
  await button(page,'AI 访问').click();await button(page,'启用 MCP').click();
  await button(page,'复制客户端配置').waitFor();
  const config=await app.evaluate(async({clipboard,BrowserWindow})=>{
    // Keep the test configuration off the operator’s system clipboard.
    let copied;const original=clipboard.writeText;
    clipboard.writeText=s=>{copied=s;};
    try{await BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('index.html')).webContents.executeJavaScript(
      "Array.from(document.querySelectorAll('button')).find(b=>b.textContent==='复制客户端配置').click()");
      for(let i=0;i<100 && !copied;i++)await new Promise(resolve=>setTimeout(resolve,25));
      return JSON.parse(copied).mcpServers['rei-database'];
    }finally{clipboard.writeText=original;}
  });
  assert.equal((await fetch(config.url,{method:'POST'})).status,403);
  const client=new Client({name:'external-db-acceptance',version:'1'});
  try{
    await client.connect(new StreamableHTTPClientTransport(new URL(config.url),{requestInit:{headers:config.headers}}));
    assert.deepEqual((await client.listTools()).tools.map(t=>t.name).sort(),['access_status','list_tables','read_rows','request_access']);
    const call=(name,args={})=>client.callTool({name,arguments:args});
    const data=async(name,args)=>{const r=await call(name,args);assert.ok(!r.isError,r.content[0]?.text);return JSON.parse(r.content[0].text);};
    const catalog=await data('list_tables');
    assert.equal(catalog.connection,'远端预发布库');assert.equal(catalog.database,'inventory');
    const table={schema:'ops',name:'Service checks'},other={schema:'ops',name:'billing'};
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
    await button(dialog,'批准只读访问').click();assert.deepEqual((await data('access_status',{id})).approved,[table]);
    assert.equal((await call('read_rows',{id,table:other})).isError,true);
    assert.equal((await data('read_rows',{id,table,limit:2})).more,true);
    assert.deepEqual(await data('read_rows',read),{columns:['id','origin','note'],rows:[['1','REMOTE',null]],more:false});
    // Hold a fixture lock so revocation overlaps a real in-flight PostgreSQL read.
    const locked=promisify(execFile)('docker',['exec',remote,'psql','-U','postgres','-d','inventory','-v','ON_ERROR_STOP=1',
      '-c',`BEGIN; LOCK TABLE ops."Service checks" IN ACCESS EXCLUSIVE MODE; SELECT pg_sleep(6); COMMIT`]);
    const waitFor=async(sql)=>{
      for(let i=0;i<30;i++){if(psql(remote,sql)==='t')return;await delay(50);}
      assert.fail('Expected fixture wait state');
    };
    await waitFor("SELECT EXISTS(SELECT FROM pg_stat_activity WHERE wait_event='PgSleep' AND query LIKE 'BEGIN; LOCK TABLE%')");
    const interrupted=call('read_rows',read);
    await waitFor("SELECT EXISTS(SELECT FROM pg_stat_activity WHERE application_name='reiPanel MCP' AND wait_event_type='Lock')");
    await button(dialog,'撤销授权').click();
    assert.equal((await interrupted).isError,true);await locked;
    assert.equal((await data('access_status',{id})).status,'revoked');
    assert.equal((await call('read_rows',read)).isError,true);
    psql(remote,`UPDATE ops."Service checks" SET note='changed after revoke' WHERE id=1`);
    await button(dialog,'关闭').click();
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
  assert.deepEqual(await success.locator('tbody td').allTextContents(),['1','REMOTE','NULL']);
  assert.ok(await success.locator('tbody').evaluate(el=>{
    const visible=el.closest('.db-access-body').getBoundingClientRect(),row=el.getBoundingClientRect();
    return row.top>=visible.top-1 && row.bottom<=visible.bottom+1;
  }),'Archived row should be visible immediately after opening');
  await dialog.screenshot({path:path.join(shots,'archived.png')});
  await button(dialog,'关闭').click();
  console.log('PASS: external MCP, SSH scope, deny, partial approval, bounded reads, revoke, original result retained after restart');
}
