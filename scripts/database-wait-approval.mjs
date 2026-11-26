import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {Client as Mcp} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {Client as Pg} from 'pg';
import {startMcp} from './database-agent-access.mjs';

const dir=path.resolve('docs/plans/assets/database-wait-approval');
export async function exercise(app,page,psql,local,remote){
  await mkdir(dir,{recursive:true});
  for(const [db,marker] of [[local,'INVENTORY'],[remote,'ORDERS']]){
    psql(db,`CREATE TABLE ops.approval_check(marker text);
      INSERT INTO ops.approval_check VALUES ('${marker}'); GRANT SELECT ON ops.approval_check TO browser`);
  }
  const reads=db=>Number(psql(db,"SELECT coalesce(sum(calls),0) FROM pg_stat_statements WHERE userid='browser'::regrole AND query ILIKE '%approval_check%'"));
  const counts=()=>({orders:reads(remote),inventory:reads(local)});
  const config=await startMcp(app,page,['订单 · QA · inventory']);
  const panel=page.getByRole('dialog',{name:'AI 数据库访问'});
  const state=()=>page.evaluate(()=>window.reiPanel.database.request({kind:'agentAccess',operation:{action:'state'}}));
  const client=new Mcp({name:'approval-wait',version:'1'}),calls=[],report={calls};
  async function data(name,args){
    const entry={tool:name,args};calls.push(entry);
    const reply=await client.callTool({name,arguments:args});
    assert.ok(!reply.isError,reply.content[0]?.text);
    const result=JSON.parse(reply.content[0].text);
    if(result.status)entry.status=result.status;
    return result;
  }
  async function continueOnApproval(id){
    const decision=await data('access_status',{id,waitSeconds:45});
    assert.equal(decision.id,id);
    if(decision.status!=='active')return decision.status;
    const {uri}=await data('get_readonly_connection',{id});
    const pg=new Pg({connectionString:uri,application_name:'approval-wait'});
    try{
      await pg.connect();
      assert.deepEqual((await pg.query('SELECT marker FROM ops.approval_check')).rows,[{marker:'ORDERS'}]);
    }finally{await pg.end();}
    return decision.status;
  }
  try{
    await client.connect(new StreamableHTTPClientTransport(new URL(config.url),{requestInit:{headers:config.headers}}));
    const {connections}=await data('list_connections',{name:'QA',projectName:'订单'});
    assert.equal(connections.length,1);
    const request=purpose=>data('request_access',{connectionId:connections[0].connectionId,purpose});
    const first=await request('读取订单 QA 的环境标记');
    const card=panel.locator('#db-approval-'+first.id);
    const start=Date.now();
    const [approved]=await Promise.all([continueOnApproval(first.id),(async()=>{
      await card.waitFor();await delay(30000);
      report.beforeApproval=counts();assert.deepEqual(report.beforeApproval,{orders:0,inventory:0});
      assert.deepEqual((await state()).grants.map(g=>[g.id,g.status]),[[first.id,'pending']]);
      await card.screenshot({path:path.join(dir,'waiting.png')});
      await card.getByRole('button',{name:'批准使用账号'}).click();
    })()]);
    assert.equal(approved,'active');
    report.approvalElapsedMs=Date.now()-start;
    report.afterApproval=counts();assert.deepEqual(report.afterApproval,{orders:1,inventory:0});
    const second=await request('再次申请读取订单 QA 的环境标记');
    assert.equal((await data('access_status',{id:second.id})).status,'pending');
    const timeoutStart=Date.now();
    const pending=await data('access_status',{id:second.id,waitSeconds:1});
    report.timeoutElapsedMs=Date.now()-timeoutStart;
    assert.ok(report.timeoutElapsedMs>=990);assert.equal(pending.status,'pending');assert.equal(pending.id,second.id);
    const deniedCard=panel.locator('#db-approval-'+second.id);
    const [denied]=await Promise.all([continueOnApproval(second.id),(async()=>{
      await delay(500);
      assert.deepEqual((await state()).grants.filter(g=>g.status==='pending').map(g=>g.id),[second.id]);
      await deniedCard.getByRole('button',{name:'拒绝',exact:true}).click();
    })()]);
    assert.equal(denied,'denied');await deniedCard.getByText('已拒绝',{exact:true}).waitFor();
    assert.equal((await data('access_status',{id:second.id,waitSeconds:45})).status,'denied');
    assert.equal((await state()).grants.length,2);
    report.afterDenial=counts();assert.deepEqual(report.afterDenial,report.afterApproval);
    const recordedReads=id=>page.evaluate(async id=>{
      const {entries}=await window.reiPanel.database.request({kind:'agentAccess',operation:{action:'history',id}});
      return entries.filter(e=>e.operation==='query').map(e=>({sql:e.sql,outcome:e.outcome}));
    },id);
    report.approvedReads=await recordedReads(first.id);report.deniedReads=await recordedReads(second.id);
    assert.deepEqual(report.approvedReads,[{sql:'SELECT marker FROM ops.approval_check',outcome:'success'}]);
    assert.deepEqual(report.deniedReads,[]);
    await deniedCard.screenshot({path:path.join(dir,'denied.png')});
    await writeFile(path.join(dir,'verification.json'),JSON.stringify(report,null,2)+'\n');
    await panel.getByRole('button',{name:'关闭',exact:true}).click();
    console.log('PASS: original client resumed after approval, timeout retained request ID, denial ran zero business queries.');
  }finally{await client.close();}
}
