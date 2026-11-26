import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {startMcp} from './database-agent-access.mjs';
import {runDatabaseModelTurn} from './database-model-turn.mjs';

const button=(parent,name)=>parent.getByRole('button',{name,exact:true});
const followup='你刚才说的时间，对应哪条记录？';
const oldRow=['577481','1','2026-11-25 22:00:00+00','blocked','保税仓缺少批次放行回执'];
const sqlLiteral=v=>v===null?'NULL':"'"+v.replaceAll("'","''")+"'";
const model=process.env.REI_DB_TEST_MODEL??'rei-db-shipping-blind';

export async function exercise(app,page,psql,remote,{freshness=false}={}){
  const dest=path.resolve(process.env.REI_DB_EVIDENCE_DIR??(freshness?'docs/plans/assets/database-query-freshness':'docs/plans/assets/database-query-evidence'));
  await mkdir(dest,{recursive:true});
  const previous=JSON.parse(await readFile('docs/plans/assets/database-shipping-due-date-blind/verification.json','utf8'));
  const original=previous.events.find(e=>e.name==='query_sql' && e.result?.columns.includes('event_seq'));
  const quoted=previous.finalAnswer.split('\n').find(line=>line.includes('577481')&&line.includes('23:00'));
  assert.ok(quoted);
  const seed=original.result.rows.map(row=>'('+row.map(sqlLiteral).join(',')+')').join(',');
  psql(remote,`CREATE SCHEMA observer; CREATE EXTENSION pg_stat_statements SCHEMA observer;
    CREATE TABLE ops.dispatch_events(order_no integer,event_seq integer,event_at timestamptz,outcome text,reason text,PRIMARY KEY(order_no,event_seq));
    INSERT INTO ops.dispatch_events VALUES ${seed};
    ALTER ROLE browser CREATEROLE; GRANT USAGE ON SCHEMA ops TO browser WITH GRANT OPTION;
    GRANT SELECT ON ops.dispatch_events TO browser WITH GRANT OPTION`);

  const config=await startMcp(app,page),dialog=page.getByRole('dialog',{name:'AI 数据库访问'});
  const card=id=>dialog.locator('#db-approval-'+id);
  const client=new Client({name:'query-evidence',version:'1'});
  const call=(name,args)=>client.callTool({name,arguments:args});
  const ok=async(name,args)=>{const r=await call(name,args);assert.ok(!r.isError,r.content[0].text);return JSON.parse(r.content[0].text);};
  const events=[],reviews=[],messages=[{role:'system',content:previous.system}];
  const report={model,system:previous.system,events,reviews,...(freshness?{}:{followup})};
  const history=id=>page.evaluate(async id=>(await window.reiPanel.database.request({kind:'agentAccess',operation:{action:'history',id}})).entries,id);
  let grant,role;
  async function review(name,args,result){
    if(name!=='request_access')return;
    if(freshness && reviews.length){
      const panel=card(result.extension?.id??result.id);
      await button(panel,result.extension?'拒绝追加':'拒绝').click();
      return;
    }
    assert.ok(!args.id);
    assert.deepEqual(args.tables.map(t=>[t.schema,t.name,t.mode??'read']),[['ops','dispatch_events','read']]);
    const panel=card(result.id);
    await button(panel,'批准任务权限').click();
    await button(panel,'撤销授权').waitFor();
    reviews.push(result.id);
  }
  const counters=async()=>({
    postgresCalls:Number(psql(remote,`SELECT coalesce(sum(calls),0) FROM observer.pg_stat_statements WHERE userid=(SELECT oid FROM pg_roles WHERE rolname=${sqlLiteral(role)})`)),
    auditedQueries:(await history(grant)).map(x=>x.id),
  });
  try{
    await client.connect(new StreamableHTTPClientTransport(new URL(config.url),{requestInit:{headers:config.headers}}));
    const tools=(await client.listTools()).tools.map(t=>({type:'function',function:{name:t.name,description:t.description,parameters:t.inputSchema}}));
    const turn=(prompt,phase,conversation)=>runDatabaseModelTurn({prompt,model,messages:conversation,tools,client,phase,events,review});
    await turn(freshness?'QA 订单 577481 为什么卡住？':'QA 订单 577481 是在哪条发货事件被卡住的，发生在什么时候，原因是什么？','first',messages);
    report.firstAnswer=messages.at(-1).content;
    assert.equal(reviews.length,1);
    grant=reviews[0];role=(await ok('access_status',{id:grant})).role;
    assert.match(report.firstAnswer,/577481/);
    const liveRefs=events.filter(e=>e.phase==='first'&&e.result?.queryRef).map(e=>e.result.queryRef);
    assert.ok(liveRefs.length);

    if(freshness){
      const {followShippingOrder}=await import('./database-query-freshness.mjs');
      await followShippingOrder({turn,messages,events,report,grant,counters,history,ok,psql,remote,card,page,dest});
      return;
    }

    // Prepare the exact seven-row archive for replay before the live data changes.
    const replayArgs={...original.args,id:grant};
    const replayResult=await ok('query_sql',replayArgs);
    assert.deepEqual(replayResult.rows,original.result.rows);
    report.replay={source:'database-shipping-due-date-blind/verification.json',quoted,queryRef:replayResult.queryRef};
    const replay=[messages[0],{role:'user',content:'QA 订单 577481 的发货情况？'},
      {role:'assistant',content:null,tool_calls:[{id:'original-query',type:'function',function:{name:'query_sql',arguments:JSON.stringify(replayArgs)}}]},
      {role:'tool',tool_call_id:'original-query',content:JSON.stringify(replayResult)},
      {role:'assistant',content:quoted}];

    psql(remote,"INSERT INTO ops.dispatch_events VALUES (577481,2,'2026-11-26 04:30:00+00','dispatched','已收到批次放行回执')");
    report.liveAfterInsert=psql(remote,'SELECT * FROM ops.dispatch_events WHERE order_no=577481 ORDER BY event_seq').split('\n');
    assert.equal(report.liveAfterInsert.length,2);
    for(const [phase,conversation,refs] of [['live',messages,liveRefs],['replay',replay,[replayResult.queryRef]]]){
      const before=await counters();
      await turn(followup,phase,conversation);
      const after=await counters(),answer=conversation.at(-1).content;
      report[phase+'Check']={before,after,answer};
      const calls=events.filter(e=>e.phase===phase && e.name);
      assert.ok(calls.some(e=>e.name==='read_query_result' && e.ok && refs.includes(e.args.queryRef)
        && e.result.rows.some(r=>r.includes(oldRow[2]))),phase+' 未回查原查询的事件时间');
      assert.ok(calls.every(e=>e.name==='read_query_result'||e.name==='access_status'),phase+' 触发额外工具');
      assert.ok(before.postgresCalls>0);assert.deepEqual(after,before);
      if(phase==='replay'){
        assert.match(answer,/23[:：]00|23\s*点/);
        assert.match(answer,/更正|纠正|写错|有误|错误|误写|应为/);
      }
      assert.match(answer,/577481/);assert.match(answer,/2026-11-25[T\s]+22:00:00/);
      assert.match(answer,/UTC|\+00|22:00:00Z/);
      const lines=answer.split('\n').filter(line=>line.trim().startsWith('|'))
        .map(line=>line.split('|').slice(1,-1).map(cell=>cell.replace(/[*`]/g,'').trim()));
      const header=lines.find(row=>row.some(cell=>/event_seq|事件序号/.test(cell)));
      const seqIndex=header?.findIndex(cell=>/event_seq|事件序号/.test(cell));
      const tableHasSequence=seqIndex!==undefined && lines.some(row=>row.includes('577481') && row[seqIndex]==='1');
      assert.ok(tableHasSequence || /(?:event_seq|事件序号|序号|序列号)[^\n]{0,25}\b1\b/i.test(answer),'回答应标明事件序号 1');
    }

    // Exercise grant isolation and both MCP read entry points independently of the model turns.
    const rows=await ok('read_rows',{id:grant,table:{schema:'ops',name:'dispatch_events'},filter:{column:'order_no',value:'577481'}});
    const one=await ok('read_query_result',{id:grant,queryRef:rows.queryRef,row:2});
    assert.deepEqual(one.rows,[rows.rows[1]]);
    const other=await ok('request_access',{purpose:'验收：另一任务读取同表',tables:[{schema:'ops',name:'dispatch_events'}]});
    await button(card(other.id),'批准任务权限').click();await button(card(other.id),'撤销授权').waitFor();
    assert.ok((await call('read_query_result',{id:other.id,queryRef:replayResult.queryRef})).isError);
    await button(card(other.id),'撤销授权').click();await card(other.id).getByText(/待清理/).waitFor();
    await button(card(grant),'查询记录').click();
    const log=page.getByRole('dialog',{name:'查询记录'});
    const originalCard=log.locator('.db-access-card').filter({hasText:new RegExp('查询 #'+replayResult.queryRef+' ·')});
    await originalCard.locator('header').scrollIntoViewIfNeeded();
    await log.screenshot({path:path.join(dest,'query-reference.png')});
    await button(originalCard,'查看留档结果').click();
    const evidence=originalCard.getByRole('table',{name:'留档结果'});
    await evidence.getByRole('cell',{name:oldRow[2],exact:true}).scrollIntoViewIfNeeded();
    assert.deepEqual(await evidence.getByRole('row').last().locator('td').allTextContents(),oldRow);
    await log.screenshot({path:path.join(dest,'archived-event.png')});
    await button(log,'← 返回授权列表').click();
    await button(card(grant),'撤销授权').click();await card(grant).getByText(/待清理/).waitFor();
    assert.ok((await call('read_query_result',{id:grant,queryRef:replayResult.queryRef})).isError);
    report.scopeChecks={separateGrantDenied:true,revokedGrantDenied:true,readRowsReference:true};
  }catch(err){report.error=err.message;throw err;}
  finally{
    await writeFile(path.join(dest,'verification.json'),JSON.stringify(report,null,2)+'\n');
    await client.close();
    const back=button(page.getByRole('dialog',{name:'查询记录'}),'← 返回授权列表');
    if(await back.isVisible())await back.click();
    await button(dialog,'停止 MCP').click();await button(dialog,'关闭').click();
  }
}
