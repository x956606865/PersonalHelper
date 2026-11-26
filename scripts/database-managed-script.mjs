import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {startMcp} from './database-agent-access.mjs';
import {prepareScriptFixture,prompt,sql} from './database-script-blind.mjs';

const dir=path.resolve('docs/plans/assets/database-managed-script');
const quote=s=>"'"+s.replaceAll("'","'\\''")+"'";
const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
async function optionalFile(file){
  try{return await readFile(file,'utf8');}catch(error){if(error.code==='ENOENT')return '';throw error;}
}
export async function exercise(app,page,psql,local,remote,root){
  await mkdir(dir,{recursive:true});
  // Observe driver loads inside the real script process without changing the repository script shown to the model.
  const driver=path.join(root,'observed-pg'),counter=path.join(root,'starts');
  await mkdir(driver);
  await writeFile(path.join(driver,'index.js'),`const uri=process.env.DATABASE_URL;
    require('node:fs').appendFileSync(${JSON.stringify(counter)},require('node:crypto').createHash('sha256').update(new URL(uri).password).digest('hex')+'\\n');
    console.error('connection='+uri);
    module.exports=require(${JSON.stringify(path.resolve('node_modules/pg'))});`);
  const {repo,ticket,reason}=await prepareScriptFixture(psql,local,remote,root,driver);
  const cfg=path.join(root,'mcp.json'),trace=path.join(root,'messages.json');
  await writeFile(cfg,JSON.stringify(await startMcp(app,page)),{mode:0o600});
  const cli=[process.execPath,path.resolve('scripts/database-managed-script-client.mjs'),cfg,trace,process.env.REI_DB_TEST_MODEL??'rei-db-managed-script'];
  await writeFile(path.join(root,'ask'),'#!/bin/sh\nexec '+cli.map(quote).join(' ')+' "$1"\n',{mode:0o700});
  const dialog=page.getByRole('dialog',{name:'AI 数据库访问'}),nav=page.getByRole('navigation').first();
  const ipc=operation=>page.evaluate(op=>window.reiPanel.database.request({kind:'agentAccess',operation:op}),operation);
  await button(dialog,'关闭').click();await button(nav,'终端').click();
  const pane=page.locator('.terminal-pane[data-focused=true]:visible').first(),editor=pane.getByRole('textbox',{name:'命令编辑器'});
  const cd='cd '+quote(repo),command='../ask '+quote(prompt);
  await editor.fill(cd);await editor.press('Enter');await pane.getByRole('group',{name:cd,exact:true}).getByLabel('退出 0').waitFor();
  await editor.fill(command);await editor.press('Enter');
  await button(nav,'数据库').click();await button(page,'AI 访问').click();
  const decisions=[];
  let grantId,report;
  const deadline=Date.now()+360000;
  while(Date.now()<deadline){
    const content=await optionalFile(trace);
    if(content){report=JSON.parse(content);break;}
    const state=await ipc({action:'state'});
    for(const g of state.grants.filter(g=>g.status==='pending')){
      assert.ok(!grantId,'expected to reuse the original task grant');
      assert.deepEqual(g.requested.map(t=>[t.schema,t.name,t.mode]).sort(),[['ops','orders','read'],['ops','shipment_holds','read']]);
      grantId=g.id;
      await button(dialog.locator('#db-approval-'+g.id),'批准任务权限').click();
    }
    for(const run of state.scripts.filter(r=>r.status==='pending')){
      const card=dialog.locator('#db-approval-'+run.id);
      assert.equal(run.grantId,grantId);assert.equal(run.cwd,repo);assert.equal(run.script,'check-order.mjs');assert.deepEqual(run.args,['42']);
      assert.equal(await optionalFile(counter),'');
      const {entries}=await ipc({action:'history',id:grantId});assert.equal(entries.filter(e=>e.operation==='query').length,0);
      await card.getByText('node -- check-order.mjs 42',{exact:true}).waitFor();
      await card.locator('.db-grant-target').getByText('远端预发布库',{exact:true}).waitFor();
      await card.locator('.db-grant-target').getByText('inventory',{exact:true}).waitFor();
      if(decisions.length===0){
        await card.screenshot({path:path.join(dir,'approval.png')});
        await button(card,'拒绝运行').click();await card.getByText('已拒绝',{exact:true}).waitFor();
        assert.equal(await optionalFile(counter),'');
        decisions.push('denied');
      }else{
        assert.equal(decisions.length,1);
        await button(card,'运行脚本').click();decisions.push('approved');
        await assert.rejects(ipc({action:'approveScript',id:run.id,revision:1}),/已处理/);
      }
    }
    await sleep(180);
  }
  assert.ok(report,'missing real model report');
  assert.ifError(report.error);
  assert.deepEqual(decisions,['denied','approved']);
  const hashes=(await readFile(counter,'utf8')).trim().split('\n');
  assert.equal(hashes.length,1);
  const {events,messages}=report;
  assert.ok(events.some(e=>e.phase===1&&e.name==='script_run_status'&&e.result.status==='denied'));
  assert.ok(events.some(e=>e.name==='read_file'&&e.result.includes(sql)));
  const done=events.find(e=>e.phase===2&&e.name==='script_run_status'&&e.result.status==='finished')?.result;
  assert.equal(done?.exitCode,0);assert.equal(done.stderr.trim(),'connection=[只读连接串]');
  assert.ok(done.stdout.includes(ticket));
  assert.ok(events.filter(e=>e.phase===2&&e.answer).at(-1).answer.includes(reason));
  assert.ok(!events.some(e=>['get_readonly_connection','query_sql','read_rows'].includes(e.name)));
  const card=dialog.locator('#db-approval-'+done.id);
  await card.locator('summary').click();await card.screenshot({path:path.join(dir,'completed.png')});
  const {entries}=await ipc({action:'history',id:grantId});const queries=entries.filter(e=>e.operation==='query');
  assert.equal(queries.length,1);assert.equal(queries[0].sql,sql);assert.deepEqual(queries[0].params,['42']);
  await button(dialog,'查询记录').click();
  const history=page.getByRole('dialog',{name:'查询记录'});
  await history.locator('[data-run-id="'+done.id+'"] > summary').click();
  const row=history.locator('article').filter({has:page.getByText(sql,{exact:true})}).filter({hasText:'1 行'});
  await button(row,'查看留档结果').click();await row.getByRole('cell',{name:ticket}).waitFor();
  await row.screenshot({path:path.join(dir,'audit.png')});
  await button(history,'关闭').click();await button(nav,'终端').click();
  const block=pane.getByRole('group',{name:command,exact:true});await block.getByLabel('退出 0').waitFor();
  await page.evaluate(()=>{navigator.clipboard.writeText=async s=>{window.scriptBlock=s;};});
  await block.locator('.block-more').evaluate(b=>b.click());
  await page.getByRole('menuitem',{name:'复制输出',exact:true}).click();
  const terminal=await page.evaluate(()=>window.scriptBlock);
  assert.ok(terminal.includes(ticket)||terminal.includes(reason));
  for(const text of [terminal,JSON.stringify(messages),JSON.stringify(events)]){
    assert.ok(!text.includes('postgresql://rei_task:'));
    for(const match of text.matchAll(/(?=([\w-]{43}))/g)){
      assert.notEqual(createHash('sha256').update(match[1]).digest('hex'),hashes[0]);
    }
  }
  const evidence={decisions,starts:hashes.length,sql:queries[0].sql,params:queries[0].params,result:JSON.parse(done.stdout),exitCode:done.exitCode,redactedStderr:done.stderr,model:report.model,events};
  await writeFile(path.join(dir,'verification.json'),JSON.stringify(evidence,null,2).replaceAll(root,'/tmp/test').replace(/rei_mcp_[a-f\d]{32}/g,'rei_mcp_[redacted]')+'\n');
  await button(nav,'数据库').click();await button(page,'AI 访问').click();await button(dialog,'停止 MCP').click();await button(dialog,'关闭').click();
  console.log('PASS: packaged MCP script denied at zero starts, separately approved once, remote QA row and parameter archived, raw stderr credential redacted before MCP and terminal.');
}
