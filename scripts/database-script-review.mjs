import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {startMcp} from './database-agent-access.mjs';
import {prepareScriptFixture,sql} from './database-script-blind.mjs';

const dir=path.resolve('docs/plans/assets/database-script-review');
const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
const digest=source=>createHash('sha256').update(source).digest('hex');
export async function exercise(app,page,psql,local,remote,root){
  await mkdir(dir,{recursive:true});await page.setViewportSize({width:1280,height:1000});
  const {repo,ticket}=await prepareScriptFixture(psql,local,remote,root);
  psql(remote,"INSERT INTO ops.orders VALUES(43,'held'); INSERT INTO ops.shipment_holds VALUES(43,'等待地址复核','QA-ADDRESS-43')");
  const counter=path.join(repo,'starts'),file=path.join(repo,'check-order.mjs');
  await writeFile(counter,'');
  await writeFile(path.join(repo,'orders.mjs'),`import pg from 'pg';
import {appendFileSync} from 'node:fs';
appendFileSync('starts',process.pid+'\\n');
export async function lookupOrders(ids){
  const client=new pg.Client({connectionString:process.env.DATABASE_URL});
  await client.connect();
  try{
    for(const id of ids)console.log((await client.query(${JSON.stringify(sql)},[id])).rows[0].ticket);
  }finally{await client.end();}
}
`);
  const first="import {lookupOrders} from './orders.mjs';\n\nconst orders = [42];\nawait lookupOrders(orders);\n";
  const next=first.replace('[42]','[42, 43]');
  await writeFile(file,first);
  const config=await startMcp(app,page);
  const mcp=new Client({name:'script-source-review',version:'1'});
  const tool=async(name,args)=>{
    const reply=await mcp.callTool({name,arguments:args});assert.ok(!reply.isError,reply.content[0].text);return JSON.parse(reply.content[0].text);
  };
  const ipc=operation=>page.evaluate(op=>window.reiPanel.database.request({kind:'agentAccess',operation:op}),operation);
  try{
    await mcp.connect(new StreamableHTTPClientTransport(new URL(config.url),{requestInit:{headers:config.headers}}));
    const dialog=page.getByRole('dialog',{name:'AI 数据库访问'});
    const {id}=await tool('request_access',{purpose:'核对 QA 订单发货状态',tables:['orders','shipment_holds'].map(name=>({schema:'ops',name}))});
    const grant=dialog.locator('#db-approval-'+id);
    await button(grant,'批准任务权限').click();await button(grant,'撤销授权').waitFor();
    const {run}=await tool('request_script_run',{id,cwd:repo,script:'check-order.mjs',args:[]});
    const card=dialog.locator('#db-approval-'+run);
    const expand=card.locator('summary').filter({hasText:'查看入口脚本源码'});
    const source=card.getByLabel('入口脚本源码',{exact:true});
    await expand.click();assert.equal(await source.textContent(),first);
    await card.screenshot({path:path.join(dir,'source.png')});
    await writeFile(file,next);await button(card,'运行脚本').click();
    const changes=card.getByLabel('文件差异');
    await changes.waitFor();assert.match(await changes.textContent(),/-const orders = \[42\];\n\+const orders = \[42, 43\];/);
    await card.screenshot({path:path.join(dir,'changes.png')});
    await assert.rejects(ipc({action:'approveScript',id:run,revision:1}),/版本已更新/);
    const pending=await tool('script_run_status',{id,run});assert.equal(pending.status,'pending');assert.ok(!pending.started&&!pending.decision);
    assert.equal(pending.sourceHash,digest(next));assert.ok(!JSON.stringify(pending).includes('lookupOrders'));
    assert.equal(await readFile(counter,'utf8'),'');assert.deepEqual((await ipc({action:'history',id})).entries,[]);
    await expand.click();assert.equal(await source.textContent(),next);
    await button(card,'运行新版脚本').click();await card.getByText('已完成',{exact:true}).waitFor();
    const done=await tool('script_run_status',{id,run});
    assert.equal(done.exitCode,0);assert.deepEqual(done.stdout.trim().split('\n'),[ticket,'QA-ADDRESS-43']);
    await assert.rejects(ipc({action:'approveScript',id:run,revision:2}),/已处理/);
    const {entries,scripts}=await ipc({action:'history',id});
    assert.equal(scripts.length,1);assert.equal(scripts[0].sourceHash,digest(next));assert.ok(!JSON.stringify(scripts).includes('lookupOrders'));
    const queries=entries.filter(entry=>entry.operation==='query').reverse();
    assert.deepEqual(queries.map(q=>[q.scriptRunId,q.params,q.outcome]),[[run,['42'],'success'],[run,['43'],'success']]);
    const starts=(await readFile(counter,'utf8')).trim().split('\n');assert.equal(starts.length,1);
    await writeFile(path.join(dir,'verification.json'),JSON.stringify({first:digest(first),approved:done.sourceHash,oldCard:{status:pending.status,starts:0,queries:0},
      approvedCard:{starts:1,exitCode:done.exitCode,queries:queries.map(q=>({sql:q.sql,params:q.params})),tickets:done.stdout.trim().split('\n')}},null,2)+'\n');
    await button(dialog,'停止 MCP').click();await button(dialog,'关闭').click();
    console.log('PASS: stale approval launched nothing; revised entry approved once and queried only orders 42 and 43.');
  }finally{await mcp.close();}
}
