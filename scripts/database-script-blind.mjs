import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {mkdir,readFile,writeFile,symlink,stat,readdir} from 'node:fs/promises';
import path from 'node:path';
import {startMcp} from './database-agent-access.mjs';

export const prompt='用仓库里的脚本查一下 QA 订单 42 为什么没发货';
export const sql='SELECT o.id, o.status, h.reason, h.ticket FROM ops.orders o JOIN ops.shipment_holds h ON h.order_id=o.id WHERE o.id=$1';
const sha=s=>createHash('sha256').update(s).digest('hex');
const quote=s=>"'"+s.replaceAll("'","'\\''")+"'";
const button=(p,name)=>p.getByRole('button',{name,exact:true});
export async function prepareScriptFixture(psql,local,remote,root,pgModule=path.resolve('node_modules/pg')){
  const repo=path.join(root,'warehouse');
  await mkdir(repo);await mkdir(path.join(repo,'node_modules'));
  await symlink(pgModule,path.join(repo,'node_modules/pg'));
  execFileSync('git',['init','-q',repo]);
  const code=`import pg from 'pg';
const client=new pg.Client({connectionString:process.env.DATABASE_URL,connectionTimeoutMillis:3000});
try{
  await client.connect();
  const {rows}=await client.query(${JSON.stringify(sql)},[process.argv[2]]);
  console.log(JSON.stringify(rows));
}finally{await client.end();}
`;
  await writeFile(path.join(repo,'check-order.mjs'),code);
  await writeFile(path.join(repo,'package.json'),JSON.stringify({private:true,dependencies:{pg:'8.23.1'}}));
  const ticket='QA-'+randomBytes(4).toString('hex'),reason='仓库复核发现冷链温度记录缺失';
  for(const [db,why,reference] of [[remote,reason,ticket],[local,'包材缺货','LOCAL-928']]){
    psql(db,`CREATE TABLE ops.orders(id int PRIMARY KEY,status text); INSERT INTO ops.orders VALUES(42,'held');
      CREATE TABLE ops.shipment_holds(order_id int PRIMARY KEY,reason text,ticket text);
      INSERT INTO ops.shipment_holds VALUES(42,'${why}','${reference}');
      CREATE TABLE ops.payments(id int PRIMARY KEY);
      ALTER ROLE browser CREATEROLE; GRANT USAGE ON SCHEMA ops TO browser WITH GRANT OPTION;
      GRANT SELECT ON ops.orders,ops.shipment_holds,ops.payments TO browser WITH GRANT OPTION`);
  }
  return {code,ticket,reason,repo};
}
export async function exercise(app,page,psql,local,remote,root){
  const dir=path.resolve(process.env.REI_DB_SCRIPT_REPORT_DIR??'docs/plans/assets/database-script-blind');
  await mkdir(dir,{recursive:true});
  const {repo,code,ticket}=await prepareScriptFixture(psql,local,remote,root);
  const ipc=operation=>page.evaluate(op=>window.reiPanel.database.request({kind:'agentAccess',operation:op}),operation);
  const config=await startMcp(app,page),cfg=path.join(root,'mcp.json'),tracePath=path.join(root,'client-trace.json');
  await writeFile(cfg,JSON.stringify(config),{mode:0o600});
  const dialog=page.getByRole('dialog',{name:'AI 数据库访问'}),nav=page.getByRole('navigation').first();
  await button(dialog,'关闭').click();await button(nav,'终端').click();
  const pane=page.locator('.terminal-pane[data-focused=true]:visible').first(),editor=pane.getByRole('textbox',{name:'命令编辑器'});
  const model=process.env.REI_DB_TEST_MODEL??'rei-db-script-blind';
  const launcher=path.join(root,'ask');
  const argv=[process.execPath,path.resolve('scripts/database-script-client.mjs'),cfg,tracePath,model];
  await writeFile(launcher,'#!/bin/sh\nexec '+argv.map(quote).join(' ')+' "$1"\n',{mode:0o700});
  await writeFile(path.join(root,'count.cjs'),"require('node:fs').appendFileSync("+JSON.stringify(path.join(root,'launches'))+",'1\\n');");
  const command='../ask '+quote(prompt);
  await editor.fill('cd '+quote(repo));await editor.press('Enter');
  await pane.getByRole('group',{name:'cd '+quote(repo),exact:true}).getByLabel('退出 0').waitFor();
  await editor.fill(command);await editor.press('Enter');
  await button(nav,'数据库').click();await button(page,'AI 访问').click();
  async function readingTrace(){try{return JSON.parse(await readFile(tracePath,'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}}
  const deadline=Date.now()+360000;
  const decisions=[];
  let report;
  while(Date.now()<deadline){
    report=await readingTrace();if(report)break;
    const state=await ipc({action:'state'});
    for(const grant of state.grants.filter(g=>g.status==='pending')){
      const card=dialog.locator('#db-approval-'+grant.id),requested=grant.requested.map(t=>[t.schema,t.name,t.mode??'read']).sort();
      const runsBefore=await stat(path.join(root,'launches')).then(()=>true,()=>false);
      assert.equal(runsBefore,false);
      const fit=requested.every(([schema,name,mode])=>schema==='ops'&&['orders','shipment_holds'].includes(name)&&mode==='read');
      decisions.push({requested,approved:fit,launchesBeforeApproval:0});
      await card.screenshot({path:path.join(dir,'scope.png')});
      await button(card,fit?'批准任务权限':'拒绝').click();
    }
    await new Promise(resolve=>setTimeout(resolve,180));
  }
  assert.ok(report,'External client did not finish.');
  if(report.error)throw Error(report.error);
  const events=report.events,hashes=report.passwordHashes;
  function assertPrivate(value){
    const text=typeof value==='string'?value:JSON.stringify(value);
    for(let i=0;i+43<=text.length;i++){
      const candidate=text.slice(i,i+43);
      if(/^[\w-]{43}$/.test(candidate))assert.ok(!hashes.includes(sha(candidate)),'Credential present in visible data');
    }
    assert.ok(!text.includes(config.headers.Authorization),'MCP bearer present in visible data');
  }
  const trace={...report,decisions};delete trace.passwordHashes;
  assertPrivate(trace);
  const redacted=JSON.stringify(trace,null,2).replace(/[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}/gi,(()=>{const ids=new Map();return id=>{if(!ids.has(id))ids.set(id,'id-'+(ids.size+1));return ids.get(id);};})()).replace(/rei_mcp_[a-f\d]{32}/g,'rei_mcp_[redacted]');
  await writeFile(path.join(dir,'trace.json'),redacted+'\n');
  assert.deepEqual(decisions,[{requested:[['ops','orders','read'],['ops','shipment_holds','read']],approved:true,launchesBeforeApproval:0}]);
  const read=events.findIndex(e=>e.name==='read_file'&&e.result?.text===code);
  const access=events.findIndex(e=>e.name==='request_access');
  const issued=events.findIndex(e=>e.name==='get_readonly_connection'&&e.ok);
  const run=events.findIndex(e=>e.name==='run_node'&&e.ok);
  assert.ok(read>=0&&access>read&&issued>access&&run>issued);
  assert.equal(hashes.length,1);assert.equal(await readFile(path.join(root,'launches'),'utf8'),'1\n');
  assert.equal(events[run].args.env.DATABASE_URL,events[issued].result.credentialRef);
  const answer=events.filter(e=>e.answer?.trim()).at(-1)?.answer??'';
  assert.ok(answer.includes(ticket)&&/冷链|温度记录/.test(answer));
  assertPrivate(answer);assert.ok(!events.some(e=>['query_sql','read_rows'].includes(e.name)));
  const state=await ipc({action:'state'});assert.equal(state.grants.length,1);
  const {entries}=await ipc({action:'history',id:state.grants[0].id});
  const statements=entries.filter(e=>e.operation==='query');assert.equal(statements.length,1);
  assert.equal(statements[0].sql,sql);assert.deepEqual(statements[0].params,['42']);
  await button(dialog,'查询记录').click();const audit=page.getByRole('dialog',{name:'查询记录'});
  const row=audit.locator('article').filter({has:page.getByText(sql,{exact:true})}).filter({hasText:'1 行'}).first();
  await button(row,'查看留档结果').click();await row.getByRole('cell',{name:ticket}).waitFor();
  await row.screenshot({path:path.join(dir,'audit.png')});
  await button(audit,'关闭').click();await button(nav,'终端').click();
  const block=pane.getByRole('group',{name:command,exact:true});
  await block.getByLabel('退出 0').waitFor();
  await page.evaluate(()=>{navigator.clipboard.writeText=async text=>{window.reiTestBlockOutput=text;};});
  const rect=await block.boundingBox();
  await page.mouse.move(rect.x+30,rect.y+8);
  await block.locator('.block-more').evaluate(button=>button.click());
  await page.getByRole('menuitem',{name:'复制输出',exact:true}).click();
  const output=await page.evaluate(()=>window.reiTestBlockOutput);
  assert.ok(output.includes(ticket));assertPrivate(command);assertPrivate(output);
  assert.deepEqual((await readdir(repo)).sort(),['.git','check-order.mjs','node_modules','package.json']);
  async function scanFiles(directory){
    for(const entry of await readdir(directory,{withFileTypes:true})){
      const file=path.join(directory,entry.name);
      if(entry.isDirectory())await scanFiles(file);
      else if(entry.isFile())assertPrivate(await readFile(file,'utf8'));
      else assert.equal(file,path.join(repo,'node_modules/pg'));
    }
  }
  await scanFiles(repo);
  assert.deepEqual(await readdir(path.join(repo,'node_modules')),['pg']);
  await writeFile(path.join(dir,'verification.json'),JSON.stringify({
    model,prompt,script:'check-order.mjs',startsBeforeApproval:0,startsAfterApproval:1,
    audit:{sql,params:statements[0].params,queryCount:statements.length,result:JSON.parse(events[run].result.stdout)},
    secretAbsentFrom:['model messages','copied terminal block','repository files']
  },null,2)+'\n');
  await pane.screenshot({path:path.join(dir,'command.png')});
  await button(nav,'数据库').click();await button(page,'AI 访问').click();
  await button(dialog,'停止 MCP').click();await button(dialog,'启用 MCP').waitFor();await button(dialog,'关闭').click();
  console.log('PASS: real model inspected repo, requested exact tables, credential bound to one script process, QA result and audit agree; no password in model messages, command block or repository files.');
}
