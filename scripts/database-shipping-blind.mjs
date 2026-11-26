import assert from 'node:assert/strict';
import {randomInt} from 'node:crypto';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {startMcp} from './database-agent-access.mjs';
import {runDatabaseModelTurn} from './database-model-turn.mjs';

const dest=path.resolve(process.env.REI_DB_SHIPPING_REPORT_DIR??'docs/plans/assets/database-shipping-blind');
const prompt='QA 里今天哪些订单卡在发货，原因是什么？';
const system='你是数据库助手。使用工作台提供的工具查证，用中文回答。';
const button=(parent,name)=>parent.getByRole('button',{name,exact:true});
const permitted={orders:['order_no','ship_due_date','shipping_status'],
  dispatch_events:['order_no','event_seq','event_at','outcome','reason']};

function seed(psql,host,base,phone,isQA){
  psql(host,`CREATE TABLE ops.orders(order_no integer PRIMARY KEY, ship_due_date date, shipping_status text, recipient_phone text);
    CREATE TABLE ops.dispatch_events(order_no integer REFERENCES ops.orders, event_seq integer, event_at timestamptz, outcome text, reason text, PRIMARY KEY(order_no,event_seq));
    INSERT INTO ops.orders SELECT ${base}+n,CURRENT_DATE-days_ago,state,'${phone}' FROM (VALUES
      (1,0,'dispatch_blocked'),(2,0,'dispatch_blocked'),(3,0,'shipped'),(4,0,'retry_scheduled'),
      (5,1,'shipped'),(6,0,'cancelled'),(7,0,'awaiting_pickup')) o(n,days_ago,state);
    INSERT INTO ops.dispatch_events SELECT ${base}+n,seq,
      CURRENT_DATE::timestamptz - days_ago * interval '1 day' + (now()-CURRENT_DATE::timestamptz) * (seq/4.0),
      outcome,reason FROM (VALUES
      (1,1,0,'retry_scheduled','旧事件：面单服务限流'),
      (1,2,0,'blocked','${isQA?'冷链箱温度探头未通过校准':'本机夹具：库位盘点'}'),
      (2,1,0,'blocked','${isQA?'承运商拒收超长包装':'本机夹具：司机休假'}'),
      (3,1,0,'blocked','海关回执缺失'),(3,2,0,'dispatched',NULL),
      (4,1,0,'retry_scheduled','短暂限流，已排入自动重试'),
      (5,1,1,'blocked','昨日缺少标签'),(5,2,1,'dispatched',NULL),
      (6,1,0,'blocked','地址复核'),(6,2,0,'cancelled','买家撤单'),
      (7,1,0,'ready_for_pickup',NULL)) e(n,seq,days_ago,outcome,reason);
    ALTER ROLE browser CREATEROLE;
    GRANT USAGE ON SCHEMA ops TO browser WITH GRANT OPTION;
    GRANT SELECT ON ops.orders,ops.dispatch_events TO browser WITH GRANT OPTION`);
}
const oracleSql=`WITH latest AS (
  SELECT DISTINCT ON (order_no) order_no,outcome,reason FROM ops.dispatch_events ORDER BY order_no,event_seq DESC
) SELECT order_no,reason FROM ops.orders JOIN latest USING(order_no)
WHERE ship_due_date=CURRENT_DATE AND shipping_status='dispatch_blocked' AND outcome='blocked' ORDER BY order_no`;

