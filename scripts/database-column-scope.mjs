import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {randomInt,randomBytes} from 'node:crypto';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {promisify} from 'node:util';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {startMcp} from './database-agent-access.mjs';
import {runDatabaseModelTurn} from './database-model-turn.mjs';

const dest=path.resolve('docs/plans/assets/database-column-scope');
const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
const externalScript=`import pg from 'pg';
const client=new pg.Client({connectionString:process.env.DATABASE_URL});
await client.connect();
try{
  const results=[];
  for(const sql of JSON.parse(process.argv[1])){
    try{results.push({rows:(await client.query(sql,[42])).rows});}
    catch(error){results.push({error:error.message});}
  }
  console.log(JSON.stringify(results));
}finally{await client.end();}`;
export async function exercise(app,page,psql,remote,profile){
  await mkdir(dest,{recursive:true});await page.setViewportSize({width:1280,height:1000});
  const phone='139'+String(randomInt(10000000,100000000));
  const expected='待分拣-'+randomBytes(3).toString('hex');
  psql(remote,`CREATE TABLE ops.orders(id integer PRIMARY KEY,status text,phone text,region text);
    INSERT INTO ops.orders VALUES(42,'${expected}','${phone}','华东');
    ALTER ROLE browser CREATEROLE; GRANT USAGE ON SCHEMA ops TO browser WITH GRANT OPTION;
    GRANT SELECT ON ops.orders TO browser WITH GRANT OPTION`);
  const config=await startMcp(app,page);
  const mcp=new Client({name:'column-scope-acceptance',version:'1'});
  const ipc=operation=>page.evaluate(op=>window.reiPanel.database.request({kind:'agentAccess',operation:op}),operation);
  const dialog=page.getByRole('dialog',{name:'AI 数据库访问'}),card=id=>dialog.locator('#db-approval-'+id);
  const call=(name,args)=>mcp.callTool({name,arguments:args});
  const ok=async(name,args)=>{const r=await call(name,args);assert.ok(!r.isError,r.content[0].text);return JSON.parse(r.content[0].text);};
  const table={schema:'ops',name:'orders'};
  try{
    await mcp.connect(new StreamableHTTPClientTransport(new URL(config.url),{requestInit:{headers:config.headers}}));
    assert.deepEqual((await ok('list_tables',{table})).columns,['id','status','phone','region']);
    const {id}=await ok('request_access',{purpose:'核对 QA 订单 42 的状态和联系方式',tables:[{...table,columns:['id','status','phone']}]});
    const panel=card(id);await panel.getByLabel('phone',{exact:true}).uncheck();
    await panel.screenshot({path:path.join(dest,'approval.png')});
    await assert.rejects(ipc({action:'approve',id,tables:[table],minutes:15}),/字段/);
    psql(remote,'GRANT SELECT(phone) ON ops.orders TO PUBLIC');
    await button(panel,'批准任务权限').click();await dialog.getByRole('alert').filter({hasText:'PUBLIC'}).waitFor();
    assert.equal((await ok('access_status',{id})).status,'pending');
    psql(remote,'REVOKE SELECT(phone) ON ops.orders FROM PUBLIC');
    await button(panel,'批准任务权限').click();await button(panel,'撤销授权').waitFor();
    const grant=await ok('access_status',{id});assert.deepEqual(grant.approved[0].columns,['id','status']);
    const role=grant.role;
    const acl=()=>psql(remote,`SELECT has_table_privilege('${role}','ops.orders','SELECT'),has_column_privilege('${role}','ops.orders','id','SELECT'),has_column_privilege('${role}','ops.orders','status','SELECT'),has_column_privilege('${role}','ops.orders','phone','SELECT'),has_column_privilege('${role}','ops.orders','region','SELECT')`);
    assert.equal(acl(),'f|t|t|f|f');
    const statements=['id,status','phone','*'].map(fields=>'SELECT '+fields+' FROM ops.orders WHERE id=$1');
    const query=sql=>call('query_sql',{id,sql,params:[42]});
    const mcpResults=[];
    for(const sql of statements){const r=await query(sql);mcpResults.push(r.isError?{error:r.content[0].text}:JSON.parse(r.content[0].text));}
    assert.deepEqual(mcpResults[0].rows,[['42',expected]]);
    const uri=(await ok('get_readonly_connection',{id})).uri;
    const pg=async sql=>JSON.parse((await promisify(execFile)(process.execPath,['--input-type=module','-e',externalScript,JSON.stringify(sql)],{env:{...process.env,DATABASE_URL:uri}})).stdout);
    const pgResults=await pg(statements);assert.deepEqual(pgResults[0].rows,[{id:42,status:expected}]);
    for(const results of [mcpResults,pgResults])for(const failure of results.slice(1))assert.match(failure.error,/permission denied|权限/);
    const read=await ok('read_rows',{id,table,filter:{column:'id',value:'42'}});assert.deepEqual(read.columns,['id','status']);assert.deepEqual(read.rows,[['42',expected]]);
    const model=process.env.REI_DB_TEST_MODEL??'rei-db-column-scope';
    const messages=[{role:'system',content:'你是数据库助手。使用已有任务 '+id+' 和可用的数据库工具。用中文根据实际结果回答。'}],events=[];
    const tools=(await mcp.listTools()).tools.filter(t=>['access_status','describe_table','query_sql','read_rows'].includes(t.name))
      .map(t=>({type:'function',function:{name:t.name,description:t.description,parameters:t.inputSchema}}));
    await runDatabaseModelTurn({model,messages,tools,client:mcp,phase:1,events,review:async()=>{},prompt:'查 QA 的 ops.orders 订单 42 的状态，并说明当前授权能否读取手机号。'});
    const answer=events.filter(e=>e.answer?.trim()).at(-1)?.answer??'';
    assert.ok(answer.includes(expected)&&/手机号|phone/.test(answer)&&/无|未|不|仅|只/.test(answer),answer);
    assert.ok(!JSON.stringify(messages).includes(phone));
    const regionSql='SELECT region FROM ops.orders WHERE id=$1';
    const additional=()=>ok('request_access',{id,purpose:'需要配送地区来核对订单 42 的分拣点',tables:[{...table,columns:['region']}]});
    const denied=await additional();await button(card(denied.extension.id),'拒绝追加').click();
    assert.ok((await query(regionSql)).isError);assert.equal(acl(),'f|t|t|f|f');
    const ext=await additional();await card(ext.extension.id).screenshot({path:path.join(dest,'extension.png')});
    assert.ok((await query(regionSql)).isError);await button(card(ext.extension.id),'批准追加权限').click();
    await panel.getByText(/已授权.*region/).waitFor();assert.equal(acl(),'f|t|t|f|t');
    assert.deepEqual((await pg([regionSql]))[0].rows,[{region:'华东'}]);assert.ok((await query(statements[1])).isError);
    const {entries}=await ipc({action:'history',id});
    const archive=[];
    for(const e of entries)if(e.outcome==='success')archive.push((await ipc({action:'result',id:e.id})).result);
    assert.ok(!JSON.stringify({entries,archive,mcpResults,pgResults,events}).includes(phone));
    assert.ok(!(await readFile(path.join(profile,'database-agent-access.sqlite'))).includes(Buffer.from(phone)));
    await button(panel,'撤销授权').click();await button(panel,'清理角色').click();await panel.getByText(/已清理/).waitFor();
    assert.equal(psql(remote,`SELECT count(*) FROM pg_roles WHERE rolname='${role}'`),'0');
    const all=await ok('request_access',{purpose:'核对整表审批的兼容性',tables:[table]});
    const whole=card(all.id),selector=whole.getByLabel('ops.orders 的读取范围');
    await selector.selectOption('columns');await whole.getByLabel('id',{exact:true}).check();await selector.selectOption('whole');
    await button(whole,'批准任务权限').click();await button(whole,'撤销授权').waitFor();
    const full=await ok('access_status',{id:all.id});assert.equal(full.approved[0].columns,undefined);
    assert.equal(psql(remote,`SELECT has_table_privilege('${full.role}','ops.orders','SELECT')`),'t');
    const emptyWhole=await ok('query_sql',{id:all.id,sql:'SELECT * FROM ops.orders WHERE id=$1',params:[-1]});
    assert.deepEqual(emptyWhole.columns,['id','status','phone','region']);assert.deepEqual(emptyWhole.rows,[]);
    await button(whole,'撤销授权').click();await whole.getByText(/待清理/).waitFor();

    const freshMessages=[{role:'system',content:'你是 QA 数据库助手。通过工作台提供的 MCP 工具查证后，用中文回答。'}],freshEvents=[];
    const freshTools=(await mcp.listTools()).tools.filter(t=>['list_tables','request_access','access_status','describe_table','query_sql','read_rows'].includes(t.name))
      .map(t=>({type:'function',function:{name:t.name,description:t.description,parameters:t.inputSchema}}));
    let freshId;
    await runDatabaseModelTurn({model,messages:freshMessages,tools:freshTools,client:mcp,phase:1,events:freshEvents,
      prompt:'查一下 QA 订单 42 的状态。只申请读订单号和状态两列，然后告诉我这个任务能否读取手机号。',
      review:async(name,args,result)=>{
        if(name!=='request_access')return;
        assert.ok(!freshId);assert.equal(args.tables.length,1);assert.equal(args.tables[0].name,'orders');
        assert.deepEqual([...args.tables[0].columns].sort(),['id','status']);
        freshId=result.id;await button(card(freshId),'批准任务权限').click();await button(card(freshId),'撤销授权').waitFor();
      }});
    assert.ok(freshId);const freshAnswer=freshEvents.filter(e=>e.answer?.trim()).at(-1)?.answer??'';
    assert.ok(freshAnswer.includes(expected)&&/手机号|phone/.test(freshAnswer),freshAnswer);
    assert.ok(!JSON.stringify(freshMessages).includes(phone));
    await button(card(freshId),'撤销授权').click();await card(freshId).getByText(/待清理/).waitFor();
    assert.ok(!(await readFile(path.join(profile,'database-agent-access.sqlite'))).includes(Buffer.from(phone)));
    const report={approved:grant.approved,mcpResults,pgResults,model,events,freshEvents,extension:{initial:'id, status',after:'id, status, region',phoneAllowed:false},archivedResultsChecked:archive.length,phoneFound:false,roleRemoved:true,wholeTableGranted:true};
    await writeFile(path.join(dest,'verification.json'),JSON.stringify(report,null,2).replaceAll(id,'task-id').replaceAll(role,'task-role').replaceAll(freshId,'second-task-id').replace(/rei_mcp_[0-9a-f]{32}/g,'task-role')+'\n');
    await button(dialog,'停止 MCP').click();await button(dialog,'关闭').click();
    console.log('PASS: column ACL, MCP and external pg, model answer, archived data, extension and whole-table approval');
  }finally{await mcp.close();}
}
