import assert from 'node:assert/strict';
import {execFile,spawn} from 'node:child_process';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {promisify} from 'node:util';
import {createRequire} from 'node:module';
import {Pool} from 'pg';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {startMcp} from './database-agent-access.mjs';

const run=promisify(execFile);
const button=(parent,name)=>parent.getByRole('button',{name,exact:true});
const join='SELECT o.id, o.status, s.name FROM ops.orders o JOIN ops.services s ON s.id=o.service_id WHERE o.id=$1';
const secretColumn='SELECT phone FROM ops.orders WHERE id=42';
const write="UPDATE ops.orders SET status='overwritten' WHERE id=42";
const slow='SELECT status FROM ops.orders WHERE id=42';
async function until(check,label){
  for(let n=0;n<40;n++){const value=await check();if(value)return value;await delay(50);}
  throw Error('等待超时：'+label);
}
async function denied(operation,expected){
  try{await operation;}catch(e){
    const message=(e.stderr||e.message).trim();
    assert.match(message,expected);return {message,...(typeof e.code==='string'?{code:e.code}:{})};
  }
  throw Error('预期操作被拒绝，实际成功');
}
export async function exercise(app,page,psql,remote,{transactions=false,cancel=false}={}){
  const dir=path.resolve(process.env.REI_PG_CLIENT_REPORT_DIR??(cancel?'docs/plans/assets/database-pg-cancel':transactions?'docs/plans/assets/database-pg-transactions':'docs/plans/assets/database-external-clients'));
  await mkdir(dir,{recursive:true});
  const bin=process.env.REI_PSQL??'psql';
  const version=(await run(bin,['--version'])).stdout.trim();
  assert.ok(Number(version.match(/PostgreSQL\) (\d+)/)?.[1])>=16,'请用 REI_PSQL 指定支持反斜杠 bind 的 psql 16+');
  const report={psql:version,node:process.version,pg:createRequire(import.meta.url)('pg/package.json').version};
  psql(remote,`CREATE TABLE ops.services(id integer PRIMARY KEY,name text);
    CREATE TABLE ops.orders(id integer PRIMARY KEY,service_id integer REFERENCES ops.services,status text,phone text);
    INSERT INTO ops.services VALUES(1,'运单服务'),(2,'库存服务');
    INSERT INTO ops.orders VALUES(42,1,'等待复核','fixture-only'),(43,2,'已完成','fixture-only');
    ALTER ROLE browser CREATEROLE; GRANT USAGE ON SCHEMA ops TO browser WITH GRANT OPTION;
    GRANT SELECT ON ops.orders,ops.services TO browser WITH GRANT OPTION;
    ALTER TABLE ops.orders ENABLE ROW LEVEL SECURITY;
    CREATE FUNCTION ops.wait_for_reader() RETURNS boolean LANGUAGE plpgsql AS $$
      BEGIN PERFORM pg_advisory_xact_lock_shared(42732); RETURN true; END $$;
    CREATE POLICY test_read_wait ON ops.orders FOR SELECT USING (ops.wait_for_reader())`);
  const snapshot=()=>psql(remote,'SELECT id,service_id,status,phone,xmin FROM ops.orders ORDER BY id');
  let before=snapshot();
  const config=await startMcp(app,page),dialog=page.getByRole('dialog',{name:'AI 数据库访问'});
  const mcp=new Client({name:'external-client-acceptance',version:'1'});
  const tool=async(name,args)=>{const r=await mcp.callTool({name,arguments:args});assert.ok(!r.isError,r.content[0].text);return JSON.parse(r.content[0].text);};
  const ipc=operation=>page.evaluate(op=>window.reiPanel.database.request({kind:'agentAccess',operation:op}),operation);
  let pool,idle,busy,lock;
  try{
    await mcp.connect(new StreamableHTTPClientTransport(new URL(config.url),{requestInit:{headers:config.headers}}));
    const {id}=await tool('request_access',{purpose:'外部客户端核对 QA 订单与服务',tables:[
      {schema:'ops',name:'orders',columns:['id','service_id','status']},{schema:'ops',name:'services',columns:['id','name']}]});
    const card=dialog.locator('#db-approval-'+id);
    await button(card,'批准任务权限').click();await button(card,'撤销授权').waitFor();
    const {uri}=await tool('get_readonly_connection',{id}),url=new URL(uri);
    const env={...process.env,PGHOST:url.hostname,PGPORT:url.port,PGDATABASE:decodeURIComponent(url.pathname.slice(1)),
      PGUSER:decodeURIComponent(url.username),PGPASSWORD:decodeURIComponent(url.password),PGSSLMODE:'disable',PGCONNECT_TIMEOUT:'3'};
    function cli(script){
      const job=run(bin,['-XAtqw','-v','ON_ERROR_STOP=1','-f','-'],{env,timeout:10000});
      job.child.stdin.on('error',()=>{});job.child.stdin.end(script+'\n');return job;
    }
    const twoJoins=[42,43].map(id=>join+'\n\\bind '+id+'\n\\g').join('\n');
    report.psqlJoined=(await cli(twoJoins)).stdout.trim().split('\n');
    assert.deepEqual(report.psqlJoined,['42|等待复核|运单服务','43|已完成|库存服务']);
    const columnError=/permission denied|没有.*权限|未获授权/i,writeError=/SELECT/i;
    report.psqlDeniedColumn=await denied(cli(secretColumn+';'),columnError);
    report.psqlDeniedWrite=await denied(cli(write+';'),writeError);

    pool=new Pool({connectionString:uri,max:2,connectionTimeoutMillis:3000,idleTimeoutMillis:0});
    let connects=0;pool.on('connect',()=>connects++);pool.on('error',()=>{});
    const first=await pool.connect();
    const prepared=id=>({name:'order-service',text:join,values:[id]});
    try{report.poolRows=(await first.query(prepared(42))).rows;}finally{first.release();}
    idle=await pool.connect();idle.on('error',()=>{});
    report.poolReused=first===idle && connects===1;assert.ok(report.poolReused);
    report.poolRows.push(...(await idle.query(prepared(43))).rows);
    assert.deepEqual(report.poolRows,[{id:42,status:'等待复核',name:'运单服务'},{id:43,status:'已完成',name:'库存服务'}]);
    report.poolDeniedColumn=await denied(idle.query(secretColumn),columnError);
    report.poolDeniedWrite=await denied(idle.query(write),writeError);
    assert.equal((await idle.query(prepared(42))).rows[0].status,'等待复核');
    assert.equal(snapshot(),before);report.unchangedAfterDenials=true;

    if(transactions){
      const {checkTransactions}=await import('./database-pg-transactions.mjs');
      report.transactions=await checkTransactions({idle,pool,cli,psql,remote,id,snapshot,until});
      before=snapshot();
      await idle.query('BEGIN READ ONLY');
      await idle.query('SELECT name FROM ops.services WHERE id=1');
    }
    busy=await pool.connect();busy.on('error',()=>{});
    assert.ok(busy!==idle && connects===2);
    lock=spawn('docker',['exec','-i','-e','PGAPPNAME=external-pg-test-lock',remote,'psql','-XqAtw','-v','ON_ERROR_STOP=1','-U','postgres','-d','inventory'],{stdio:['pipe','ignore','inherit']});
    lock.stdin.on('error',()=>{});lock.stdin.write('BEGIN; SELECT pg_advisory_xact_lock(42732);\n');
    const blocker=Number(await until(()=>psql(remote,"SELECT pid FROM pg_stat_activity WHERE application_name='external-pg-test-lock' AND state='idle in transaction'"),'测试锁'));
    if(cancel){
      const {checkCancel}=await import('./database-pg-cancel.mjs');
      report.cancel=await checkCancel({bin,env,idle,psql,remote,id,blocker,until});
      await button(card,'查询记录').click();
      const log=page.getByRole('dialog',{name:'查询记录'});
      const cancelled=log.locator('article').filter({has:page.getByText('已取消',{exact:true})});
      await cancelled.nth(1).waitFor({state:'attached'});
      assert.equal(await cancelled.count(),2);
      await cancelled.first().scrollIntoViewIfNeeded();
      await log.screenshot({path:path.join(dir,'cancelled.png')});
      const {entries}=await ipc({action:'history',id});
      const audits=entries.filter(e=>e.outcome==='cancelled');
      assert.deepEqual(audits.map(e=>e.sql.trim().replace(/;$/,'')),[slow,slow]);
      assert.ok(audits.every(e=>e.operation==='query' && e.rows===0));
      await button(log,'← 返回授权列表').click();
    }
    if(transactions)await busy.query('BEGIN');
    const finish=busy.query(slow).then(()=>({ok:true}),e=>({ok:false,message:e.message}));
    const pid=Number(await until(()=>psql(remote,`SELECT pid FROM pg_stat_activity WHERE application_name='reiPanel MCP ${id}'
      AND state='active' AND wait_event='advisory' AND ${blocker}=ANY(pg_blocking_pids(pid))`),'已提交的慢查询'));
    report.wait={pid,blocker,serverQuery:psql(remote,'SELECT query FROM pg_stat_activity WHERE pid='+pid)};
    const ended=new Promise(resolve=>idle.once('end',resolve));
    const started=Date.now();
    await button(card,'撤销授权').click();
    report.interrupted=await finish;assert.equal(report.interrupted.ok,false);
    await until(()=>psql(remote,'SELECT count(*) FROM pg_stat_activity WHERE pid='+pid)==='0','慢查询的后端退出');
    assert.equal(psql(remote,"SELECT count(*) FROM pg_locks WHERE pid="+blocker+" AND locktype='advisory' AND granted"),'1');
    report.wait.pidGoneWhileLockHeld=true;report.wait.elapsedMs=Date.now()-started;
    assert.ok(report.wait.elapsedMs<10000,'慢查询应先于数据库语句超时被中断');
    lock.stdin.end('ROLLBACK;\n\\q\n');
    await Promise.race([ended,delay(3000).then(()=>{throw Error('空闲连接未断开');})]);
    const connectionError=/disconnect|closed|terminated|not queryable|connect|ECONN|关闭|中断/i;
    report.oldIdle=await denied(idle.query(slow),connectionError);
    report.oldBusy=await denied(busy.query(slow),connectionError);
    idle.release(true);idle=undefined;busy.release(true);busy=undefined;
    report.newPool=await denied(pool.query(slow),connectionError);
    report.newPsql=await denied(cli(slow+';'),connectionError);
    await button(card,'清理角色').click();await card.getByText(/已清理/).waitFor();await card.screenshot({path:path.join(dir,'revoked.png')});
    assert.equal(snapshot(),before);report.unchangedAfterRevoke=true;
    const role='rei_mcp_'+id.replaceAll('-','');
    assert.equal(psql(remote,`SELECT count(*) FROM pg_roles WHERE rolname='${role}'`),'0');report.roleRemoved=true;

    const {entries}=await ipc({action:'history',id});
    report.audit=entries.map(({id,sql,params,outcome,operation,rows,error})=>({id,sql,params,outcome,operation,rows,error}));
    const joins=entries.filter(e=>e.sql.trim()===join && e.outcome==='success' && e.operation==='query').sort((a,b)=>a.id-b.id);
    assert.deepEqual(joins.map(e=>e.params),[['42'],['43'],['42'],['43'],['42']]);
    report.archivedJoins=[];
    for(const e of joins){
      const {result}=await ipc({action:'result',id:e.id});
      assert.deepEqual(result.rows,e.params[0]==='42'?[['42','等待复核','运单服务']]:[['43','已完成','库存服务']]);
      report.archivedJoins.push({id:e.id,params:e.params,rows:result.rows});
    }
    const saved=joins.at(-1);
    if(transactions){
      assert.ok(entries.some(e=>e.operation==='transaction' && e.decision==='COMMIT'));
      assert.ok(entries.some(e=>e.operation==='transaction' && e.decision==='ROLLBACK'));
      assert.ok(entries.some(e=>e.sql.includes('SELECT status') && e.outcome==='blocked' && e.error?.includes('ROLLBACK')));
      assert.equal(psql(remote,`SELECT count(*) FROM pg_stat_activity WHERE application_name='reiPanel MCP ${id}'`),'0');
    }
    assert.ok(entries.some(e=>e.sql===slow && e.outcome==='failed' && /中断/.test(e.error)));
    const historyButton=button(card,'查询记录');await historyButton.click();
    const log=page.getByRole('dialog',{name:'查询记录'});
    const entry=log.locator('article').filter({hasText:new RegExp('查询 #'+saved.id+' ·')});
    await button(entry,'查看留档结果').click();
    const table=entry.getByRole('table',{name:'留档结果'});
    await table.getByRole('cell',{name:'运单服务',exact:true}).waitFor();
    report.archive={id:saved.id,columns:await table.locator('thead th').allTextContents(),row:await table.locator('tbody td').allTextContents()};
    assert.deepEqual(report.archive.columns,['id','status','name']);assert.deepEqual(report.archive.row,['42','等待复核','运单服务']);
    if(transactions){
      // Use the start of the history to expose consecutive transaction and data commands.
      const rollback=log.locator('article').filter({has:page.locator('header strong',{hasText:/^ROLLBACK$/})}).first();
      await rollback.scrollIntoViewIfNeeded();
      await log.screenshot({path:path.join(dir,'transactions.png')});
    }
    await table.scrollIntoViewIfNeeded();await log.screenshot({path:path.join(dir,'archived-join.png')});
    await button(log,'← 返回授权列表').click();
    await button(dialog,'停止 MCP').click();await button(dialog,'关闭').click();
    console.log('PASS: psql binds and pooled prepared JOINs, denied column/write, revoked active backend, idle and new clients rejected, archived rows retained.');
  }catch(e){report.error=e.message;throw e;}
  finally{
    lock?.stdin.end();idle?.release(true);busy?.release(true);await pool?.end();await mcp.close();
    await writeFile(path.join(dir,'verification.json'),JSON.stringify(report,null,2)+'\n');
  }
}
