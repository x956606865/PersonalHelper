import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {setTimeout as sleep} from 'node:timers/promises';

async function until(check,label,timeout=4000){
  const deadline=Date.now()+timeout;
  do{
    const value=check();
    if(value)return value;
    await sleep(50);
  }while(Date.now()<deadline);
  throw Error('等待超时：'+label);
}

export async function verifyExpiry({uri,client,psql,remote,grant}){
  const url=new URL(uri);
  const bin=process.env.REI_PSQL??'psql';
  const env={...process.env,PGHOST:url.hostname,PGPORT:url.port,PGDATABASE:grant.database,
    PGUSER:url.username,PGPASSWORD:url.password,PGSSLMODE:'disable',PGCONNECT_TIMEOUT:'3',LC_ALL:'C'};
  // Keep psql's stdin open. A transaction pins an observable backend even while the frontend is idle.
  const idle=spawn(bin,['-XAtqw','-v','ON_ERROR_STOP=1','-f','-'],{env,stdio:['pipe','pipe','pipe']});
  let output='',errors='',exit;
  idle.stdout.setEncoding('utf8').on('data',s=>{output+=s;});
  idle.stderr.setEncoding('utf8').on('data',s=>{errors+=s;});
  idle.on('close',code=>{exit=code;});idle.stdin.on('error',()=>{});
  let lock;
  const application="application_name='reiPanel MCP "+grant.id+"'";
  const sql='SELECT status FROM ops.orders WHERE order_no=42';
  try{
    idle.stdin.write('BEGIN READ ONLY;\n\\echo IDLE_READY\n');
    await until(()=>output.includes('IDLE_READY'),'psql 已开始事务');
    const idlePid=Number(psql(remote,"SELECT pid FROM pg_stat_activity WHERE "+application+" AND state='idle in transaction'"));
    assert.ok(idlePid>0);
    console.log('Issued '+new Date(grant.decided).toISOString()+'; real expiry '+new Date(grant.expires).toISOString()+'; panel closed, idle psql backend '+idlePid+'.');
    // Use the real clock. Start the blocked read inside the ten-second server query timeout.
    while(Date.now()<grant.expires-20000)await sleep(Math.min(55000,grant.expires-20000-Date.now()));
    lock=spawn('docker',['exec','-i','-e','PGAPPNAME=expiry-lock-holder',remote,'psql','-XqAtw','-v','ON_ERROR_STOP=1','-U','postgres','-d',grant.database],{stdio:['pipe','ignore','inherit']});
    lock.stdin.on('error',()=>{});lock.stdin.write('BEGIN; SELECT pg_advisory_xact_lock(42733);\n');
    const blocker=Number(await until(()=>psql(remote,"SELECT pid FROM pg_stat_activity WHERE application_name='expiry-lock-holder' AND state='idle in transaction'"),'管理员持锁'));
    await sleep(Math.max(0,grant.expires-5000-Date.now()));
    const start=Date.now();
    const completed=client.query(sql).then(()=>({succeeded:true,time:Date.now()}),err=>({succeeded:false,time:Date.now(),message:err.message}));
    const pid=Number(await until(()=>psql(remote,`SELECT pid FROM pg_stat_activity WHERE ${application} AND state='active' AND wait_event='advisory'
      AND ${blocker}=ANY(pg_blocking_pids(pid))`),'已提交的 Node 查询正在等锁'));
    assert.equal(psql(remote,"SELECT state FROM pg_stat_activity WHERE pid="+idlePid),'idle in transaction');
    assert.ok(Date.now()<grant.expires,'需要在授权到期前观察到两个会话');
    const result=await completed;
    assert.equal(result.succeeded,false);assert.ok(result.time>=grant.expires);
    assert.ok(result.time-start<10000,'查询应先于语句超时中断');
    // Observe server-side cleanup before sending any new SQL through either external client.
    await until(()=>psql(remote,'SELECT count(*) FROM pg_stat_activity WHERE pid IN ('+pid+','+idlePid+')')==='0','空闲和等锁后端退出');
    assert.equal(psql(remote,"SELECT count(*) FROM pg_locks WHERE locktype='advisory' AND granted AND pid="+blocker),'1');
    await until(()=>psql(remote,"SELECT count(*) FROM pg_roles WHERE rolname='"+grant.role+"'")==='0','角色自动清理');
    idle.stdin.end("SELECT status FROM ops.orders WHERE order_no=42;\n");
    await until(()=>exit!==undefined,'psql 检测到连接断开');
    assert.ok(exit>0);assert.match(errors,/closed|lost|connection|EOF/i);assert.ok(!output.includes('等待发货'));
    return {issuedAt:new Date(grant.decided).toISOString(),expiresAt:new Date(grant.expires).toISOString(),
      startedAt:new Date(start).toISOString(),interruptedAt:new Date(result.time).toISOString(),
      elapsedSinceIssueMs:result.time-grant.decided,queryMs:result.time-start,sql,psqlBackend:idlePid,
      nodeBackend:pid,blocker,blockerStillHeld:true,bothBackendsGone:true,roleGoneBeforePanelOpened:true,
      nodeError:result.message,psqlExit:exit,psqlError:errors.trim()};
  }finally{lock?.stdin.end('ROLLBACK;\n');idle.kill();}
}
