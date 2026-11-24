import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

async function until(probe){
  for(let i=0;i<60;i++){const value=probe();if(value)return value;await delay(100);}
  throw new Error('Timed out waiting for PostgreSQL session state');
}
function openSessions(){
  const sessions=[];
  function start(container,app,user,database,sql){
    const child=spawn('docker',['exec','-i','-e','PGAPPNAME='+app,container,'psql','-XqAt','-v','ON_ERROR_STOP=1','-U',user,'-d',database],
      {stdio:['pipe','ignore','inherit']});
    sessions.push(child);child.stdin.write(sql+'\n');return child;
  }
  return {start,close:()=>{for(const child of sessions)child.stdin.end();}};
}

export async function verifyActivity(page,psql,local,remote){
  const shots=path.resolve('docs/plans/assets/database-postgres/activity');
  await mkdir(shots,{recursive:true});
  const {start,close}=openSessions();
  const area=page.getByRole('region',{name:'数据库活动与锁等待'});
  const detail=area.getByRole('region',{name:'会话详情'});
  const byPid=pid=>area.getByRole('button',{name:'查看 PID '+pid,exact:true});
  const switchTo=name=>page.getByRole('navigation',{name:'数据库连接'}).getByRole('button',{name,exact:true}).click();
  const shot=name=>page.locator('.db-page').screenshot({path:path.join(shots,name+'.png')});
  const update="UPDATE ops.stock SET quantity = quantity - 1 WHERE id = 1;";
  try{
    psql(remote,'CREATE TABLE ops.stock(id integer primary key,quantity integer); INSERT INTO ops.stock VALUES (1, 8); GRANT SELECT,UPDATE ON ops.stock TO browser;');
    start(local,'local-monitor','browser','inventory','SELECT 1;');
    start(remote,'other-database-monitor','postgres','postgres','SELECT 1;');
    const a=start(remote,'inventory-reconciler','postgres','inventory','BEGIN; SELECT * FROM ops.stock WHERE id=1 FOR UPDATE;');
    const pidA=await until(()=>psql(remote,"SELECT pid FROM pg_stat_activity WHERE application_name='inventory-reconciler' AND state='idle in transaction'"));
    start(remote,'stock-worker','browser','inventory',update);
    const pidB=await until(()=>psql(remote,"SELECT pid FROM pg_stat_activity WHERE application_name='stock-worker' AND wait_event_type='Lock' AND pg_blocking_pids(pid)=ARRAY["+pidA+"]"));
    await page.getByRole('button',{name:'活动与锁等待'}).click();
    const waiter=area.getByRole('row').filter({hasText:'stock-worker'});
    await waiter.getByText('等待锁',{exact:true}).waitFor();
    assert.match(await waiter.locator('td').nth(3).innerText(),/秒/);
    assert.match(await waiter.locator('td').nth(4).innerText(),/Lock \/ transactionid/);
    assert.equal(await area.getByText('other-database-monitor').count(),0);
    await byPid(pidA).click();await detail.getByText('当前账号不可见').waitFor();assert.equal(await detail.locator('pre').count(),0);
    await byPid(pidB).click();assert.equal(await detail.locator('b').innerText(),pidA);
    assert.equal(await detail.locator('pre').innerText(),update);
    await detail.getByRole('region',{name:'锁等待链'}).getByText('当前账号不可见').waitFor();await shot('remote-wait');
    await switchTo('本机开发库');await area.getByText('local-monitor').waitFor();
    for(const app of ['stock-worker','inventory-reconciler'])assert.equal(await area.getByText(app).count(),0);
    assert.equal(await detail.count(),0);await shot('local');
    await switchTo('远端预发布库');await byPid(pidB).click();assert.equal(await detail.locator('b').innerText(),pidA);
    a.stdin.write('COMMIT;\n');
    await until(()=>psql(remote,"SELECT pid FROM pg_stat_activity WHERE pid="+pidB+" AND state='idle' AND cardinality(pg_blocking_pids(pid))=0"));
    await area.getByRole('button',{name:'刷新'}).click();await waiter.getByText('空闲',{exact:true}).waitFor();
    assert.equal(await detail.locator('b').innerText(),'无');assert.equal(await detail.locator('pre').innerText(),update);
    await detail.getByText('最近 SQL',{exact:true}).waitFor();assert.equal(psql(remote,'SELECT quantity FROM ops.stock WHERE id=1'),'7');
    await shot('released');
    console.log('PASS: remote B='+pidB+' waited for A='+pidA+' on transactionid; B SQL visible, A SQL masked; local inventory and other remote database isolated; after COMMIT B idle, blockers empty, quantity 8 → 7');
    await page.getByRole('button',{name:'表浏览',exact:true}).click();
  }finally{close();}
}