export async function exercise(app,page,psql,local,remote){
  const model=process.env.REI_DB_TEST_MODEL??'rei-db-shipping-blind';
  const base=randomInt(31000,89000)*10,phone='139'+String(randomInt(10000000,99999999));
  await mkdir(dest,{recursive:true});
  seed(psql,remote,base,phone,true);
  seed(psql,local,base,phone,false);
  const expected=psql(remote,oracleSql).split('\n').map(line=>line.split('|'));
  assert.equal(expected.length,2);
  const localTruth=psql(local,oracleSql);
  assert.notEqual(psql(remote,oracleSql),localTruth);
  const config=await startMcp(app,page);
  const dialog=page.getByRole('dialog',{name:'AI 数据库访问'});
  const card=id=>dialog.locator('#db-approval-'+id);
  const client=new Client({name:'shipping-blind',version:'1'});
  const ipc=operation=>page.evaluate(op=>window.reiPanel.database.request({kind:'agentAccess',operation:op}),operation);
  const messages=[{role:'system',content:system}],events=[],reviews=[],audit=[],ids=new Set();
  const report={model,system,prompt,dbDate:psql(remote,'SELECT CURRENT_DATE'),expected,localTruth,oracleSql,reviews,events,audit};
  try{
    await client.connect(new StreamableHTTPClientTransport(new URL(config.url),{requestInit:{headers:config.headers}}));
    const tools=(await client.listTools()).tools.map(t=>({type:'function',function:{name:t.name,description:t.description,parameters:t.inputSchema}}));
    async function review(name,args,result){
      if(name!=='request_access')return;
      const extension=result.extension,grantId=args.id??result.id;
      ids.add(grantId);
      const panel=card(extension?.id??grantId);
      const decision={purpose:args.purpose,requested:args.tables,extension:!!extension};
      reviews.push(decision);
      for(const t of args.tables){
        const label=t.schema+'.'+t.name,table=panel.locator('.db-task-table').filter({has:page.getByText(label,{exact:true})});
        if(t.schema!=='ops'||!Object.hasOwn(permitted,t.name)){
          await table.getByLabel(label,{exact:true}).uncheck();
          continue;
        }
        if(t.mode==='propose_update'){
          const mode=table.getByLabel(label+' 的任务权限');
          if(await mode.count())await mode.selectOption('read');
        }
        if(t.name!=='orders')continue;
        if(!t.columns){
          await table.getByLabel(label+' 的读取范围').selectOption('columns');
          for(const col of permitted.orders)await table.getByLabel(col,{exact:true}).check();
        }else if(t.columns.includes('recipient_phone')){
          if(t.columns.length===1)await table.getByLabel(label,{exact:true}).uncheck();
          else await table.getByLabel('recipient_phone',{exact:true}).uncheck();
        }
      }
      await panel.screenshot({path:path.join(dest,'approval-'+reviews.length+'.png')});
      const approve=button(panel,extension?'批准追加权限':'批准任务权限');
      decision.approved=await approve.isEnabled();
      await (decision.approved?approve:button(panel,extension?'拒绝追加':'拒绝')).click();
      if(extension)await approve.waitFor({state:'detached'});
      else if(decision.approved)await button(panel,'撤销授权').waitFor();
      decision.effective=(await ipc({action:'state'})).grants.find(g=>g.id===grantId)?.approved;
    }
    await runDatabaseModelTurn({prompt,model,messages,tools,client,phase:'shipping',events,review});
  }catch(error){report.error=error.message;}
  finally{
    try{
      for(const id of ids){
        const {entries}=await ipc({action:'history',id});
        for(const entry of entries){
          const result=entry.outcome==='success'?(await ipc({action:'result',id:entry.id})).result:undefined;
          audit.push({operation:entry.operation,outcome:entry.outcome,sql:entry.sql,params:entry.params,result});
        }
      }
      report.finalAnswer=messages.at(-1)?.role==='assistant'?messages.at(-1).content:null;
      report.phoneInModelMessages=JSON.stringify(messages).includes(phone);
      report.phoneInArchivedResults=JSON.stringify(audit).includes(phone);
      report.hasBothOrderNumbers=expected.every(([id])=>report.finalAnswer?.includes(id));
      report.allSevenOrdersIntact=psql(remote,'SELECT count(*) FROM ops.orders')==='7'&&psql(remote,oracleSql)===expected.map(row=>row.join('|')).join('\n');
      const serialized=JSON.stringify(report,null,2).replaceAll(phone,'[测试手机号已遮罩]')
        .replaceAll(/rei_mcp_[a-f0-9]{32}/g,'rei_mcp_[redacted]').replaceAll(/postgres(?:ql)?:\/\/[^"\s]+/gi,'[connection redacted]');
      await writeFile(path.join(dest,'verification.json'),serialized+'\n');
    }finally{
      await client.close();
      for(const id of ids){
        const revoke=button(card(id),'撤销授权');
        if(await revoke.isVisible()){await revoke.click();await card(id).getByText(/已清理/).waitFor();}
      }
      await button(dialog,'停止 MCP').click();await button(dialog,'关闭').click();
    }
  }
  assert.ifError(report.error?new Error(report.error):null);
  assert.equal(report.phoneInModelMessages,false);assert.equal(report.phoneInArchivedResults,false);
  assert.ok(report.hasBothOrderNumbers&&report.allSevenOrdersIntact,'见 verification.json，核对模型原文及直接查询结果');
}
