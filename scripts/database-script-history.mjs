import assert from 'node:assert/strict';
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import path from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {startMcp} from './database-agent-access.mjs';
import {prepareScriptFixture,sql} from './database-script-blind.mjs';

const directory=path.resolve('docs/plans/assets/database-script-history');
const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
const ipc=(page,operation)=>page.evaluate(op=>window.reiPanel.database.request({kind:'agentAccess',operation:op}),operation);

export async function beforeRestart(app,page,psql,local,remote,root){
  await mkdir(directory,{recursive:true});
  const {repo,code,ticket}=await prepareScriptFixture(psql,local,remote,root);
  const counter=path.join(root,'script-starts');
  await writeFile(counter,'');
  await writeFile(path.join(repo,'check-order.mjs'),"import {appendFileSync} from 'node:fs';\nappendFileSync("+JSON.stringify(counter)+",process.argv[2]+'\\n');\n"+code);
  psql(remote,`INSERT INTO ops.orders VALUES(43,'held'); INSERT INTO ops.shipment_holds VALUES(43,'等待收件地址核实','QA-ADDRESS-43')`);
  const config=await startMcp(app,page),mcp=new Client({name:'script-history-acceptance',version:'1'});
  const dialog=page.getByRole('dialog',{name:'AI 数据库访问'});
  const call=async(name,args)=>{
    const result=await mcp.callTool({name,arguments:args});assert.ok(!result.isError,result.content[0].text);
    return JSON.parse(result.content[0].text);
  };
  const runs=[];
  try{
    await mcp.connect(new StreamableHTTPClientTransport(new URL(config.url),{requestInit:{headers:config.headers}}));
    const {id}=await call('request_access',{purpose:'核对 QA 订单 42 和 43 的发货状态',
      tables:['orders','shipment_holds'].map(name=>({schema:'ops',name}))});
    const grant=dialog.locator('#db-approval-'+id);
    await button(grant,'批准任务权限').click();await button(grant,'撤销授权').waitFor();
    for(const [order,approved] of [['42',false],['42',true],['43',true]]){
      const {run}=await call('request_script_run',{id,cwd:repo,script:'check-order.mjs',args:[order]});
      const card=dialog.locator('#db-approval-'+run);
      await button(card,approved?'运行脚本':'拒绝运行').click();
      await card.getByText(approved?'已完成':'已拒绝',{exact:true}).waitFor();
      const status=await call('script_run_status',{id,run});
      assert.equal(status.status,approved?'finished':'denied');
      if(approved)assert.equal(status.exitCode,0);
      runs.push({id:run,order,approved,ticket:order==='42'?ticket:'QA-ADDRESS-43'});
      assert.equal(await readFile(counter,'utf8'),runs.filter(r=>r.approved).map(r=>r.order+'\n').join(''));
    }
    const snapshot=await ipc(page,{action:'history',id});
    assert.equal(snapshot.entries.filter(e=>e.operation==='query').length,2);
    // Change both live rows before relaunch to distinguish archived data from fresh SQL.
    psql(remote,"UPDATE ops.shipment_holds SET ticket='AFTER-RUN' WHERE order_id IN (42,43)");
    await button(dialog,'关闭').click();
    return {id,runs,counter,repo};
  }finally{await mcp.close();}
}

export async function afterRestart(page,{id,runs,counter,repo}){
  await page.setViewportSize({width:1280,height:1100});
  await button(page,'AI 访问').click();
  const access=page.getByRole('dialog',{name:'AI 数据库访问'});
  await button(access,'启用 MCP').waitFor();
  await button(access.locator('#db-approval-'+id),'查询记录').click();
  const history=page.getByRole('dialog',{name:'查询记录'});
  const records=history.locator('.db-run-history');
  await records.first().waitFor();assert.equal(await records.count(),3);
  await history.screenshot({path:path.join(directory,'history.png')});
  const verified=[];
  for(const run of runs){
    const record=records.and(history.locator('[data-run-id="'+run.id+'"]'));
    await record.locator(':scope > summary').click();
    await record.getByText('node -- check-order.mjs '+run.order,{exact:true}).waitFor();
    await record.getByText(repo,{exact:true}).waitFor();
    await record.getByText(run.approved?'已批准 · 执行 1 次':'已拒绝 · 执行 0 次',{exact:true}).waitFor();
    if(run.approved){
      await record.getByText('已完成 · 退出码 0',{exact:true}).waitFor();
      const query=record.locator(':scope > article');
      assert.equal(await query.count(),1);
      await query.getByText(sql,{exact:true}).waitFor();
      await query.getByText('参数 ["'+run.order+'"]',{exact:true}).waitFor();
      await button(query,'查看留档结果').click();
      const result=query.getByRole('table',{name:'留档结果'});
      await result.getByRole('cell',{name:run.ticket,exact:true}).waitFor();
      const values=await result.locator('tbody tr td').allTextContents();
      assert.deepEqual(values,[run.order,'held',run.order==='42'?'仓库复核发现冷链温度记录缺失':'等待收件地址核实',run.ticket]);
      verified.push({order:run.order,approved:true,executions:1,exitCode:0,sql,params:[run.order],row:values});
      await record.evaluate(el=>el.scrollIntoView({block:'center'}));
      await record.screenshot({path:path.join(directory,'order-'+run.order+'.png')});
    }else{
      assert.equal(await record.locator('article').count(),0);
      verified.push({order:run.order,approved:false,executions:0});
    }
    await record.locator(':scope > summary').click();
  }
  const {entries,scripts}=await ipc(page,{action:'history',id});
  assert.equal(scripts.length,3);assert.equal(entries.filter(e=>e.operation==='query').length,2);
  for(const run of runs){
    const linked=entries.filter(e=>e.scriptRunId===run.id);
    assert.equal(linked.filter(e=>e.operation==='query').length,run.approved?1:0);
    assert.equal(linked.filter(e=>e.operation==='describe').length,run.approved?1:0);
    assert.ok(linked.every(e=>e.params[0]===run.order));
  }
  assert.equal(await readFile(counter,'utf8'),'42\n43\n');
  await writeFile(path.join(directory,'verification.json'),JSON.stringify({runs:verified,startsAfterViewing:['42','43'],businessQueries:2},null,2)+'\n');
  await button(history,'关闭').click();
  console.log('PASS: reopened offline audit groups three script decisions, two starts and separate QA results; browsing did not execute a script or query.');
}
