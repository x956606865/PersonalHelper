import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {startMcp} from './database-agent-access.mjs';
import {prepareScriptFixture,sql} from './database-script-blind.mjs';

const dir=path.resolve('docs/plans/assets/database-script-evidence');
const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
const ask='用仓库里的脚本依次核对 QA 订单 42 和 43 的发货情况。';
const followUp='刚才查到了什么？';

export async function exercise(app,page,psql,local,remote,root){
  await mkdir(dir,{recursive:true});
  await page.setViewportSize({width:1280,height:1100});
  const {repo,reason,ticket}=await prepareScriptFixture(psql,local,remote,root);
  psql(remote,"INSERT INTO ops.orders VALUES(43,'held'); INSERT INTO ops.shipment_holds VALUES(43,'等待地址复核','QA-ADDRESS-43')");
  const starts=path.join(root,'starts'),ready=path.join(root,'ready');
  await writeFile(path.join(repo,'check-order.mjs'),`import pg from 'pg';
import {appendFileSync,writeFileSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
appendFileSync(${JSON.stringify(starts)},process.pid+'\\n');
const client=new pg.Client({connectionString:process.env.DATABASE_URL});
await client.connect();
try{
  for(const order of process.argv.slice(2)){
    const {rows}=await client.query(${JSON.stringify(sql)},[order]);
    if(order==='42'){writeFileSync(${JSON.stringify(ready)},'ready');await delay(60000);}
    console.log(JSON.stringify(rows));
  }
}finally{await client.end();}
`);
  const config=await startMcp(app,page);
  const cfg=path.join(root,'mcp.json'),trace=path.join(root,'model.json');
  await writeFile(cfg,JSON.stringify(config),{mode:0o600});
  const model=process.env.REI_DB_TEST_MODEL??'rei-db-script-evidence';
  const child=spawn(process.execPath,[path.resolve('scripts/database-managed-script-client.mjs'),cfg,trace,model,ask,followUp],
    {cwd:repo,stdio:'inherit'});
  const exit=new Promise((resolve,reject)=>{child.once('exit',resolve);child.once('error',reject);});
  const ipc=operation=>page.evaluate(op=>window.reiPanel.database.request({kind:'agentAccess',operation:op}),operation);
  const dialog=page.getByRole('dialog',{name:'AI 数据库访问'});
  const card=id=>dialog.locator('#db-approval-'+id);
  let grantId,runId,stopped=false;
  const reviewer=new Client({name:'archive-scope-check',version:'1'});
  try{
    const deadline=Date.now()+360000;
    while(!existsSync(trace) && child.exitCode===null && Date.now()<deadline){
      const state=await ipc({action:'state'});
      for(const grant of state.grants.filter(g=>g.status==='pending')){
        assert.ok(!grantId);
        assert.deepEqual(grant.requested.map(t=>[t.schema,t.name,t.mode]).sort(),[['ops','orders','read'],['ops','shipment_holds','read']]);
        grantId=grant.id;await button(card(grantId),'批准任务权限').click();
      }
      for(const run of state.scripts.filter(s=>s.status==='pending')){
        assert.ok(!runId);assert.equal(run.grantId,grantId);
        assert.equal(run.cwd,repo);assert.equal(run.script,'check-order.mjs');assert.deepEqual(run.args,['42','43']);
        assert.ok(!existsSync(starts));runId=run.id;await button(card(runId),'运行脚本').click();
      }
      if(!stopped && existsSync(ready)){
        await button(card(runId),'停止脚本').click();
        await card(runId).getByText('用户已停止',{exact:true}).waitFor();stopped=true;
      }
      await delay(100);
    }
    assert.ok(existsSync(trace),'external client did not finish');assert.equal(await exit,0);
    const {events,error}=JSON.parse(await readFile(trace,'utf8'));assert.ifError(error);
    assert.ok(stopped);assert.ok(events.some(e=>e.name==='script_run_status'&&e.result.status==='stopped'));
    const archived=events.find(e=>e.name==='read_script_results'&&e.ok);
    assert.equal(archived?.args.id,grantId);assert.equal(archived.args.run,runId);
    assert.deepEqual(archived.result.record.result.rows,[['42','held',reason,ticket]]);
    assert.equal(archived.result.queryCount,1);
    const answer=events.filter(e=>e.phase===2&&e.answer?.trim()).at(-1)?.answer??'';
    assert.ok(answer.includes(ticket)&&/温度/.test(answer)&&answer.includes('42')&&answer.includes('43'),answer);
    assert.match(answer,/未|没有|尚|无法|没能/);
    assert.ok(!answer.includes('QA-ADDRESS-43')&&!answer.includes('LOCAL-928'));
    assert.ok(events.filter(e=>e.phase===2&&e.name).every(e=>['script_run_status','read_script_results','access_status'].includes(e.name)));
    const state=await ipc({action:'state'});
    assert.equal(state.grants.length,1);assert.equal(state.scripts.length,1);
    assert.equal(state.grants[0].extensions?.length??0,0);
    const launches=(await readFile(starts,'utf8')).trim().split('\n');assert.equal(launches.length,1);
    const {entries}=await ipc({action:'history',id:grantId});
    const queries=entries.filter(e=>e.operation==='query');
    assert.deepEqual(queries.map(e=>[e.scriptRunId,e.sql,e.params,e.outcome]),[[runId,sql,['42'],'success']]);
    await button(card(grantId),'查询记录').click();
    const history=page.getByRole('dialog',{name:'查询记录'});
    const group=history.locator('[data-run-id="'+runId+'"]');await group.locator(':scope > summary').click();
    await button(group,'查看留档结果').click();
    await group.getByRole('cell',{name:ticket,exact:true}).waitFor();
    await group.screenshot({path:path.join(dir,'stopped-result.png')});
    await button(history,'关闭').click();
    await reviewer.connect(new StreamableHTTPClientTransport(new URL(config.url),{requestInit:{headers:config.headers}}));
    const call=(name,args)=>reviewer.callTool({name,arguments:args});
    const other=await call('request_access',{purpose:'验收任务隔离',tables:[{schema:'ops',name:'orders'}]});
    const otherId=JSON.parse(other.content[0].text).id;await button(card(otherId),'批准任务权限').click();await button(card(otherId),'撤销授权').waitFor();
    const foreign=await call('read_script_results',{id:otherId,run:runId});assert.ok(foreign.isError);assert.match(foreign.content[0].text,/本任务没有/);
    await button(card(grantId),'撤销授权').click();
    const revoked=await call('read_script_results',{id:grantId,run:runId});assert.ok(revoked.isError);assert.match(revoked.content[0].text,/有效的任务授权/);
    const evidence={model,scriptStarts:launches.length,queries:queries.map(({sql,params,outcome})=>({sql,params,outcome})),scopeChecks:{foreign:foreign.content[0].text,revoked:revoked.content[0].text},events};
    const json=JSON.stringify(evidence,null,2).replaceAll(root,'/tmp/test').replace(/rei_mcp_[a-f\d]{32}/g,'rei_mcp_[redacted]');
    assert.ok(!json.includes(config.headers.Authorization)&&!json.includes('postgresql://rei_task:'));
    await writeFile(path.join(dir,'verification.json'),json+'\n');
    await button(dialog,'停止 MCP').click();await button(dialog,'关闭').click();
    console.log('PASS: real model answered from stopped script archive; one launch, one QA query, no follow-up approval or execution.');
  }finally{
    if(child.exitCode===null)child.kill();
    await reviewer.close();
  }
}
