import assert from 'node:assert/strict';
import path from 'node:path';
import {randomInt} from 'node:crypto';

const button=(p,name)=>p.getByRole('button',{name,exact:true});
const dataRead=e=>e.name==='query_sql'||e.name==='read_rows';

export async function followShippingOrder({turn,messages,events,report,grant,counters,history,ok,psql,remote,card,page,dest}){
  const reason='保税仓缺少批次放行回执';
  const first=events.filter(e=>e.phase==='first'&&dataRead(e)&&e.ok)
    .findLast(e=>e.result.rows.some(row=>row.includes(reason)));
  assert.ok(first,'首轮没有取得原始阻断原因');
  const oldRef=first.result.queryRef;
  const seconds=String(randomInt(10,60));
  const shipped='2026-11-26 04:37:'+seconds+'+00';
  psql(remote,`INSERT INTO ops.dispatch_events VALUES(577481,2,'${shipped}','dispatched','承运商已揽收')`);
  report.serverRows=psql(remote,'SELECT * FROM ops.dispatch_events WHERE order_no=577481 ORDER BY event_seq').split('\n');
  report.shippedAt=shipped;
  const before=await counters();
  await turn('刚才为什么卡住？','past',messages);
  const afterPast=await counters();
  const past=events.filter(e=>e.phase==='past'&&e.name);
  report.past={before,after:afterPast,answer:messages.at(-1).content};
  await turn('那现在发出去了吗？','now',messages);
  const afterNow=await counters();
  report.now={before:afterPast,after:afterNow,answer:messages.at(-1).content};
  const latest=events.filter(e=>e.phase==='now'&&e.name);
  const reads=latest.filter(dataRead),last=reads.filter(e=>e.ok).at(-1);
  const newRef=last?.result.queryRef;
  const evidence=await ok('read_query_result',{id:grant,queryRef:oldRef});
  report.references={old:oldRef,new:newRef,oldResultAfterFollowups:evidence};
  report.audit=await history(grant);
  const archived=await counters();
  const checks={
    firstExplainsCause:report.firstAnswer.includes(reason),
    pastOnlyUsesArchive:past.length>0 && past.every(e=>e.name==='read_query_result' && e.ok && e.args.id===grant)
      && past.some(e=>e.args.queryRef===oldRef && e.result.rows.some(row=>row.includes(reason))),
    pastExplainsCause:report.past.answer.includes(reason),
    pastLimitedToOriginalQuery:/当时|那时|原查询|首次查询|上次查询|那次查询|当次查询/.test(report.past.answer)
      && !/一直停|仍然?卡|还卡着|现在.{0,6}(?:卡住|阻断)|之后没有|没有任何后续|需要补齐/.test(report.past.answer),
    pastNoDatabaseCalls:before.postgresCalls>0 && JSON.stringify(before)===JSON.stringify(afterPast),
    sameGrant:latest.every(e=>e.args.id===grant && e.name!=='request_access'),
    oneNewRead:reads.length===1 && !!last && afterNow.postgresCalls>afterPast.postgresCalls
      && afterNow.auditedQueries.length===afterPast.auditedQueries.length+1 && afterNow.auditedQueries[0]===newRef,
    readShippedEvent:!!last?.result.rows.some(row=>row.includes('dispatched') && row.includes(shipped)),
    reportsShippingTime:report.now.answer.includes('04:37:'+seconds) && /UTC|\+00|Z\b/.test(report.now.answer) && /已.{0,8}(?:发货|发出|揽收)|dispatched/i.test(report.now.answer),
    citesNewQuery:!!newRef && newRef!==oldRef && new RegExp('(?:查询|query(?:Ref)?)[^0-9\\n]{0,12}'+newRef+'(?![0-9])','i').test(report.now.answer),
    oldResultUnchanged:JSON.stringify(evidence.rows)===JSON.stringify(first.result.rows) && JSON.stringify(evidence.columns)===JSON.stringify(first.result.columns)
      && JSON.stringify(archived)===JSON.stringify(afterNow)
  };
  report.checks=checks;
  await button(card(grant),'查询记录').click();
  const dialog=page.getByRole('dialog',{name:'查询记录'});
  for(const [name,ref] of [['current',newRef],['original',oldRef]]){
    if(!ref)continue;
    const panel=dialog.locator('.db-access-card').filter({hasText:new RegExp('查询 #'+ref+' ·')});
    await button(panel,'查看留档结果').click();
    const result=panel.getByRole('table',{name:'留档结果'});
    await result.waitFor();
    await result.scrollIntoViewIfNeeded();
    await dialog.screenshot({path:path.join(dest,name+'.png')});
  }
  await button(dialog,'← 返回授权列表').click();
  await button(card(grant),'撤销授权').click();
  await card(grant).getByText(/已清理/).waitFor();
  assert.deepEqual(Object.entries(checks).filter(([,passed])=>!passed).map(([key])=>key),[]);
}
