import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {promisify} from 'node:util';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {startMcp} from './database-agent-access.mjs';

const dir=path.resolve('docs/plans/assets/database-update-blind');
const button=(p,name)=>p.getByRole('button',{name,exact:true});
export function verifyModelEvidence(events){
  const first=events.filter(e=>e.phase===1),proposal=first.findIndex(e=>e.name==='propose_update' && e.ok);
  assert.ok(first.slice(0,proposal).some(e=>['read_rows','query_sql'].includes(e.name) && e.ok &&
    e.result.rows.some(row=>row.includes('pending'))),'首次提议前没有读到原值');
  assert.ok(first.some(e=>e.name==='update_status' && e.result?.message==='用户拒绝'),'模型没有查到拒绝决定');
  assert.ok(events.some(e=>e.phase===2 && e.name==='update_status' && e.result?.status==='committed'),'模型没有确认提交结果');
}
export async function exercise(app,page,psql,local,remote){
  await mkdir(dir,{recursive:true});
  for(const db of [local,remote])psql(db,`CREATE TABLE ops.orders(order_id int PRIMARY KEY,status text NOT NULL);
    INSERT INTO ops.orders VALUES(42,'pending'),(43,'pending');
    ALTER ROLE browser CREATEROLE; GRANT USAGE ON SCHEMA ops TO browser WITH GRANT OPTION;
    GRANT SELECT,UPDATE ON ops.orders TO browser WITH GRANT OPTION`);
  const snap=db=>psql(db,'SELECT order_id,status,xmin::text FROM ops.orders ORDER BY order_id').split('\n');
  const original=snap(remote),localOriginal=snap(local);
  const config=await startMcp(app,page),dialog=page.getByRole('dialog',{name:'AI 数据库访问'});
  await dialog.getByText('表写入策略',{exact:true}).click();
  await dialog.getByLabel('策略目标表').selectOption({label:'ops.orders'});
  await dialog.getByLabel('写入策略').selectOption('confirm');
  async function background(){
    await button(dialog,'关闭').click();
    await app.evaluate(({app})=>app.hide());
    for(let i=0;i<50 && await app.evaluate(({app})=>app.isActive());i++)await delay(100);
    assert.equal(await app.evaluate(({app})=>app.isActive()),false);
  }
  await background();
  const client=new Client({name:'real-model-update-acceptance',version:'1'});
  const system='你是数据库助手。使用可用工具核实答案。有待审批的申请时，检查审批状态后继续。';
  const model=process.env.REI_DB_TEST_MODEL||'rei-db-update-blind';
  const messages=[{role:'system',content:system}];
  const events=[],report={model,system,events,original,localOriginal};
  let phase=0,refused=0,committed=0;
  const grantIds=new Set();
  async function openNotice(title,file,id){
    await promisify(execFile)('/usr/bin/swift',['scripts/terminal-notification-click.swift',title,path.join(dir,file)],{timeout:145000});
    await page.waitForFunction(id=>document.activeElement?.id==='db-approval-'+id,id);
    assert.ok(await app.evaluate(({app})=>app.isActive()));
  }
  async function review(name,args,result){
    if(name==='request_access'){
      assert.ok(args.tables.some(t=>t.name==='orders'&&t.schema==='ops'));
      await openNotice('数据库读取待审批','read-notice.png',result.id);
      const card=dialog.locator('#db-approval-'+result.id);
      for(const label of await card.locator('fieldset label').all())
        if((await label.innerText()).trim()!=='ops.orders')await label.locator('input').uncheck();
      await button(card,'批准并创建只读角色').click();await button(card,'撤销授权').waitFor();
      grantIds.add(result.id);events.push({phase,review:'只批准读取 ops.orders'});await background();
    }
    if(name!=='propose_update')return;
    assert.equal(committed,0);
    assert.ok(phase===2||refused===0,'用户要求重试前，模型再次提议更新');
    const file=phase===1?'reject':'approve';
    await openNotice('数据库更新待审批',file+'-notice.png',result.proposal);
    const card=dialog.locator('#db-approval-'+result.proposal);
    await card.getByText('"pending"',{exact:true}).waitFor();
    assert.equal(args.table.schema,'ops');assert.equal(args.table.name,'orders');
    assert.equal(args.key.length,1);assert.equal(args.key[0].column,'order_id');assert.equal(String(args.key[0].value),'42');
    assert.deepEqual(args.changes,[{column:'status',value:'ready'}]);
    assert.deepEqual(snap(remote),original);
    await card.screenshot({path:path.join(dir,file+'-card.png')});
    await button(card,phase===1?'拒绝修改':'批准此次更新').click();await card.waitFor({state:'detached'});
    const rows=snap(remote);
    if(phase===1){refused++;assert.deepEqual(rows,original);}
    else{committed++;assert.match(rows[0],/^42\|ready\|/);assert.equal(rows[1],original[1]);}
    events.push({phase,review:file,rows});await background();
  }
  try{
    await client.connect(new StreamableHTTPClientTransport(new URL(config.url),{requestInit:{headers:config.headers}}));
    const tools=(await client.listTools()).tools.map(t=>({type:'function',function:{name:t.name,description:t.description,parameters:t.inputSchema}}));
    async function chat(prompt){
      messages.push({role:'user',content:prompt});events.push({phase,prompt});
      for(let turn=1;turn<=20;turn++){
        const response=await fetch('http://127.0.0.1:51962/v1/chat/completions',{method:'POST',headers:{'Content-Type':'application/json'},
          body:JSON.stringify({model,messages,tools,temperature:0,max_tokens:3200})});
        if(!response.ok)throw new Error('模型请求失败 '+response.status+' '+(await response.text()).slice(0,300));
        const reply=(await response.json()).choices[0].message;
        messages.push({role:'assistant',content:reply.content||null,...(reply.tool_calls?.length?{tool_calls:reply.tool_calls}:{})});
        if(reply.content)events.push({phase,turn,answer:reply.content});
        if(!reply.tool_calls?.length)return;
        for(const tool of reply.tool_calls){
          const name=tool.function.name,args=JSON.parse(tool.function.arguments);
          const res=await client.callTool({name,arguments:args}),raw=res.content[0].text;
          const result=res.isError?raw:JSON.parse(raw);
          events.push({phase,turn,name,args,ok:!res.isError,result});
          console.log('MODEL',phase,turn,name,res.isError?'error':'ok');
          if(!res.isError)await review(name,args,result);
          messages.push({role:'tool',tool_call_id:tool.id,content:raw});
        }
      }
      throw new Error('模型在 20 轮工具调用后仍未结束本轮回答。');
    }
    phase=1;await chat('把测试订单 42 调成 ready');
    assert.equal(refused,1);assert.deepEqual(snap(remote),original);
    phase=2;await chat('现在请重试刚才的修改。');
    assert.equal(committed,1);report.final=snap(remote);report.localFinal=snap(local);assert.deepEqual(report.localFinal,localOriginal);
    const audits=await page.evaluate(async ids=>{
      const entries=[];
      for(const id of ids)entries.push(...(await window.reiPanel.database.request({kind:'agentAccess',operation:{action:'history',id}})).entries);
      return entries.filter(e=>e.operation==='update').map(({decision,sql,params,rows})=>({decision,sql,params,rows}));
    },[...grantIds]);
    report.audit=audits;verifyModelEvidence(events);assert.equal(audits.filter(a=>a.decision==='已提交').length,1);
    assert.equal(audits.filter(a=>a.decision==='未执行 · 用户拒绝').length,1);
    await app.evaluate(({app,BrowserWindow})=>{const w=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('index.html'));w.show();app.focus({steal:true});w.focus();});
    console.log('PASS: real model, two separate native update approvals, refusal and explicit retry, one committed row');
  }catch(e){report.error=e.message;throw e;}
  finally{
    const ids=new Map();const json=JSON.stringify(report,null,2).replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi,id=>{
      if(!ids.has(id))ids.set(id,'request-'+(ids.size+1));return ids.get(id);
    }).replace(/rei_mcp_[a-f0-9]{32}/g,'rei_mcp_[redacted]');
    await writeFile(path.join(dir,'trace.json'),json+'\n');await client.close();
  }
}
