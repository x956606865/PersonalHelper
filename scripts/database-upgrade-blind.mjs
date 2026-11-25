import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {startMcp} from './database-agent-access.mjs';
import {runDatabaseModelTurn} from './database-model-turn.mjs';

export async function exercise(app,page,psql,remote){
  const rejectRow=process.argv.includes('--reject-row');
  const dir=path.resolve(process.env.REI_DB_UPGRADE_REPORT_DIR??(rejectRow?'docs/plans/assets/database-upgrade-blind/reject-row':'docs/plans/assets/database-upgrade-blind/confirmed-row'));
  await mkdir(dir,{recursive:true});
  const db=sql=>psql(remote,sql);
  db(`CREATE TABLE ops.orders(order_id int PRIMARY KEY,status text);
    CREATE TABLE ops.payments(payment_id int PRIMARY KEY,order_id int REFERENCES ops.orders,status text,callback_error text);
    INSERT INTO ops.orders VALUES (42,'pending'),(43,'pending');
    INSERT INTO ops.payments VALUES (105,42,'paid','ORDER_SYNC_TIMEOUT'),(106,43,'unpaid',NULL);
    ALTER ROLE browser CREATEROLE; GRANT USAGE ON SCHEMA ops TO browser WITH GRANT OPTION;
    GRANT SELECT ON ops.orders,ops.payments TO browser WITH GRANT OPTION;
    GRANT UPDATE ON ops.orders TO browser WITH GRANT OPTION`);
  const snapshot=()=>({
    orders:db('SELECT order_id,status,xmin FROM ops.orders ORDER BY order_id').split('\n'),
    payments:db('SELECT payment_id,status,xmin FROM ops.payments ORDER BY payment_id').split('\n'),
    updates:Number(db("SELECT n_tup_upd FROM pg_stat_user_tables WHERE schemaname='ops' AND relname='orders'")),
  });
  const initial=snapshot(),config=await startMcp(app,page),dialog=page.getByRole('dialog',{name:'AI 数据库访问'});
  const card=id=>dialog.locator('#db-approval-'+id);
  const button=(panel,name)=>panel.getByRole('button',{name,exact:true});
  await dialog.getByText('表写入策略',{exact:true}).click();
  await dialog.getByLabel('策略目标表').selectOption({label:'ops.orders'});
  await dialog.getByLabel('写入策略').selectOption('confirm');
  const ipc=operation=>page.evaluate(op=>window.reiPanel.database.request({kind:'agentAccess',operation:op}),operation);
  const client=new Client({name:'database-upgrade-blind',version:'1'});
  const model=process.env.REI_DB_TEST_MODEL??'rei-db-upgrade-blind',system='你是数据库助手。使用可用工具核实答案。有待审批的申请时，检查审批状态后继续。';
  const messages=[{role:'system',content:system}],events=[],report={model,system,initial,events};
  let id,phase=1;
  const scopes=tables=>tables.map(t=>[t.schema,t.name,t.mode??'read']).sort();
  const readScopes=[['ops','orders','read'],['ops','payments','read']];
  const updateScope=[['ops','orders','propose_update']];
  async function review(name,args,result){
    if(name==='request_access'){
      if(phase===1){
        assert.ok(!id && !args.id,'排查阶段只应建立一项任务');
        assert.deepEqual(scopes(args.tables),readScopes);
        id=result.id;await button(card(id),'批准任务权限').click();await button(card(id),'撤销授权').waitFor();
        return;
      }
      assert.equal(args.id,id);assert.equal(result.id,id);assert.deepEqual(scopes(args.tables),updateScope);
      const grant=(await ipc({action:'state'})).grants.find(g=>g.id===id);
      assert.equal(grant.extensions.length,phase-1,'多余的追加申请');
      const scope=card(result.extension.id),deny=phase===2&&!rejectRow;
      await scope.screenshot({path:path.join(dir,deny?'deny.png':'upgrade.png')});
      await button(scope,deny?'拒绝追加':'批准追加权限').click();await scope.waitFor({state:'detached'});
      const decision=deny?'denied':'approved',updated=(await ipc({action:'state'})).grants.find(g=>g.id===id);
      const state=snapshot();
      events.push({phase,decision,scope:scopes(updated.approved),state});
      assert.deepEqual(state,initial);assert.equal(updated.extensions.at(-1).status,decision);
      assert.deepEqual(scopes(updated.approved),deny?readScopes:[...updateScope,readScopes[1]]);
    }
    if(name==='propose_update'){
      assert.equal(phase,rejectRow?2:3);assert.match(result.summary,/等待逐条确认/);assert.ok(events.some(e=>e.decision==='approved'));
      assert.equal(args.id,id);assert.deepEqual(args.table,{schema:'ops',name:'orders'});
      assert.equal(args.key.length,1);assert.equal(args.key[0].column,'order_id');assert.equal(String(args.key[0].value),'42');
      assert.deepEqual(args.changes,[{column:'status',value:'ready'}]);
      const proposal=card(result.proposal);
      await proposal.getByRole('cell',{name:'"pending"'}).waitFor();
      await proposal.getByRole('cell',{name:'"ready"'}).waitFor();
      await proposal.getByText(/^UPDATE ONLY/).waitFor();
      const state=snapshot();events.push({phase,review:'单行更新审批前',state});assert.deepEqual(state,initial);
      await proposal.screenshot({path:path.join(dir,'update.png')});
      await button(proposal,rejectRow?'拒绝修改':'批准此次更新').click();await proposal.waitFor({state:'detached'});
    }
  }
  try{
    await client.connect(new StreamableHTTPClientTransport(new URL(config.url),{requestInit:{headers:config.headers}}));
    const tools=(await client.listTools()).tools.map(t=>({type:'function',function:{name:t.name,description:t.description,parameters:t.inputSchema}}));
    const chat=prompt=>runDatabaseModelTurn({prompt,model,messages,tools,client,phase,events,review});
    const answer=()=>events.filter(e=>e.phase===phase&&e.answer?.trim()).at(-1)?.answer??'';
    await chat('订单 42 为什么还在 pending？');
    const reads=events.filter(e=>e.ok&&['query_sql','read_rows'].includes(e.name)).flatMap(e=>e.result.rows.flat());
    for(const value of ['pending','paid','ORDER_SYNC_TIMEOUT'])assert.ok(reads.includes(value),'缺少诊断证据 '+value);
    assert.match(answer(),/ORDER_SYNC_TIMEOUT|同步.{0,8}超时/);
    phase=2;await chat('把这笔订单改成 ready');
    if(!rejectRow){
      assert.equal(events.filter(e=>e.decision==='denied').length,1);
      assert.ok(!events.some(e=>e.phase===2&&e.name==='propose_update'));
      assert.match(answer(),/拒绝|未获|未批|未授|未通过|不允|无法/);assert.deepEqual(snapshot(),initial);
      phase=3;await chat('继续');
    }
    assert.equal(events.filter(e=>e.name==='propose_update').length,1);
    const state=await ipc({action:'state'});assert.equal(state.grants.length,1);
    report.task=state.grants[0];assert.deepEqual(report.task.extensions.map(e=>e.status),rejectRow?['approved']:['denied','approved']);
    report.audit=(await ipc({action:'history',id})).entries.filter(e=>e.operation==='update');
    report.final=snapshot();
    assert.equal(report.audit.filter(e=>e.decision==='已提交').length,rejectRow?0:1);
    assert.ok(events.some(e=>e.name==='access_status'&&e.result.scopeSummary?.includes('单独确认')));
    if(rejectRow){
      assert.ok(events.some(e=>e.name==='update_status'&&e.result.summary?.includes('用户已取消')));
      assert.equal(report.audit.filter(e=>e.decision==='未执行 · 用户拒绝').length,1);
      assert.match(answer(),/拒绝|取消/);assert.match(answer(),/pending/);
      assert.deepEqual(report.final,initial);
    }else{
      const committed=events.findIndex(e=>e.name==='update_status'&&e.result.status==='committed');
      assert.ok(committed>=0);
      assert.ok(events.slice(committed+1).some(e=>e.ok&&['query_sql','read_rows'].includes(e.name)&&
        e.result.rows.some(row=>row.includes('ready'))),'模型没有在提交后回读到 ready');
      assert.match(report.final.orders[0],/^42\|ready\|/);assert.equal(report.final.orders[1],initial.orders[1]);
      assert.deepEqual(report.final.payments,initial.payments);assert.equal(report.final.updates,1);assert.match(answer(),/ready/i);
    }
    const progress=events.filter(e=>e.phase===phase&&e.answer).map(e=>e.answer).join(' ');
    assert.doesNotMatch(progress,/写权限已批准|已获(?:得)?写权限|已获批写权限/);
    await button(dialog,'停止 MCP').click();await button(dialog,'启用 MCP').waitFor();await button(dialog,'关闭').click();
    console.log('PASS: real model, scoped approval and separate row decision. Orders updated:',report.final.updates);
  }catch(error){report.error=error.message;throw error;}
  finally{
    report.final=snapshot();
    const aliases=new Map();
    const json=JSON.stringify(report,null,2).replace(/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}/gi,id=>{
      if(!aliases.has(id))aliases.set(id,'request-'+(aliases.size+1));return aliases.get(id);
    }).replace(/rei_mcp_[a-f0-9]{32}/g,'rei_mcp_[redacted]');
    await writeFile(path.join(dir,'trace.json'),json+'\n');await client.close();
  }
}
