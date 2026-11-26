import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {Pool,Client,Query} from 'pg';

const button=(parent,name)=>parent.getByRole('button',{name,exact:true});
const dir=path.resolve('docs/plans/assets/database-client-sessions');
async function until(test,label){
  for(let i=0;i<60;i++){if(test())return;await delay(100);}
  throw Error('等待超时：'+label);
}
export async function exercise(app,page,psql,remote){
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
