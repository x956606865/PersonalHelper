import assert from 'node:assert/strict';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {mkdir,writeFile} from 'node:fs/promises';
import {Client as Pg} from 'pg';
import {Client as Mcp} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {startMcp} from './database-agent-access.mjs';

const shots=path.resolve('docs/plans/assets/database-restore-mcp');
const button=(page,name)=>page.getByRole('button',{name,exact:true});
const dialog=page=>page.getByRole('dialog',{name:'AI 数据库访问'});
const restoreLabel='下次打开工作台时恢复 MCP';
const state=page=>page.evaluate(()=>window.reiPanel.database.request({kind:'agentAccess',operation:{action:'state'}}));
async function withClient(config,fn){
  const client=new Mcp({name:'restore-test',version:'1'});
  try{
    await client.connect(new StreamableHTTPClientTransport(new URL(config.url),{requestInit:{headers:config.headers}}));
    const call=(name,args={})=>client.callTool({name,arguments:args});
    return await fn(async(name,args)=>{const result=await call(name,args);assert.ok(!result.isError,result.content[0].text);return JSON.parse(result.content[0].text);},call);
  }finally{await client.close();}
}
export async function prepare(app,page){
  await mkdir(shots,{recursive:true});
  const config=await startMcp(app,page,['订单 · QA · inventory','库存 · QA · inventory']);
  const panel=dialog(page),restore=panel.getByLabel(restoreLabel);
  assert.equal(await restore.isChecked(),false);
  await restore.check();
  await panel.getByRole('checkbox',{name:'库存 · QA · inventory'}).uncheck();
  const fixture=await withClient(config,async data=>{
    const {connections}=await data('list_connections');assert.deepEqual(connections.map(c=>c.projectName),['订单']);
    const connectionId=connections[0].connectionId;
    const grant=await data('request_access',{purpose:'验证重开后的授权期限',connectionId});
    await button(panel.locator('#db-approval-'+grant.id),'批准使用账号').click();
    const {uri}=await data('get_readonly_connection',{id:grant.id});
    const pg=new Pg({connectionString:uri});
    try{await pg.connect();assert.equal((await pg.query('SELECT origin FROM ops."Service checks" LIMIT 1')).rows[0].origin,'REMOTE');}
    finally{await pg.end();}
    return {id:grant.id,uri,connectionId,config};
  });
  await button(panel,'关闭').click();
  await button(page,'今日').click();
  const existing=new Pg({connectionString:fixture.uri});
  existing.on('error',()=>{});
  try{
    await existing.connect();const before=(await existing.query('SELECT origin FROM ops."Service checks" LIMIT 1')).rows;
    await page.reload();await button(page,'数据库').waitFor();
    assert.deepEqual((await existing.query('SELECT origin FROM ops."Service checks" LIMIT 1')).rows,before);
    await withClient(config,async data=>assert.equal((await data('access_status',{id:fixture.id})).status,'active'));
  }finally{await existing.end();}
  console.log('PASS: the live temporary connection and its grant survived the main window reload.');
  return fixture;
}
export async function verifyRestored(page,f,before,sessions){
  await button(page,'数据库').waitFor();
  for(let attempt=0;;attempt++){
    const current=await state(page);
    assert.ok(!current.restoreError,current.restoreError);
    if(current.endpoint){assert.equal(current.endpoint,f.config.url);break;}
    assert.ok(attempt<100,'MCP failed to restore');
    await delay(100);
  }
  await withClient(f.config,async(data,call)=>{
    const {connections}=await data('list_connections');
    assert.deepEqual(connections.map(c=>[c.connectionId,c.projectName,c.name,c.database]),[[f.connectionId,'订单','QA','inventory']]);
    const s=await state(page);assert.equal(s.endpoints.length,0);assert.equal(s.rememberMcp,true);
    assert.equal(s.grants.find(g=>g.id===f.id)?.status,'revoked');
    assert.ok((await call('get_readonly_connection',{id:f.id})).isError);
    const stale=new Pg({connectionString:f.uri,connectionTimeoutMillis:2000});
    try{await assert.rejects(stale.connect());}finally{await stale.end();}
    const after=sessions();assert.deepEqual(after,before);
    f.report={reloadPreservedOriginalConnection:true,inventory:{before:before[0],after:after[0]},orders:{before:before[1],after:after[1]},discovered:connections.map(c=>c.projectName)};
    const grant=await data('request_access',{purpose:'重开后再次访问订单',connectionId:f.connectionId});
    assert.equal(grant.status,'pending');assert.ok((await call('get_readonly_connection',{id:grant.id})).isError);
  });
  const panel=dialog(page);
  await panel.getByText('重开后再次访问订单',{exact:true}).waitFor();
  await panel.locator('.db-access-body').evaluate(el=>el.scrollTop=0);
  assert.equal(await panel.getByLabel(restoreLabel).isChecked(),true);
  await panel.screenshot({path:path.join(shots,'restored.png')});
  await button(panel,'停止 MCP').click();await button(panel,'启用 MCP').waitFor();
  await button(panel,'关闭').click();
}
export async function verifyStopped(page,f){
  await button(page,'数据库').waitFor();
  const s=await state(page);assert.equal(s.rememberMcp,true);assert.equal(s.endpoint,undefined);
  assert.deepEqual(s.shared,[f.connectionId]);
  await assert.rejects(fetch(f.config.url,{method:'POST',headers:f.config.headers}),e=>e.cause?.code==='ECONNREFUSED');
  await button(page,'数据库').click();await button(page,'AI 访问').click();
  const panel=dialog(page);await button(panel,'启用 MCP').waitFor();
  assert.equal(await panel.getByLabel('订单 · QA · inventory').isChecked(),true);
  assert.equal(await panel.getByLabel('库存 · QA · inventory').isChecked(),false);
  await panel.screenshot({path:path.join(shots,'stopped.png')});
  await button(panel,'关闭').click();
  await writeFile(path.join(shots,'verification.json'),JSON.stringify({...f.report,oldGrantRevoked:true,oldUriRejected:true,newRequest:'pending',stoppedAfterRestart:true},null,2)+'\n');
  console.log('PASS: MCP restored at original address, discovery opened no PG sessions, previous grant rejected, explicit stop persisted.',f.report);
}
