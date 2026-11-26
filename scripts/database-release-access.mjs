import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {Client as Pg} from 'pg';
import {startMcp} from './database-agent-access.mjs';
import {call,connect,issue} from './database-client-credentials.mjs';

const assets=path.resolve('docs/plans/assets/database-release-access');
const button=(area,name)=>area.getByRole('button',{name,exact:true});
const sql='SELECT id,origin FROM ops."Service checks" WHERE id=$1';
const audit=(page,id)=>page.evaluate(async id=>{
  const {entries}=await window.reiPanel.database.request({kind:'agentAccess',operation:{action:'history',id}});
  return entries.filter(e=>e.operation==='query').map(e=>({sql:e.sql,params:e.params,outcome:e.outcome,session:e.session.id}));
},id);
async function read(pg,id){
  const {rows}=await pg.query(sql,[id]);
  assert.equal(Number(rows[0].id),id);
  assert.equal(rows[0].origin,'REMOTE');
  return rows;
}
export async function exercise(app,page){
  await mkdir(assets,{recursive:true});
  await startMcp(app,page,['订单 · QA · inventory']);
  const panel=page.getByRole('dialog',{name:'AI 数据库访问'});
  const clients=[];
  try{
    for(const name of ['本地脚本','桌面助手']){
      const client=await connect(await issue(app,panel,name));
      const entry={client,name};clients.push(entry);
      const {connections}=await call(client,'list_connections',{projectName:'订单',name:'QA'});
      assert.equal(connections.length,1);
      const grant=await call(client,'request_access',{connectionId:connections[0].connectionId,purpose:'核对订单 QA 的服务来源'});
      const card=panel.locator('#db-approval-'+grant.id);
      await card.getByText('MCP 客户端 · '+name,{exact:true}).waitFor();
      assert.deepEqual(await card.locator('.db-grant-target dd').allTextContents(),['订单','QA','inventory']);
      await button(card,'批准使用账号').click();
      await card.getByText('已授权',{exact:true}).waitFor();
      const {uri}=await call(client,'get_readonly_connection',{id:grant.id});
      const pg=new Pg({connectionString:uri,application_name:'release-test',connectionTimeoutMillis:3000});
      Object.assign(entry,{card,id:grant.id,uri,pg});
      pg.on('error',()=>{});
      await pg.connect();await read(pg,1);
    }
    const [script,desktop]=clients;
    const wrong=await script.client.callTool({name:'release_access',arguments:{id:desktop.id}});
    assert.ok(wrong.isError);assert.match(wrong.content[0].text,/未知的访问申请/);
    const disconnected=new Promise(resolve=>script.pg.once('end',resolve));
    const start=Date.now();
    const receipt=await call(script.client,'release_access',{id:script.id});
    assert.equal(receipt.status,'released');assert.equal(receipt.credential.name,'本地脚本');
    assert.ok(receipt.ended>=start && receipt.ended<=Date.now());
    const timeout=AbortSignal.timeout(5000);
    await Promise.race([disconnected,new Promise((_,reject)=>timeout.addEventListener('abort',()=>reject(Error('script still connected')),{once:true}))]);
    await assert.rejects(script.pg.query(sql,[2]));
    const retry=new Pg({connectionString:script.uri,connectionTimeoutMillis:3000});
    try{await assert.rejects(retry.connect());}finally{await retry.end();}
    assert.deepEqual(await call(script.client,'release_access',{id:script.id}),receipt);
    assert.deepEqual((await call(script.client,'list_active_grants',{})).grants,[]);
    assert.deepEqual((await call(desktop.client,'list_active_grants',{})).grants.map(g=>g.id),[desktop.id]);
    await read(desktop.pg,2);
    const desktopQueries=await audit(page,desktop.id),scriptQueries=await audit(page,script.id);
    assert.equal(desktopQueries.length,2);assert.equal(desktopQueries[0].session,desktopQueries[1].session);
    assert.equal(scriptQueries.length,1);assert.equal(scriptQueries[0].sql,sql);
    assert.ok([...desktopQueries,...scriptQueries].every(e=>e.outcome==='success'));
    await script.card.getByText('已归还',{exact:true}).waitFor();
    await desktop.card.getByText('已授权',{exact:true}).waitFor();
    const iso=new Date(receipt.ended).toISOString();
    assert.equal(await script.card.locator('time').getAttribute('datetime'),iso);
    await script.card.getByText(/本地脚本主动归还/).waitFor();
    await script.card.screenshot({path:path.join(assets,'released.png')});
    await button(panel,'关闭').click();
    return {receipt,desktopQueries,scriptQueries,oldSessionDisconnected:true,oldUriRejected:true,
      otherGrantReleaseRejected:true,duplicateReleaseSameReceipt:true};
  }finally{
    for(const {pg,client} of clients){await pg?.end();await client.close();}
  }
}
export async function afterRestart(page,report){
  await button(page,'AI 访问').click();
  const card=page.locator('#db-approval-'+report.receipt.id);
  await card.getByText('已归还',{exact:true}).waitFor();
  await button(card,'查询记录').click();
  const history=page.getByRole('dialog',{name:'查询记录'});
  await history.getByText(/本地脚本主动归还/).waitFor();
  assert.equal(await history.locator('time').getAttribute('datetime'),new Date(report.receipt.ended).toISOString());
  const row=history.locator('article').filter({has:page.locator(':scope > code').filter({hasText:sql})});
  assert.equal(await row.count(),1);
  await button(row,'查看留档结果').click();
  const result=row.getByRole('table',{name:'留档结果'});
  await result.getByRole('cell',{name:'REMOTE',exact:true}).waitFor();
  report.archivedValues=await result.locator('tbody td').allTextContents();
  assert.deepEqual(report.archivedValues,['1','REMOTE']);
  await history.screenshot({path:path.join(assets,'archived.png')});
  await button(history,'关闭').click();
  await writeFile(path.join(assets,'verification.json'),JSON.stringify(report,null,2)+'\n');
  console.log('PASS: release_access closed only its own grant; desktop reused the same pg session; release actor, time and query results survived restart.');
}
