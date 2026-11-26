import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {Pool,Client,Query} from 'pg';

const button=(parent,name)=>parent.getByRole('button',{name,exact:true});
async function until(test,label){
  for(let i=0;i<60;i++){if(test())return;await delay(100);}
  throw Error('等待超时：'+label);
}
export async function exercise(app,page,psql,remote,panelCancel=false){
  const dir=path.resolve(panelCancel?'docs/plans/assets/database-panel-cancel':'docs/plans/assets/database-client-sessions');
  await mkdir(dir,{recursive:true});
  const sql='SELECT origin FROM ops."Service checks" WHERE id=1';
  const purpose='核对预发布服务状态';
  psql(remote,'ALTER ROLE browser CREATEROLE; GRANT USAGE ON SCHEMA ops TO browser WITH GRANT OPTION; GRANT SELECT ON ops."Service checks" TO browser WITH GRANT OPTION');
  await button(page,'临时只读连接').click();
  const manager=page.getByRole('dialog',{name:'临时只读连接',exact:true});
  await button(manager,'创建临时连接').click();
  const form=page.getByRole('dialog',{name:'创建临时只读连接'});
  await form.getByLabel('用途').fill(purpose);
  await form.getByLabel('ops.Service checks',{exact:true}).check();
  await button(form,'签发只读连接').click();
  await button(manager,'复制只读连接串').click();
  const uri=await app.evaluate(({clipboard})=>clipboard.readText());
  await button(manager,'关闭').click();
  await button(page,'临时授权总览').click();
  await button(page.getByRole('dialog',{name:'临时授权总览'}),purpose).click();
  const detail=page.getByRole('dialog',{name:'授权详情'});
  const panel=detail.getByRole('region',{name:'当前客户端'});
  await panel.getByText('0 个连接').waitFor();

  const unnamed=new Client({connectionString:uri});
  try{await unnamed.connect();await panel.getByText('未提供',{exact:true}).waitFor();}finally{await unnamed.end();}
  await panel.getByText('0 个连接').waitFor();

  const url=new URL(uri);
  const env={...process.env,PGHOST:url.hostname,PGPORT:url.port,PGDATABASE:'inventory',PGUSER:url.username,PGPASSWORD:url.password,
    PGSSLMODE:'disable',PGAPPNAME:'psql',LC_ALL:'C'};
  const idle=spawn(process.env.REI_PSQL??'psql',['-XAtqw','-v','ON_ERROR_STOP=1','-f','-'],{env});
  let stdout='',stderr='';
  idle.stdout.setEncoding('utf8').on('data',data=>{stdout+=data;});
  idle.stderr.setEncoding('utf8').on('data',data=>{stderr+=data;});
  idle.stdin.on('error',()=>{});
  const exited=new Promise((resolve,reject)=>{idle.once('close',resolve);idle.once('error',reject);});
  const pool=new Pool({connectionString:uri,application_name:'订单查询池',max:1});
  let worker,lock;
  try{
    idle.stdin.write(sql+';\n');
    await until(()=>stdout.includes('REMOTE'),'psql 查询成功');
    worker=await pool.connect();
    worker.on('error',()=>{});
    const ended=new Promise(resolve=>worker.once('end',resolve));
    const sessions=panel.getByRole('listitem');
    const psqlRow=sessions.filter({hasText:'psql'}),workerRow=sessions.filter({hasText:'订单查询池'});
    await panel.getByText('2 个连接').waitFor();
    await psqlRow.getByText('空闲',{exact:true}).waitFor();
    await workerRow.getByText('空闲',{exact:true}).waitFor();
    const times=await panel.locator('time').evaluateAll(nodes=>nodes.map(node=>node.dateTime));
    assert.equal(times.length,2);
    assert.ok(times.every(value=>Math.abs(Date.now()-Date.parse(value))<60000));
    lock=spawn('docker',['exec','-i',remote,'psql','-XAtq','-U','postgres','-d','inventory','-v','ON_ERROR_STOP=1']);
    lock.stdin.on('error',()=>{});
    let locked='';
    lock.stdout.on('data',data=>{locked+=data;});
    lock.stdin.write('BEGIN; LOCK TABLE ops."Service checks" IN ACCESS EXCLUSIVE MODE;\n\\echo LOCKED\n');
    await until(()=>locked.includes('LOCKED'),'锁定测试表');
    if(panelCancel){
      await verifyPanelCancel({page,psql,remote,idle,worker,lock,until,output:()=>stdout,sql,detail,panel,psqlRow,workerRow,dir});
      return;
    }
    let query;
    const result=new Promise(resolve=>{
      query=new Query(sql,[],err=>resolve(err?.code??'success'));
      worker.query(query);
    });
    await workerRow.getByText('查询中',{exact:true}).waitFor();
    await workerRow.getByText(sql,{exact:true}).waitFor();
    assert.equal(await psqlRow.locator('pre').count(),0);
    await psqlRow.getByText('空闲',{exact:true}).waitFor();
    await until(()=>psql(remote,"SELECT count(*) FROM pg_stat_activity WHERE application_name LIKE 'reiPanel MCP %' AND wait_event_type='Lock'")==='1','数据库查询在等待锁');
    await detail.screenshot({path:path.join(dir,'running.png')});
    new Client({connectionString:uri}).cancel(worker,query);
    assert.equal(await result,'57014');
    await workerRow.getByText('空闲',{exact:true}).waitFor();
    assert.equal(await panel.locator('pre').count(),0);
    assert.deepEqual(await panel.locator('time').evaluateAll(nodes=>nodes.map(node=>node.dateTime)),times);
    await detail.getByText('已取消',{exact:true}).waitFor();
    await detail.screenshot({path:path.join(dir,'idle.png')});
    lock.stdin.end('ROLLBACK;\n');
    idle.stdin.write(sql+';\n');
    await until(()=>stdout.match(/REMOTE/g)?.length===2,'原 psql 连接可继续读取');
    assert.equal((await worker.query(sql)).rows[0].origin,'REMOTE');
    await button(detail,'撤销授权').click();
    await ended;
    idle.stdin.end(sql+';\n');
    assert.ok((await exited)>0);
    assert.match(stderr,/lost|closed|connection|EOF/i);
    await panel.getByText('0 个连接').waitFor();
    await detail.getByText(/角色 · 待清理/).waitFor();
    const roleCount=Number(psql(remote,"SELECT count(*) FROM pg_roles WHERE rolname LIKE 'rei_mcp_%'"));
    assert.equal(roleCount,1);
    await detail.screenshot({path:path.join(dir,'revoked.png')});
    await writeFile(path.join(dir,'verification.json'),JSON.stringify({database:'inventory',connection:'远端预发布库',clients:['psql','订单查询池'],
      connected:times,unnamedLabel:'未提供',sql,querying:'订单查询池',idle:'psql',cancelSqlstate:'57014',connectionsAfterCancel:2,
      readsAfterCancel:['REMOTE','REMOTE'],connectionsAfterRevoke:0,retainedRoles:roleCount},null,2)+'\n');
    await button(detail,'关闭').click();
    console.log('PASS: authenticated frontend sessions, locked pool query, cancellation to idle, both clients disconnected on revoke and role retained.');
  }finally{
    if(lock&&!lock.stdin.writableEnded)lock.stdin.end('ROLLBACK;\n');
    idle.kill();worker?.release(true);await pool.end();
  }
}

