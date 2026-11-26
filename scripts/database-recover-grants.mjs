import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdir,writeFile} from 'node:fs/promises';
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {Client as Pg} from 'pg';
import {startMcp} from './database-agent-access.mjs';
import {call,connect,issue} from './database-client-credentials.mjs';

const assets=path.resolve('docs/plans/assets/database-recover-grants');
const purpose='核对订单 QA 的服务来源';
const filters={projectName:'订单',name:'QA',database:'inventory',purpose:'服务来源'};
const sql='SELECT origin FROM ops."Service checks" WHERE id=$1';
const button=(area,name)=>area.getByRole('button',{name,exact:true});
const script=fileURLToPath(import.meta.url);

async function runClient(mode,config){
  const client=await connect(config);
  const trace=[];
  const tool=async(name,args)=>{trace.push(name);return call(client,name,args);};
  try{
    if(mode==='request'){
      const {connections}=await tool('list_connections',{name:'QA',projectName:'订单'});
      assert.equal(connections.length,1);
      const grant=await tool('request_access',{connectionId:connections[0].connectionId,purpose});
      assert.equal(grant.status,'pending');
      assert.deepEqual((await tool('list_active_grants',{})).grants,[]);
      return {pid:process.pid,trace};
    }
    assert.equal(mode,'recover');
    const {grants}=await tool('list_active_grants',filters);
    assert.equal(grants.length,1);
    const [grant]=grants;
    assert.ok(grant.projectName===filters.projectName && grant.database===filters.database && grant.name==='QA' && grant.purpose===purpose);
    assert.ok(grant.expires>Date.now());
    const {uri}=await tool('get_readonly_connection',{id:grant.id});
    const pg=new Pg({connectionString:uri,application_name:'reconnected-script',connectionTimeoutMillis:3000});
    try{
      await pg.connect();
      const {rows}=await pg.query(sql,[1]);
      assert.deepEqual(rows,[{origin:'REMOTE'}]);
      return {pid:process.pid,trace,id:grant.id,rows};
    }finally{await pg.end();}
  }finally{await client.close();}
}
if(process.argv[1]===script){
  const config=JSON.parse(readFileSync(0,'utf8'));
  process.stdout.write(JSON.stringify(await runClient(process.argv[2],config)));
}

// Credentials travel on stdin. The new process receives neither the old task ID nor the database URI.
export const runGrantClient=(mode,config)=>JSON.parse(execFileSync(process.execPath,[script,mode],
  {input:JSON.stringify(config),encoding:'utf8',timeout:30000}));
export async function exercise(app,page){
  await mkdir(assets,{recursive:true});
  await startMcp(app,page,['订单 · QA · inventory','库存 · QA · inventory']);
  const panel=page.getByRole('dialog',{name:'AI 数据库访问'});
  const desktopConfig=await issue(app,panel,'桌面助手');
  const scriptConfig=await issue(app,panel,'本地脚本');
  assert.equal(scriptConfig.url,desktopConfig.url);
  const state=()=>page.evaluate(()=>window.reiPanel.database.request({kind:'agentAccess',operation:{action:'state'}}));
  const initial=runGrantClient('request',scriptConfig);
  const pending=(await state()).grants;
  assert.equal(pending.length,1);assert.equal(pending[0].status,'pending');
  const id=pending[0].id,card=panel.locator('#db-approval-'+id);
  await card.getByText('MCP 客户端 · 本地脚本',{exact:true}).waitFor();
  await card.screenshot({path:path.join(assets,'approval.png')});
  await button(card,'批准使用账号').click();
  await card.getByText('已授权',{exact:true}).waitFor();
  const approved=(await state()).grants;
  assert.equal(approved.length,1);
  const recovered=runGrantClient('recover',scriptConfig);
  assert.notEqual(initial.pid,recovered.pid);assert.equal(recovered.id,id);
  assert.deepEqual((await state()).grants,approved);
  assert.equal(await panel.locator('[id^="db-approval-"]').count(),1);
  const desktop=await connect(desktopConfig),owner=await connect(scriptConfig);
  try{
    for(const query of [{},filters])assert.deepEqual((await call(desktop,'list_active_grants',query)).grants,[]);
    const other=await desktop.callTool({name:'get_readonly_connection',arguments:{id}});
    assert.ok(other.isError);assert.match(other.content[0].text,/未知的访问申请/);
    for(const mismatch of [{projectName:'库存'},{database:'other'},{name:'生产'},{purpose:'财务'}]){
      assert.deepEqual((await call(owner,'list_active_grants',{...filters,...mismatch})).grants,[]);
    }
    await button(card,'查询记录').click();
    const history=page.getByRole('dialog',{name:'查询记录'});
    await history.getByText('MCP 客户端 · 本地脚本',{exact:true}).waitFor();
    const businessQuery=history.locator('article').filter({has:page.locator(':scope > code').filter({hasText:sql})});
    assert.equal(await businessQuery.count(),1);
    await button(businessQuery,'查看留档结果').click();
    await history.getByRole('cell',{name:'REMOTE',exact:true}).waitFor();
    await history.screenshot({path:path.join(assets,'query.png')});
    await button(history,'← 返回授权列表').click();
    await button(card,'撤销授权').click();await card.getByText('已撤销',{exact:true}).waitFor();
    assert.deepEqual((await call(owner,'list_active_grants',{})).grants,[]);
    assert.equal((await state()).grants.length,1);
    await writeFile(path.join(assets,'verification.json'),JSON.stringify({first:initial,reconnected:recovered,
      filters,connection:'QA',sql,params:[1],approvalCards:1,originalExpiryPreserved:true,desktopMatches:0,
      desktopClaimDenied:true,pendingMatches:0,revokedMatches:0},null,2)+'\n');
  }finally{await desktop.close();await owner.close();}
  await button(panel,'关闭').click();
  console.log('PASS: fresh external process recovered its approved grant, queried QA via pg, one approval card, other credential isolated.');
}
