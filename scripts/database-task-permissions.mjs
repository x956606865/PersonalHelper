import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {startMcp} from './database-agent-access.mjs';

const dir=path.resolve('docs/plans/assets/database-task-permissions');
const button=(p,name)=>p.getByRole('button',{name,exact:true});
export async function exercise(app,page,psql,remote){
  await mkdir(dir,{recursive:true});
  psql(remote,`CREATE TABLE ops.orders(id int PRIMARY KEY,status text); INSERT INTO ops.orders VALUES(42,'pending'),(43,'pending');
    CREATE TABLE ops.billing(id int PRIMARY KEY,status text); INSERT INTO ops.billing VALUES(42,'paid');
    ALTER ROLE browser CREATEROLE; GRANT USAGE ON SCHEMA ops TO browser WITH GRANT OPTION;
    GRANT SELECT,UPDATE ON ops.orders,ops.billing TO browser WITH GRANT OPTION`);
  const initial=()=>psql(remote,'SELECT id,status,xmin FROM ops.orders ORDER BY id'),before=initial();
  const config=await startMcp(app,page),dialog=page.getByRole('dialog',{name:'AI 数据库访问'});
  await dialog.getByText('表写入策略',{exact:true}).click();
  await dialog.getByLabel('策略目标表').selectOption({label:'ops.orders'});
  await dialog.getByLabel('写入策略').selectOption('confirm');
  await app.evaluate(({app,Notification})=>{
    app.focus({steal:true});const show=Notification.prototype.show;globalThis.scopeNotices=[];
    Notification.prototype.show=function(){globalThis.scopeNotices.push(this.title);return show.call(this);};
  });
  const notices=()=>app.evaluate(()=>globalThis.scopeNotices);
  const orders={schema:'ops',name:'orders'},billing={schema:'ops',name:'billing'};
  const inspect=new Client({name:'inspection',version:'1'}),repair=new Client({name:'repair',version:'1'});
  const call=(client,name,args)=>client.callTool({name,arguments:args});
  async function data(client,name,args){
    const r=await call(client,name,args);assert.ok(!r.isError,r.content[0].text);return JSON.parse(r.content[0].text);
  }
  const ipc=operation=>page.evaluate(operation=>window.reiPanel.database.request({kind:'agentAccess',operation}),operation);
  const grantCard=id=>dialog.locator('#db-approval-'+id);
  const approve=async id=>{await button(grantCard(id),'批准任务权限').click();await button(grantCard(id),'撤销授权').waitFor();};
  const args=(id,table=orders)=>({id,table,key:[{column:'id',value:42}],changes:[{column:'status',value:'ready'}]});
  try{
    for(const client of [inspect,repair])await client.connect(new StreamableHTTPClientTransport(new URL(config.url),{requestInit:{headers:config.headers}}));
    const read=await data(inspect,'request_access',{purpose:'排查订单状态',tables:[orders]});
    await assert.rejects(ipc({action:'approve',id:read.id,tables:[{...orders,mode:'propose_update'}],minutes:15}),/不能扩大/);
    await approve(read.id);
    assert.deepEqual((await data(inspect,'read_rows',{id:read.id,table:orders,filter:{column:'id',value:'42'}})).rows,[['42','pending']]);
    const fix=await data(repair,'request_access',{purpose:'修复测试订单',tables:[
      {...orders,mode:'propose_update',reason:'修正订单 42 的状态'}, {...billing,mode:'read',reason:'核对付款状态'}]});
    await grantCard(fix.id).getByText('核对付款状态').waitFor();
    assert.equal(await grantCard(fix.id).getByLabel('ops.orders 的任务权限').inputValue(),'propose_update');
    await grantCard(fix.id).screenshot({path:path.join(dir,'repair-scope.png')});await approve(fix.id);
    const allowed=await data(repair,'access_status',{id:fix.id});
    assert.equal(allowed.approved.find(t=>t.name==='orders').mode,'propose_update');
    assert.equal(allowed.approved.find(t=>t.name==='billing').mode??'read','read');
    assert.match((await call(repair,'propose_update',args(fix.id,billing))).content[0].text,/禁止写入/);
    const target=(await ipc({action:'state'})).target;
    await ipc({action:'writePolicy',target,table:billing,confirm:true});
    assert.match((await call(repair,'propose_update',args(fix.id,billing))).content[0].text,/仅有读取权限/);
    await ipc({action:'writePolicy',target,table:billing,confirm:false});
    const limited=await data(inspect,'request_access',{purpose:'复核订单与账单',tables:[
      {...orders,mode:'propose_update'},{...billing,mode:'propose_update'}]});
    const limitedCard=grantCard(limited.id);
    await limitedCard.getByText('仅读取 · 表禁止写入').waitFor();
    await assert.rejects(ipc({action:'approve',id:limited.id,tables:[{...billing,mode:'propose_update'}],minutes:15}),/禁止写入/);
    await limitedCard.getByLabel('ops.orders 的任务权限').selectOption('read');
    await limitedCard.screenshot({path:path.join(dir,'narrowed.png')});await approve(limited.id);
    assert.ok((await data(inspect,'access_status',{id:limited.id})).approved.every(t=>t.mode!=='propose_update'));
    await button(dialog,'关闭').click();await app.evaluate(({app})=>app.hide());
    for(let i=0;i<50 && await app.evaluate(({app})=>app.isActive());i++)await delay(100);
    assert.equal(await app.evaluate(({app})=>app.isActive()),false);
    for(const id of [read.id,limited.id]){
      const r=await call(inspect,'propose_update',args(id));assert.ok(r.isError);assert.match(r.content[0].text,/仅有读取权限/);
      const h=await ipc({action:'history',id});assert.ok(h.entries.some(e=>e.operation==='update' && e.outcome==='blocked' && e.rows===0));
    }
    assert.deepEqual((await ipc({action:'state'})).updates,[]);assert.deepEqual(await notices(),[]);assert.equal(initial(),before);
    const {proposal}=await data(repair,'propose_update',args(fix.id));
    await promisify(execFile)('/usr/bin/swift',['scripts/terminal-notification-click.swift','数据库更新待审批',path.join(dir,'update-notice.png')],{timeout:145000});
    await page.waitForFunction(id=>document.activeElement?.id==='db-approval-'+id,proposal);
    assert.deepEqual(await notices(),['数据库更新待审批']);assert.equal(initial(),before);
    const card=grantCard(proposal);await card.screenshot({path:path.join(dir,'review.png')});await button(card,'批准此次更新').click();await card.waitFor({state:'detached'});
    const final=initial();assert.match(final,/^42\|ready\|/);assert.equal(final.split('\n')[1],before.split('\n')[1]);
    await assert.rejects(ipc({action:'approveUpdate',id:proposal,revision:1}),/已处理/);assert.equal(initial(),final);
    assert.equal((await ipc({action:'history',id:fix.id})).entries.filter(e=>e.decision==='已提交').length,1);
    console.log('PASS: independent task scopes, legacy default, narrowed approval, table policy, blocked attempts without notification, one native notification and one committed update.');
    await button(dialog,'停止 MCP').click();await button(dialog,'启用 MCP').waitFor();await button(dialog,'关闭').click();
  }finally{await Promise.all([inspect.close(),repair.close()]);}
}
