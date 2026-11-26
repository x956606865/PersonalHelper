import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {Client} from 'pg';

const button=(node,name)=>node.getByRole('button',{name,exact:true});
const getDetail=async(page,purpose)=>{
  await button(page,'临时授权总览').click();
  await button(page.getByRole('dialog',{name:'临时授权总览'}),purpose).click();
  return page.getByRole('dialog',{name:'授权详情'});
};
export async function verify({app,page,psql,remote,client,uri,grant,operation,dir,minutes}){
  const sessions=()=>operation({action:'sessions',id:grant.id}).then(r=>r.sessions);
  const current=()=>operation({action:'state'}).then(r=>r.grants.find(g=>g.id===grant.id));
  const initial=await sessions();
  assert.equal(initial.length,1);
  await page.setViewportSize({width:1280,height:1120});
  const detail=await getDetail(page,grant.purpose);
  await detail.getByText('QA 订单核对',{exact:true}).waitFor();
  await button(detail,'延长 '+minutes+' 分钟').click();
  const term=detail.getByRole('region',{name:'连接有效期'});
  await term.getByText('续期记录（1）').click();
  const renewed=await current(),[entry]=renewed.renewals;
  assert.equal(entry.previousExpires,grant.expires);
  assert.equal(entry.expires,grant.expires+minutes*60000);
  assert.equal(entry.expires,renewed.expires);
  assert.ok(entry.at>=grant.decided && entry.at<grant.expires);
  assert.deepEqual(renewed.approved,grant.approved);
  assert.equal(renewed.role,grant.role);
  const change=await page.evaluate(e=>[e.previousExpires,e.expires].map(n=>new Date(n).toLocaleString()).join(' → '),entry);
  await term.getByText(change,{exact:true}).waitFor();
  await term.evaluate(el=>el.scrollIntoView({block:'start'}));
  await detail.screenshot({path:path.join(dir,'renewed.png')});
  await button(detail,'关闭').click();
  await button(page,'临时只读连接').click();
  const manager=page.getByRole('dialog',{name:'临时只读连接',exact:true});
  await button(manager,'复制只读连接串').click();
  assert.equal(await app.evaluate(({clipboard})=>clipboard.readText()),uri);
  await button(manager,'关闭').click();
  if(minutes===15){
    console.log('Renewal verified before deadline. Waiting for real expiry '+new Date(grant.expires).toISOString());
    await sleep(Math.max(0,grant.expires+1000-Date.now()));
  }
  const checkedAt=Date.now();
  if(minutes===15)assert.ok(checkedAt>grant.expires);
  assert.ok(checkedAt<renewed.expires);
  const data=await client.query('SELECT status FROM ops.orders WHERE order_no=$1',[42]);
  assert.deepEqual(data.rows,[{status:'等待发货'}]);
  await assert.rejects(client.query('SELECT phone FROM ops.orders WHERE order_no=42'),{code:'42501'});
  assert.deepEqual((await sessions()).map(s=>s.id),[initial[0].id]);
  await getDetail(page,grant.purpose);
  const ended=new Promise(resolve=>client.once('end',resolve));
  await button(detail,'撤销授权').click();
  await ended;
  await assert.rejects(client.query('SELECT status FROM ops.orders'));
  const fresh=new Client({connectionString:uri,connectionTimeoutMillis:2500});
  try{await assert.rejects(fresh.connect(),{code:'ECONNREFUSED'});}finally{await fresh.end();}
  await button(detail,'延长 '+minutes+' 分钟').waitFor({state:'hidden'});
  await assert.rejects(operation({action:'renewReadonly',id:grant.id,minutes:15}));
  const revoked=await current();
  assert.equal(revoked.status,'revoked');
  assert.deepEqual(revoked.renewals,[entry]);
  assert.equal(psql(remote,"SELECT count(*) FROM pg_roles WHERE rolname='"+grant.role+"'"),'1');
  const {entries}=await operation({action:'history',id:grant.id});
  const reads=entries.filter(e=>e.started>=checkedAt && e.session?.id===initial[0].id);
  assert.ok(reads.some(e=>e.operation==='query' && e.outcome==='success' && e.rows===1));
  assert.ok(reads.some(e=>e.sql.includes('SELECT phone') && e.error && e.rows===0));
  await writeFile(path.join(dir,'verification.json'),JSON.stringify({grantId:grant.id,purpose:grant.purpose,sessionId:initial[0].id,
    issuedAt:grant.decided,renewal:entry,checkedAt,revokedAt:revoked.ended,rows:data.rows,deniedSqlstate:'42501',
    sameUri:true,sameSession:true,originalSessionRejected:true,newConnectionRejected:true,roleRetained:true},null,2)+'\n');
  await button(detail,'关闭').click();
}
export async function afterRestart(page,minutes=15){
  const dir=path.resolve('docs/plans/assets/database-manual-renewal',minutes===60?'hour':'');
  const data=JSON.parse(await readFile(path.join(dir,'verification.json'),'utf8'));
  const {grants}=await page.evaluate(()=>window.reiPanel.database.request({kind:'agentAccess',operation:{action:'state'}}));
  const grant=grants.find(g=>g.id===data.grantId);
  assert.equal(grant.status,'revoked');assert.deepEqual(grant.renewals,[data.renewal]);
  await page.setViewportSize({width:1280,height:1120});
  const detail=await getDetail(page,data.purpose);
  const term=detail.getByRole('region',{name:'连接有效期'});
  await term.getByText('续期记录（1）').click();
  await term.evaluate(el=>el.scrollIntoView({block:'center'}));
  await detail.screenshot({path:path.join(dir,'revoked.png')});
  await button(detail,'关闭').click();
  console.log('PASS: '+minutes+'-minute extension, original session and scope preserved, revoked clients rejected, record survived restart.');
}
