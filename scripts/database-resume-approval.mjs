import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {readFileSync} from 'node:fs';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {Client as Pg} from 'pg';
import {call,connect,issue} from './database-client-credentials.mjs';
import {startMcp} from './database-agent-access.mjs';
import {runGrantClient} from './database-recover-grants.mjs';

const assets=path.resolve('docs/plans/assets/database-resume-approval');
const script=fileURLToPath(import.meta.url);
const filters={projectName:'订单',purpose:'服务来源'};
const sql='SELECT origin FROM ops."Service checks" WHERE id=$1';
const button=(area,name)=>area.getByRole('button',{name,exact:true});
const emit=event=>process.stdout.write(JSON.stringify(event)+'\n');

async function resume(config){
  const client=await connect(config);
  try{
    for(const mismatch of [{...filters,projectName:'库存'},{...filters,purpose:'财务'}]){
      assert.deepEqual((await call(client,'list_pending_requests',mismatch)).requests,[]);
    }
    const {requests}=await call(client,'list_pending_requests',filters);
    assert.equal(requests.length,1);
    const [{id,name,database}]=requests;
    assert.equal(name,'QA');assert.equal(database,'inventory');
    const early=await client.callTool({name:'get_readonly_connection',arguments:{id}});
    assert.ok(early.isError);assert.match(early.content[0].text,/需要有效的任务授权/);
    const start=Date.now();
    const pending=await call(client,'access_status',{id,waitSeconds:1});
    assert.equal(pending.status,'pending');assert.equal(pending.id,id);
    const elapsed=Date.now()-start;
    assert.ok(elapsed>=990);
    const decision=call(client,'access_status',{id,waitSeconds:45});
    emit({phase:'waiting',pid:process.pid,id,preApprovalError:early.content[0].text,firstWaitMs:elapsed,status:pending.status});
    const approved=await decision;
    assert.equal(approved.status,'active');assert.equal(approved.id,id);
    assert.deepEqual((await call(client,'list_pending_requests',filters)).requests,[]);
    const {uri}=await call(client,'get_readonly_connection',{id});
    const pg=new Pg({connectionString:uri,application_name:'resumed-pending-request',connectionTimeoutMillis:3000});
    try{
      await pg.connect();
      const {rows}=await pg.query(sql,[1]);assert.deepEqual(rows,[{origin:'REMOTE'}]);
      emit({phase:'queried',id,status:approved.status,sql,params:[1],rows});
    }finally{await pg.end();}
  }finally{await client.close();}
}
if(process.argv[1]===script)await resume(JSON.parse(readFileSync(0,'utf8')));

export async function exercise(app,page){
  await mkdir(assets,{recursive:true});
  await startMcp(app,page,['订单 · QA · inventory','库存 · QA · inventory']);
  const panel=page.getByRole('dialog',{name:'AI 数据库访问'});
  const desktop=await connect(await issue(app,panel,'桌面助手'));
  const config=await issue(app,panel,'本地脚本');
  const state=()=>page.evaluate(()=>window.reiPanel.database.request({kind:'agentAccess',operation:{action:'state'}}));
  let child;
  try{
    const first=runGrantClient('request',config);
    const [{id,status}]=(await state()).grants;
    assert.equal(status,'pending');
    const card=panel.locator('#db-approval-'+id);
    const events=[];
    // The new process reads only the original MCP URL and bearer header from stdin.
    child=spawn(process.execPath,[script],{stdio:['pipe','pipe','inherit'],timeout:60000});
    const exit=new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});
    child.stdin.end(JSON.stringify(config));
    for await(const line of createInterface({input:child.stdout})){
      const event=JSON.parse(line);events.push(event);assert.equal(event.id,id);
      if(event.phase!=='waiting')continue;
      assert.notEqual(event.pid,first.pid);
      for(const args of [{},filters])assert.deepEqual((await call(desktop,'list_pending_requests',args)).requests,[]);
      const foreign=await desktop.callTool({name:'access_status',arguments:{id}});
      assert.ok(foreign.isError);assert.match(foreign.content[0].text,/未知的访问申请/);
      assert.deepEqual((await state()).grants.map(g=>[g.id,g.status]),[[id,'pending']]);
      assert.equal(await panel.locator('[id^="db-approval-"]').count(),1);
      await card.getByText('MCP 客户端 · 本地脚本',{exact:true}).waitFor();
      await card.screenshot({path:path.join(assets,'waiting.png')});
      await button(card,'批准使用账号').click();
    }
    assert.equal(await exit,0);assert.deepEqual(events.map(e=>e.phase),['waiting','queried']);
    assert.deepEqual((await state()).grants.map(g=>[g.id,g.status]),[[id,'active']]);
    assert.equal(await panel.locator('[id^="db-approval-"]').count(),1);
    await card.getByText('已授权',{exact:true}).waitFor();
    await button(card,'查询记录').click();
    const history=page.getByRole('dialog',{name:'查询记录'});
    const query=history.locator('article').filter({has:page.locator(':scope > code').filter({hasText:sql})});
    await query.waitFor();
    assert.equal(await query.count(),1);
    await button(query,'查看留档结果').click();
    await query.getByRole('cell',{name:'REMOTE',exact:true}).waitFor();
    await history.screenshot({path:path.join(assets,'result.png')});
    await button(history,'关闭').click();
    await writeFile(path.join(assets,'verification.json'),JSON.stringify({first,filters,events,approvalCards:1,desktopMatches:0,foreignStatusDenied:true},null,2)+'\n');
    console.log('PASS: restarted script found its pending request, waited and queried orders QA with one approval; desktop client isolated.');
  }finally{if(child && child.exitCode===null)child.kill();await desktop.close();}
}
