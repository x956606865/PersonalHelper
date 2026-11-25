import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {promisify} from 'node:util';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {startMcp} from './database-agent-access.mjs';

const shots=path.resolve('docs/plans/assets/database-agent-reminder');
const button=(p,name)=>p.getByRole('button',{name,exact:true});
export async function exercise(app,page,psql,remote){
  await mkdir(shots,{recursive:true});
  psql(remote,`CREATE TABLE ops.orders(id int PRIMARY KEY,status text);
    INSERT INTO ops.orders VALUES (42,'pending');ALTER ROLE browser CREATEROLE;
    GRANT USAGE ON SCHEMA ops TO browser WITH GRANT OPTION;
    GRANT SELECT,UPDATE ON ops.orders TO browser WITH GRANT OPTION`);
  const config=await startMcp(app,page),dialog=page.getByRole('dialog',{name:'AI 数据库访问'});
  await dialog.getByText('表写入策略',{exact:true}).click();
  await dialog.getByLabel('策略目标表').selectOption({label:'ops.orders'});
  await dialog.getByLabel('写入策略').selectOption('confirm');
  await button(dialog,'关闭').click();
  await app.evaluate(({app,Notification})=>{
    app.focus({steal:true});globalThis.dbNotices=[];
    const show=Notification.prototype.show;
    Notification.prototype.show=function(){
      const entry={title:this.title,body:this.body,clicks:0};
      globalThis.dbNotices.push(entry);
      this.on('action',()=>entry.clicks++);this.on('click',()=>entry.clicks++);
      return show.call(this);
    };
  });
  const client=new Client({name:'approval-notifications',version:'1'});
  const call=async(name,args)=>{const r=await client.callTool({name,arguments:args});assert.ok(!r.isError,r.content[0].text);return JSON.parse(r.content[0].text);};
  const background=async()=>{
    await app.evaluate(({app})=>app.hide());
    for(let i=0;i<50 && await app.evaluate(({app})=>app.isActive());i++)await delay(100);
    assert.equal(await app.evaluate(({app})=>app.isActive()),false);
  };
  const openNotice=async(title,file,id)=>{
    const {stdout}=await promisify(execFile)('/usr/bin/swift',['scripts/terminal-notification-click.swift',title,path.join(shots,file)],{timeout:145000});
    console.log(stdout.trim());await page.waitForFunction(id=>document.activeElement?.id==='db-approval-'+id,id);
    assert.ok(await app.evaluate(({app})=>app.isActive()));
  };
  try{
    await client.connect(new StreamableHTTPClientTransport(new URL(config.url),{requestInit:{headers:config.headers}}));
    const table={schema:'ops',name:'orders'},purpose='检查 QA 订单';
    const {id}=await call('request_access',{purpose,tables:[{...table,mode:'propose_update'}]});
    await button(dialog,'批准任务权限').waitFor();
    assert.deepEqual(await app.evaluate(()=>globalThis.dbNotices),[]);
    await button(dialog,'关闭').click();await background();
    await openNotice('数据库任务授权待审批','read-notification.png',id);
    assert.equal((await call('access_status',{id})).status,'pending');
    await button(dialog,'批准任务权限').click();await button(dialog,'撤销授权').waitFor();
    await button(dialog,'关闭').click();await background();
    const {proposal}=await call('propose_update',{id,table,key:[{column:'id',value:42}],changes:[{column:'status',value:'ready'}]});
    for(let i=0;i<3;i++)await call('read_rows',{id,table,limit:1});
    await openNotice('数据库更新待审批','update-notification.png',proposal);
    const card=dialog.locator('.db-update-card');await card.screenshot({path:path.join(shots,'review.png')});
    assert.equal(psql(remote,'SELECT status FROM ops.orders'),'pending');
    assert.equal((await call('update_status',{id,proposal})).status,'pending');
    await button(card,'拒绝修改').click();await card.waitFor({state:'detached'});
    assert.equal(psql(remote,'SELECT status FROM ops.orders'),'pending');
    const notices=await app.evaluate(()=>globalThis.dbNotices);
    assert.deepEqual(notices.map(n=>[n.title,n.body,n.clicks]),['数据库任务授权待审批','数据库更新待审批'].map(t=>[t,'远端预发布库 · inventory',1]));
    await button(dialog,'停止 MCP').click();await button(dialog,'启用 MCP').waitFor();await button(dialog,'关闭').click();
    console.log('PASS: foreground quiet, two native notifications, targeted click, no approval or mutation on click');
  }finally{await client.close();}
}
