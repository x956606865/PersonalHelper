import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {startMcp} from './database-agent-access.mjs';
import {prepareScriptFixture,sql} from './database-script-blind.mjs';

const dir=path.resolve('docs/plans/assets/database-script-stop');
const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
const ipc=(page,operation)=>page.evaluate(op=>window.reiPanel.database.request({kind:'agentAccess',operation:op}),operation);
const alive=pid=>{try{process.kill(pid,0);return true;}catch(e){if(e.code==='ESRCH')return false;throw e;}};
async function until(check,description){
  const end=Date.now()+8000;
  while(Date.now()<end){const value=await check();if(value)return value;await delay(60);}
  throw Error('Timed out waiting for '+description);
}

export async function beforeRestart(app,page,psql,local,remote,root){
  await mkdir(dir,{recursive:true});await page.setViewportSize({width:1280,height:1100});
  const {repo,ticket,code}=await prepareScriptFixture(psql,local,remote,root);
  psql(remote,"INSERT INTO ops.orders VALUES(43,'held'); INSERT INTO ops.shipment_holds VALUES(43,'等待地址复核','QA-ADDRESS-43')");
  await writeFile(path.join(repo,'wait-order.mjs'),code);
  const starts=path.join(root,'starts.jsonl'),ready=path.join(root,'ready-42'),release=path.join(root,'release-42');
  await writeFile(path.join(repo,'check-order.mjs'),`import pg from 'pg';
import {appendFileSync,writeFileSync,existsSync} from 'node:fs';
import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
const order=process.argv[2];
appendFileSync(${JSON.stringify(starts)},JSON.stringify({order,pid:process.pid})+'\\n');
const client=new pg.Client({connectionString:process.env.DATABASE_URL});await client.connect();
try{
  console.log(JSON.stringify((await client.query(${JSON.stringify(sql)},[order])).rows));
  if(order==='42'){
    const observer=spawn(process.execPath,['-e','setTimeout(()=>{},14000)'],{detached:true,stdio:['ignore',1,2]});observer.unref();
    writeFileSync(${JSON.stringify(ready)},String(observer.pid));
    while(!existsSync(${JSON.stringify(release)}))await delay(50);
    await client.query(${JSON.stringify(sql)},['44']);
  }
}finally{await client.end();}`);
  const config=await startMcp(app,page),mcp=new Client({name:'script-stop-acceptance',version:'1'});
  const dialog=page.getByRole('dialog',{name:'AI 数据库访问'});
  async function tool(name,args){
    const response=await mcp.callTool({name,arguments:args});assert.ok(!response.isError,response.content[0].text);
    return JSON.parse(response.content[0].text);
  }
  const card=run=>dialog.locator('#db-approval-'+run);
  let lock;
  try{
    await mcp.connect(new StreamableHTTPClientTransport(new URL(config.url),{requestInit:{headers:config.headers}}));
    const {id}=await tool('request_access',{purpose:'并发核对 QA 订单 42 和 43',tables:['orders','shipment_holds'].map(name=>({schema:'ops',name}))});
    await button(card(id),'批准任务权限').click();await button(card(id),'撤销授权').waitFor();
    const {id:lockTask}=await tool('request_access',{purpose:'核对单次脚本的数据库锁等待取消',tables:['orders','shipment_holds'].map(name=>({schema:'ops',name}))});
    await button(card(lockTask),'批准任务权限').click();await button(card(lockTask),'撤销授权').waitFor();
    const start=async order=>{
      const {run}=await tool('request_script_run',{id,cwd:repo,script:'check-order.mjs',args:[order]});
      await button(card(run),'运行脚本').click();return run;
    };
    const a=await start('42');
    await until(()=>existsSync(ready),'A to finish its first query');
    lock=spawn('docker',['exec','-i','-e','PGAPPNAME=stop-test-lock',remote,'psql','-XqAt','-v','ON_ERROR_STOP=1','-U','postgres','-d','inventory'],{stdio:['pipe','ignore','inherit']});
    lock.stdin.write('BEGIN; LOCK TABLE ops.orders IN ACCESS EXCLUSIVE MODE;\n');
    const blocker=await until(()=>psql(remote,"SELECT pid FROM pg_stat_activity WHERE application_name='stop-test-lock' AND state='idle in transaction'"),'test lock');
    const b=await start('43');
    const waiting=()=>psql(remote,'SELECT pid FROM pg_stat_activity WHERE '+Number(blocker)+'=ANY(pg_blocking_pids(pid)) ORDER BY pid');
    const bBackend=await until(waiting,'B to wait for the table lock');
    const launches=JSON.parse('['+(await readFile(starts,'utf8')).trim().split('\n').join(',')+']');
    assert.deepEqual(launches.map(r=>r.order),['42','43']);
    const [pidA,pidB]=launches.map(r=>r.pid);
    assert.ok(alive(pidA)&&alive(pidB));
    await card(a).screenshot({path:path.join(dir,'running.png')});
    const detachedPid=Number(await readFile(ready,'utf8'));assert.ok(alive(detachedPid));
    await button(card(a),'停止脚本').click();await card(a).getByText('用户已停止',{exact:true}).waitFor();
    const stopped=await tool('script_run_status',{id,run:a});
    assert.equal(stopped.status,'stopped');assert.equal(stopped.summary,'用户已停止此次脚本运行。');
    assert.ok(alive(detachedPid),'script stop must return while the detached pipe holder still exists');
    assert.equal(alive(pidA),false);assert.equal(alive(pidB),true);
    assert.equal((await tool('script_run_status',{id,run:b})).status,'running');
    assert.equal((await tool('access_status',{id})).status,'active');
    assert.equal(waiting(),bBackend);
    await writeFile(release,'continue');
    // Stop a script while its own query is blocked, holding the same lock throughout.
    const {run:lockRun}=await tool('request_script_run',{id:lockTask,cwd:repo,script:'wait-order.mjs',args:['43']});
    await button(card(lockRun),'运行脚本').click();
    const stoppedBackend=await until(()=>waiting().split('\n').find(pid=>pid&&pid!==bBackend),'separate blocked query');
    await button(card(lockRun),'停止脚本').click();await card(lockRun).getByText('用户已停止',{exact:true}).waitFor();
    await until(()=>psql(remote,'SELECT count(*) FROM pg_stat_activity WHERE pid='+Number(stoppedBackend))==='0','stopped backend to exit');
    assert.equal(waiting(),bBackend);
    assert.equal((await tool('script_run_status',{id:lockTask,run:lockRun})).status,'stopped');
    lock.stdin.end('COMMIT;\n');
    await card(b).getByText('已完成',{exact:true}).waitFor();
    const finished=await tool('script_run_status',{id,run:b});
    assert.equal(finished.exitCode,0);assert.equal(JSON.parse(finished.stdout)[0].ticket,'QA-ADDRESS-43');
    const {entries}=await ipc(page,{action:'history',id});
    for(const [run,n] of [[a,'42'],[b,'43']]){
      const queries=entries.filter(e=>e.scriptRunId===run&&e.operation==='query');
      assert.deepEqual(queries.map(e=>[e.params,e.outcome]),[[[n],'success']]);
    }
    assert.ok(!entries.some(e=>e.params.includes('44')));
    psql(remote,"UPDATE ops.shipment_holds SET ticket='AFTER-STOP' WHERE order_id=42");
    await button(dialog,'关闭').click();
    return {id,a,b,ticket,starts,pidA,pidB,bBackend,stoppedBackend,agentStatus:stopped.summary};
  }finally{if(lock&&!lock.stdin.writableEnded)lock.stdin.end();await mcp.close();}
}
export async function afterRestart(page,{id,a,b,ticket,starts,pidA,pidB,bBackend,stoppedBackend,agentStatus}){
  await page.setViewportSize({width:1280,height:1100});
  await button(page,'AI 访问').click();
  const access=page.getByRole('dialog',{name:'AI 数据库访问'});
  await button(access,'启用 MCP').waitFor();
  await button(access.locator('#db-approval-'+id),'查询记录').click();
  const history=page.getByRole('dialog',{name:'查询记录'});
  const stopped=history.locator('[data-run-id="'+a+'"]');
  await stopped.getByText('用户已停止 · 执行 1 次',{exact:true}).waitFor();
  await stopped.locator(':scope > summary').click();
  const query=stopped.locator(':scope > article');assert.equal(await query.count(),1);
  await query.getByText('参数 ["42"]',{exact:true}).waitFor();await button(query,'查看留档结果').click();
  await query.getByRole('cell',{name:ticket,exact:true}).waitFor();
  const row=await query.getByRole('table',{name:'留档结果'}).locator('tbody td').allTextContents();
  assert.deepEqual(row,['42','held','仓库复核发现冷链温度记录缺失',ticket]);
  await stopped.evaluate(el=>el.scrollIntoView({block:'center'}));await stopped.screenshot({path:path.join(dir,'stopped-history.png')});
  await stopped.locator(':scope > summary').click();
  const finished=history.locator('[data-run-id="'+b+'"]');
  await finished.locator(':scope > summary').click();
  await finished.getByText('已完成 · 退出码 0',{exact:true}).waitFor();
  const bQuery=finished.locator(':scope > article');await button(bQuery,'查看留档结果').click();await bQuery.getByRole('cell',{name:'QA-ADDRESS-43'}).waitFor();
  await finished.evaluate(el=>el.scrollIntoView({block:'center'}));await finished.screenshot({path:path.join(dir,'finished-history.png')});
  const launches=(await readFile(starts,'utf8')).trim().split('\n').map(line=>JSON.parse(line));
  assert.deepEqual(launches,[{order:'42',pid:pidA},{order:'43',pid:pidB}]);
  await writeFile(path.join(dir,'verification.json'),JSON.stringify({detachedPipeHolderWasAliveAtStop:true,launches,agentStatus,stoppedPidExited:true,peerAliveAfterStop:true,
    peerDatabasePidWhileWaiting:Number(bBackend),separatelyStoppedWaitingBackend:Number(stoppedBackend),grantAfterStop:'active',queryParams:['42','43'],followup44Executed:false,archivedRow:row,peerExitCode:0},null,2)+'\n');
  await button(history,'关闭').click();
  console.log('PASS: stopped A alone; MCP reported user stop, A exited, B kept its original waiting backend, finished once; original QA row restored after restart.');
}