async function verifyPanelCancel({page,psql,remote,idle,worker,lock,until,output,sql,detail,panel,psqlRow,workerRow,dir}){
  const operation=input=>page.evaluate(op=>window.reiPanel.database.request({kind:'agentAccess',operation:op}),input);
  const {grants}=await operation({action:'state'});
  assert.equal(grants.length,1);
  const grant=grants[0];
  const psqlSql='SELECT origin AS psql_origin FROM ops."Service checks" WHERE id=1';
  const sessionList=async()=>(await operation({action:'sessions',id:grant.id})).sessions;
  const waitingCount=()=>Number(psql(remote,"SELECT count(*) FROM pg_stat_activity WHERE application_name LIKE 'reiPanel MCP %' AND wait_event_type='Lock'"));
  idle.stdin.write(psqlSql+';\n');
  const result=worker.query(sql).then(()=>({code:'success'}),err=>({code:err.code,message:err.message}));
  await button(psqlRow,'取消查询').waitFor();
  await workerRow.getByText(sql,{exact:true}).waitFor();
  await until(()=>waitingCount()===2,'两条查询均在等待测试锁');
  const before=await sessionList();
  const previous=before.find(client=>client.application==='订单查询池');
  assert.ok(previous.executionId);
  await panel.screenshot({path:path.join(dir,'both-running.png')});
  await button(workerRow,'取消查询').click();
  assert.deepEqual(await result,{code:'57014',message:'工作台已取消查询。'});
  await workerRow.getByText('空闲',{exact:true}).waitFor();
  await button(psqlRow,'取消查询').waitFor();
  assert.equal(waitingCount(),1);
  await panel.screenshot({path:path.join(dir,'one-cancelled.png')});

  // Replay the target captured before the click while identical SQL runs again on the same client.
  const next=worker.query(sql).then(result=>result.rows,err=>({error:err.message}));
  await until(()=>waitingCount()===2,'同一连接的下一次查询进入等锁');
  const current=(await sessionList()).find(client=>client.id===previous.id);
  assert.ok(current.executionId && current.executionId!==previous.executionId);
  assert.equal(current.sql,previous.sql);
  const stale=await operation({action:'cancelClientQuery',id:grant.id,clientId:previous.id,executionId:previous.executionId});
  assert.deepEqual(stale,{kind:'clientQueryCancellation',status:'finished'});
  assert.equal(waitingCount(),2);
  await button(workerRow,'取消查询').waitFor();
  // Hold the renderer's polling clock so the finished execution is still displayed at click time.
  const clockStart=Date.now();
  await page.clock.install({time:new Date(clockStart)});
  await page.clock.pauseAt(new Date(clockStart+200));
  try{
    lock.stdin.end('ROLLBACK;\n');
    assert.deepEqual(await next,[{origin:'REMOTE'}]);
    await button(workerRow,'取消查询').dispatchEvent('click');
    await workerRow.getByText('查询已结束',{exact:true}).waitFor({timeout:3000});
    await page.clock.runFor(1100);
    await workerRow.getByText('空闲',{exact:true}).waitFor();
    await panel.screenshot({path:path.join(dir,'finished.png')});
  }finally{await page.clock.resume();}
  await until(()=>output().match(/REMOTE/g)?.length===2,'psql 等锁后成功');
  await panel.getByText('空闲',{exact:true}).nth(1).waitFor();
  idle.stdin.write(sql+';\n');
  await until(()=>output().match(/REMOTE/g)?.length===3,'原 psql 仍能查询');
  assert.equal((await worker.query(sql)).rows[0].origin,'REMOTE');
  const after=await sessionList();
  assert.deepEqual(after.map(c=>[c.id,c.connected]),before.map(c=>[c.id,c.connected]));
  const {entries}=await operation({action:'history',id:grant.id});
  const cancelled=entries.filter(entry=>entry.outcome==='cancelled');
  assert.equal(cancelled.length,1);
  assert.equal(cancelled[0].sql,sql);
  assert.equal(cancelled[0].error,'工作台已取消查询。');
  assert.equal(entries.filter(e=>e.sql.includes('psql_origin')&&e.outcome==='success').length,1);
  assert.ok(entries.every(e=>['cancelled','success'].includes(e.outcome)));
  const audit=detail.locator('article').filter({hasText:'工作台已取消查询。'});
  await audit.scrollIntoViewIfNeeded();
  await audit.screenshot({path:path.join(dir,'audit.png')});
  await writeFile(path.join(dir,'verification.json'),JSON.stringify({database:grant.database,clients:before.map(c=>c.application),
    waitingBefore:2,waitingAfter:1,clientSqlstate:'57014',staleStatus:stale.status,staleButtonFeedback:'查询已结束',sameSqlNextExecution:'REMOTE',
    psqlCompleted:true,bothConnectionsReused:true,audit:entries.map(({sql,outcome,error})=>({sql,outcome,error}))},null,2)+'\n');
  await button(detail,'关闭').click();
  console.log('PASS: workbench cancelled only the selected pool execution, stale target ignored, psql completed, both clients reused, one cancellation audited.');
}