export async function verifyLockChain(page,psql,local,remote){
  const shots=path.resolve('docs/plans/assets/database-postgres/lock-chain');
  await mkdir(shots,{recursive:true});
  const {start,close}=openSessions();
  const area=page.getByRole('region',{name:'数据库活动与锁等待'});
  const detail=area.getByRole('region',{name:'会话详情'});
  const chain=detail.getByRole('region',{name:'锁等待链'});
  const switchTo=name=>page.getByRole('navigation',{name:'数据库连接'}).getByRole('button',{name,exact:true}).click();
  const refresh=()=>area.getByRole('button',{name:'刷新',exact:true}).click();
  const shot=name=>page.locator('.db-browser').screenshot({path:path.join(shots,name+'.png')});
  const pid=(db,app,condition)=>until(()=>psql(db,`SELECT pid FROM pg_stat_activity WHERE application_name='${app}' AND ${condition}`));
  const waitsFor=blocker=>`wait_event_type='Lock' AND pg_blocking_pids(pid)=ARRAY[${blocker}]`;
  const check=async expected=>{
    const nodes=chain.getByRole('listitem');
    // Wait for the new snapshot before asserting the whole chain.
    await nodes.nth(expected.length-1).getByText(expected.at(-1).state,{exact:true}).waitFor();
    assert.equal(await nodes.count(),expected.length);
    for(const [i,node] of expected.entries()){
      const item=nodes.nth(i),header=item.locator('header');
      await header.getByText('PID '+node.pid,{exact:true}).waitFor();
      await header.getByText(node.app,{exact:true}).waitFor();
      await header.getByText(node.state,{exact:true}).waitFor();
      assert.deepEqual(await header.locator('b').allTextContents(),node.blocker?[node.blocker]:[]);
      assert.equal(await item.locator('pre').innerText(),node.sql);
      await item.getByRole('heading',{name:node.blocker?'当前 SQL':'最近 SQL'}).waitFor();
    }
  };
  const aSql='SELECT id FROM ops.lock_demo WHERE id = 1 FOR UPDATE;';
  const bSql='UPDATE ops.lock_demo SET qty = qty + 10 WHERE id = 1;';
  const cSql='UPDATE ops.lock_demo SET qty = qty + 1 WHERE id = 2;';
  const localSql="SELECT 'LOCAL control';";
  try{
    psql(remote,'CREATE TABLE ops.lock_demo(id int PRIMARY KEY,qty int); INSERT INTO ops.lock_demo VALUES(1,0),(2,0); GRANT SELECT,UPDATE ON ops.lock_demo TO browser;');
    start(local,'checkout-C','browser','inventory',localSql);
    const localPid=await pid(local,'checkout-C',"state='idle'");
    const a=start(remote,'inventory-A','browser','inventory','BEGIN;\n'+aSql);
    const aPid=await pid(remote,'inventory-A',"state='idle in transaction'");
    const b=start(remote,'orders-B','browser','inventory','BEGIN;\nSELECT id FROM ops.lock_demo WHERE id=2 FOR UPDATE;\n'+bSql);
    const bPid=await pid(remote,'orders-B',waitsFor(aPid));
    start(remote,'checkout-C','browser','inventory',cSql);
    const cPid=await pid(remote,'checkout-C',waitsFor(bPid));
    const cNode={pid:cPid,app:'checkout-C',sql:cSql,state:'等待锁',blocker:bPid};
    const bNode={pid:bPid,app:'orders-B',sql:bSql,state:'等待锁',blocker:aPid};
    const aNode={pid:aPid,app:'inventory-A',sql:aSql,state:'事务内空闲'};
    await switchTo('远端预发布库');await page.getByRole('button',{name:'活动与锁等待',exact:true}).click();
    const selectC=()=>area.getByRole('button',{name:'查看 PID '+cPid,exact:true}).click();
    await selectC();await check([cNode,bNode,aNode]);await shot('full');
    await switchTo('本机开发库');await area.getByRole('button',{name:'查看 PID '+localPid,exact:true}).click();
    await detail.getByText(localSql,{exact:true}).waitFor();assert.equal(await chain.count(),0);
    assert.equal(await area.getByText('inventory-A',{exact:true}).count(),0);assert.equal(await area.getByText('orders-B',{exact:true}).count(),0);await shot('local');
    await switchTo('远端预发布库');await selectC();await check([cNode,bNode,aNode]);
    a.stdin.write('COMMIT;\n');
    await pid(remote,'orders-B',"state='idle in transaction' AND cardinality(pg_blocking_pids(pid))=0");
    await pid(remote,'checkout-C',waitsFor(bPid));
    await refresh();await check([cNode,{...bNode,state:'事务内空闲',blocker:undefined}]);await shot('shortened');
    b.stdin.write('COMMIT;\n');
    await pid(remote,'checkout-C',"state='idle' AND cardinality(pg_blocking_pids(pid))=0");
    await refresh();await detail.getByText('无',{exact:true}).waitFor();assert.equal(await chain.count(),0);
    assert.equal(await detail.locator('pre').innerText(),cSql);
    assert.equal(await area.getByRole('button',{name:'查看 PID '+cPid,exact:true}).getAttribute('aria-pressed'),'true');
    assert.equal(psql(remote,'SELECT qty FROM ops.lock_demo ORDER BY id'),'10\n1');await shot('released');
    await page.getByRole('button',{name:'表浏览',exact:true}).click();
    console.log(`PASS: SSH C=${cPid} waits for B=${bPid} waits for A=${aPid}; per-session state and SQL matched. Local checkout-C isolated. Refresh after COMMIT A: C → B; COMMIT B: no chain, C still selected.`);
  }finally{close();}
}
