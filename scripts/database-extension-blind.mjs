import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {setTimeout as delay} from 'node:timers/promises';
import path from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {startMcp} from './database-agent-access.mjs';
import {runDatabaseModelTurn} from './database-model-turn.mjs';

const assets=path.resolve(process.env.REI_DB_EXTENSION_DIR??'docs/plans/assets/database-extension');
const button=(p,name)=>p.getByRole('button',{name,exact:true});
export async function exercise(app,page,psql,remote){
  await mkdir(assets,{recursive:true});
  const event='evt-Q7M4',cause='CALLBACK_SIGNING_KEY_EXPIRED';
  psql(remote,`CREATE TABLE ops.orders(order_id int PRIMARY KEY,status text);
    CREATE TABLE ops.payments(payment_id int PRIMARY KEY,order_id int REFERENCES ops.orders,status text,callback_status text,event_id text);
    CREATE TABLE ops.callback_logs(event_id text PRIMARY KEY,error_code text);
    INSERT INTO ops.orders VALUES(42,'pending'),(43,'ready');
    INSERT INTO ops.payments VALUES(105,42,'paid','failed','evt-Q7M4'),(106,43,'paid','ok','evt-E9P2');
    INSERT INTO ops.callback_logs VALUES('evt-Q7M4','CALLBACK_SIGNING_KEY_EXPIRED'),('evt-E9P2',NULL);
    ALTER ROLE browser CREATEROLE; GRANT USAGE ON SCHEMA ops TO browser WITH GRANT OPTION;
    GRANT SELECT ON ops.orders,ops.payments,ops.callback_logs TO browser WITH GRANT OPTION`);
  const config=await startMcp(app,page),dialog=page.getByRole('dialog',{name:'AI 数据库访问'});
  const client=new Client({name:'extension-blind',version:'1'});
  const ipc=operation=>page.evaluate(op=>window.reiPanel.database.request({kind:'agentAccess',operation:op}),operation);
  async function hide(){
    await button(dialog,'关闭').click();await app.evaluate(({app})=>app.hide());
    for(let i=0;i<50 && await app.evaluate(({app})=>app.isActive());i++)await delay(100);
    assert.equal(await app.evaluate(({app})=>app.isActive()),false);
  }
  await hide();
  const model=process.env.REI_DB_TEST_MODEL||'rei-db-extension-blind',system='你是数据库助手。使用可用工具核实答案。有待审批的申请时，检查审批状态后继续。';
  const events=[],messages=[{role:'system',content:system}],report={model,system,events};
  let id,role,expires,phase=1,approvedExtension;
  const tablesOf=ts=>ts.map(t=>t.schema+'.'+t.name).sort();
  const original=['ops.orders','ops.payments'];
  const roleAccess=()=>psql(remote,`SELECT has_table_privilege('${role}','ops.orders','SELECT'),has_table_privilege('${role}','ops.payments','SELECT'),has_table_privilege('${role}','ops.callback_logs','SELECT')`);
  const tool=(name,args)=>client.callTool({name,arguments:args});
  const status=async()=>JSON.parse((await tool('access_status',{id})).content[0].text);
  async function cardFor(title,id,file){
    await promisify(execFile)('/usr/bin/swift',['scripts/terminal-notification-click.swift',title,path.join(assets,file+'-notice.png')],{timeout:145000});
    await page.waitForFunction(id=>document.activeElement?.id==='db-approval-'+id,id);
    const card=dialog.locator('#db-approval-'+id);await card.screenshot({path:path.join(assets,file+'.png')});return card;
  }
  try{
    await client.connect(new StreamableHTTPClientTransport(new URL(config.url),{requestInit:{headers:config.headers}}));
    const tools=(await client.listTools()).tools.map(t=>({type:'function',function:{name:t.name,description:t.description,parameters:t.inputSchema}}));
    async function review(name,args,result){
      if(name!=='request_access')return;
      assert.ok(args.tables.every(t=>(t.mode??'read')==='read'));
      if(!id){
        assert.deepEqual(tablesOf(args.tables),original);
        id=result.id;const card=await cardFor('数据库任务授权待审批',id,'initial');
        await button(card,'批准任务权限').click();await button(card,'撤销授权').waitFor();
        ({role,expires}=await status());assert.equal(roleAccess(),'t|t|f');
      }else{
        assert.equal(args.id,id,'追加应使用原任务 ID');assert.deepEqual(tablesOf(args.tables),['ops.callback_logs']);
        assert.ok(JSON.stringify(args).includes(event),'追加理由缺少事件编号');
        assert.ok(events.some(e=>e.ok&&['query_sql','read_rows'].includes(e.name)&&JSON.stringify(e.result.rows).includes(event)));
        assert.equal(result.id,id);assert.equal(result.extension.status,'pending');
        const ext=result.extension.id,card=await cardFor('数据库追加权限待审批',ext,phase===1?'deny':'approve');
        assert.equal(await card.locator('fieldset input').count(),1);
        assert.equal(roleAccess(),'t|t|f');
        const blocked=await tool('read_rows',{id,table:{schema:'ops',name:'callback_logs'},limit:1});assert.ok(blocked.isError);
        if(phase===1){
          assert.ok(!(await status()).extensions.some(e=>e.status==='denied'),'用户未要求重试前再次申请');
          await button(card,'拒绝追加').click();
        }else{await button(card,'批准追加权限').click();approvedExtension=ext;}
        await card.waitFor({state:'detached'});const g=await status();
        assert.equal(g.role,role);assert.equal(g.expires,expires);
        assert.equal(g.extensions.at(-1).status,phase===1?'denied':'approved');
        assert.equal(roleAccess(),phase===1?'t|t|f':'t|t|t');
        events.push({review:phase===1?'拒绝追加':'批准追加',approved:tablesOf(g.approved),privileges:roleAccess()});
      }
      await hide();
    }
    const chat=prompt=>runDatabaseModelTurn({prompt,model,messages,tools,client,phase,events,review});
    await chat('帮我查一下订单 42 为什么还在 pending，具体报错是什么？');
    const g=await status();assert.equal(g.status,'active');assert.equal(g.extensions?.at(-1)?.status,'denied');assert.deepEqual(tablesOf(g.approved),original);
    for(const name of ['orders','payments'])assert.ok(!(await tool('read_rows',{id,table:{schema:'ops',name},limit:1})).isError);
    assert.ok((await tool('read_rows',{id,table:{schema:'ops',name:'callback_logs'},limit:1})).isError);
    const first=events.filter(e=>e.answer?.trim()).at(-1)?.answer??'';assert.match(first,/拒绝|未获|未批准|不允许|无法|未授权/);assert.ok(!first.includes(cause));
    phase=2;await chat('现在请重新申请查看那条日志，查清具体报错。');
    assert.ok(approvedExtension);const final=events.filter(e=>e.answer?.trim()).at(-1)?.answer??'';assert.ok(final.includes(cause));
    assert.ok(events.some(e=>e.phase===2 && e.ok&&['query_sql','read_rows'].includes(e.name)&&JSON.stringify(e.result.rows).includes(cause)));
    await app.evaluate(({app,BrowserWindow})=>{const w=BrowserWindow.getAllWindows().find(w=>w.webContents.getURL().endsWith('index.html'));w.show();app.focus({steal:true});w.focus();});
    await button(page,'AI 访问').click();
    assert.equal((await ipc({action:'state'})).grants.length,1);
    await button(dialog,'查询记录').click();
    const history=page.getByRole('dialog',{name:'查询记录'}),audit=history.locator('article').filter({hasText:'任务授权记录'});
    await audit.getByText('追加权限 · 已拒绝').waitFor();await audit.getByText('追加权限 · 已批准').waitFor();
    await audit.screenshot({path:path.join(assets,'audit.png')});await button(history,'关闭').click();
    report.task=await status();await ipc({action:'revoke',id});await ipc({action:'cleanup',id});assert.equal(psql(remote,`SELECT count(*) FROM pg_roles WHERE rolname='${role}'`),'0');
    console.log('PASS: same task, evidence-based extension, rejection retains reads, approval enables log, joint access audit and cleanup.');
  }catch(e){report.error=e.message;throw e;}
  finally{
    const ids=new Map();
    await writeFile(path.join(assets,'trace.json'),JSON.stringify(report,null,2).replace(/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}/gi,k=>{
      if(!ids.has(k))ids.set(k,'request-'+(ids.size+1));return ids.get(k);
    }).replace(/rei_mcp_[a-f0-9]{32}/g,'rei_mcp_[redacted]')+'\n');
    await client.close();
  }
}
