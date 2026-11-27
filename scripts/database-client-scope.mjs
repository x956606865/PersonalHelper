import {focusCheck} from './database-review-focus.mjs';
import assert from 'node:assert/strict';
import path from 'node:path';
import {mkdir,writeFile} from 'node:fs/promises';
import {startMcp} from './database-agent-access.mjs';
import {connect,issue,call} from './database-client-credentials.mjs';

const assets=path.resolve('docs/plans/assets/database-client-scope');
const qaLabel='订单 · QA · inventory',prodLabel='订单 · 生产 · inventory';
const button=(page,name)=>page.getByRole('button',{name,exact:true});
const names=async client=>(await call(client,'list_connections',{})).connections.map(c=>c.name).sort();
const state=page=>page.evaluate(()=>window.reiPanel.database.request({kind:'agentAccess',operation:{action:'state'}}));

export async function exercise(app,page){
  await mkdir(assets,{recursive:true});
  const base=await startMcp(app,page,[qaLabel,prodLabel]);
  const panel=page.getByRole('dialog',{name:'AI 数据库访问'});
  const section=panel.getByRole('region',{name:'客户端凭据'});
  const desktopConfig=await issue(app,panel,'桌面助手');
  const scriptConfig=await issue(app,panel,'本地脚本',async form=>{
    const mode=form.getByLabel('可申请的数据库');
    assert.equal(await mode.inputValue(),'shared');
    await mode.selectOption('selected');
    await form.getByRole('checkbox',{name:qaLabel}).check();
    await focusCheck(page,form.getByRole('checkbox',{name:qaLabel}),panel,'credential');
    assert.equal(await form.getByRole('checkbox',{name:prodLabel}).isChecked(),false);
  });
  assert.equal(desktopConfig.url,base.url);assert.equal(scriptConfig.url,base.url);
  const desktop=await connect(desktopConfig),script=await connect(scriptConfig);
  const report={sameAddress:true,approvals:[]};
  try{
    const list=(await call(desktop,'list_connections',{})).connections;
    const qa=list.find(c=>c.name==='QA'),prod=list.find(c=>c.name==='生产');
    assert.ok(qa&&prod&&list.length===2&&list.every(c=>c.projectName==='订单'));
    report.desktopVisible=await names(desktop);report.scriptVisible=await names(script);
    assert.deepEqual(report.desktopVisible,['QA','生产']);assert.deepEqual(report.scriptVisible,['QA']);
    assert.equal((await call(script,'list_connections',{name:'生产'})).connections.length,0);
    const row=section.getByRole('group',{name:'本地脚本',exact:true});
    await button(row,'设置范围').click();
    await section.screenshot({path:path.join(assets,'scope.png')});
    await button(row,'取消').click();
    const sharing=panel.getByRole('region',{name:'允许客户端申请的数据库'});
    await sharing.getByRole('checkbox',{name:prodLabel}).uncheck();
    await page.waitForFunction(async id=>!(await window.reiPanel.database.request({kind:'agentAccess',operation:{action:'state'}})).shared.includes(id),prod.connectionId);
    assert.deepEqual(await names(desktop),['QA']);
    await sharing.getByRole('checkbox',{name:prodLabel}).check();
    await page.waitForFunction(async id=>(await window.reiPanel.database.request({kind:'agentAccess',operation:{action:'state'}})).shared.includes(id),prod.connectionId);
    assert.deepEqual(await names(desktop),['QA','生产']);assert.deepEqual(await names(script),['QA']);
    async function denied(phase){
      const before=await state(page);
      const reply=await script.callTool({name:'request_access',arguments:{connectionId:prod.connectionId,purpose:'脚本申请生产库'}});
      assert.ok(reply.isError);const error=reply.content[0].text;assert.match(error,/不在该客户端可申请的范围内/);
      const after=await state(page);assert.deepEqual(after.grants,before.grants);
      assert.deepEqual(after.endpoints.map(e=>e.profile),before.endpoints.map(e=>e.profile));
      assert.equal(await panel.locator('[id^="db-approval-"]').count(),before.grants.length);
      report[phase]={error,grantsBefore:before.grants.length,grantsAfter:after.grants.length};
    }
    await denied('beforeOpeningDatabases');
    for(const [who,client,target,marker] of [['桌面助手',desktop,qa,'REMOTE'],['桌面助手',desktop,prod,'LOCAL'],['本地脚本',script,qa,'REMOTE']]){
      const params={purpose:who+'核对'+target.name+'数据来源'};
      if(client===desktop)params.connectionId=target.connectionId;
      const grant=await call(client,'request_access',params);
      const card=panel.locator('#db-approval-'+grant.id);
      await card.getByText('MCP 客户端 · '+who,{exact:true}).waitFor();
      assert.deepEqual(await card.locator('.db-grant-target dd').allTextContents(),['订单',target.name,'inventory']);
      if(client===script)await card.screenshot({path:path.join(assets,'qa-approval.png')});
      await button(card,'批准使用账号').click();await card.getByText('已授权',{exact:true}).waitFor();
      const result=await call(client,'query_sql',{id:grant.id,sql:'SELECT origin FROM ops."Service checks" WHERE id=1'});
      assert.deepEqual(result.rows,[[marker]]);
      report.approvals.push({client:who,project:'订单',connection:target.name,result:marker});
    }
    await denied('afterThreeApprovals');
    // Persist an edit using the same previously issued token.
    await button(row,'设置范围').click();
    const onlyQa=row.getByRole('checkbox',{name:qaLabel});
    await onlyQa.uncheck();await button(row,'保存范围').click();
    await row.getByText('已指定 0 个数据库').waitFor();assert.deepEqual(await names(script),[]);
    await button(row,'设置范围').click();await onlyQa.check();await button(row,'保存范围').click();
    await row.getByText('已指定 1 个数据库').waitFor();assert.deepEqual(await names(script),['QA']);
    await section.screenshot({path:path.join(assets,'clients.png')});
    await button(panel,'关闭').click();
    return {scriptConfig,report};
  }finally{await desktop.close();await script.close();}
}
export async function afterRestart(app,page,{scriptConfig,report}){
  await startMcp(app,page,[qaLabel,prodLabel]);
  const script=await connect(scriptConfig);
  try{report.afterRestart=await names(script);assert.deepEqual(report.afterRestart,['QA']);}
  finally{await script.close();}
  await button(page.getByRole('dialog',{name:'AI 数据库访问'}),'关闭').click();
  await writeFile(path.join(assets,'verification.json'),JSON.stringify(report,null,2)+'\n');
  console.log('PASS: scoped MCP discovery and approvals, direct ID denied, inherited sharing, edits and restart.');
}
