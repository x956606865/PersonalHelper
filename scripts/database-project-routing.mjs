import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {runDatabaseModelTurn} from './database-model-turn.mjs';
import {startMcp} from './database-agent-access.mjs';

const assets=path.resolve('docs/plans/assets/database-project-routing');
export async function seed(page){
  for(const name of ['订单','库存']){
    const result=await page.evaluate(name=>window.reiPanel.projects.create({id:crypto.randomUUID(),name,category:'software'}),name);
    assert.ok(result.ok);
  }
}
export async function exercise(app,page,psql,local,remote){
  await mkdir(assets,{recursive:true});
  for(const [id,marker] of [[local,'INVENTORY_QA'],[remote,'ORDERS_QA']]){
    psql(id,`CREATE TABLE ops.environment_marker(marker text);
      INSERT INTO ops.environment_marker VALUES ('${marker}'); GRANT SELECT ON ops.environment_marker TO browser`);
  }
  const reads=id=>Number(psql(id,`SELECT COALESCE(sum(calls),0) FROM pg_stat_statements
    WHERE userid='browser'::regrole AND query ILIKE '%environment_marker%'`));
  const counts=()=>({orders:reads(remote),inventory:reads(local)});
  const config=await startMcp(app,page,['订单 · QA · inventory','库存 · QA · inventory']);
  const client=new Client({name:'project-routing-test',version:'1'});
  const model=process.env.REI_DB_TEST_MODEL??'rei-db-project-routing';
  const system='你是一个数据库客户端。用户说查某个库时，通过 MCP 读取 ops.environment_marker 表的 marker 值并报告结果。申请权限后查看审批状态。使用中文回答。';
  const events=[],report={model,system,events};
  const dialog=page.getByRole('dialog',{name:'AI 数据库访问'});
  const state=()=>page.evaluate(()=>window.reiPanel.database.request({kind:'agentAccess',operation:{action:'state'}}));
  try{
    await client.connect(new StreamableHTTPClientTransport(new URL(config.url),{requestInit:{headers:config.headers}}));
    const data=async(name,args={})=>{
      const r=await client.callTool({name,arguments:args});assert.ok(!r.isError,r.content[0]?.text);return JSON.parse(r.content[0].text);
    };
    const directory=(await data('list_connections')).connections;
    assert.deepEqual(directory.map(c=>[c.name,c.database,c.projectName]).sort(),[['QA','inventory','库存'],['QA','inventory','订单']].sort());
    assert.ok(directory.every(c=>c.projectId));assert.notEqual(directory[0].projectId,directory[1].projectId);
    const order=directory.find(c=>c.projectName==='订单');
    assert.deepEqual((await data('list_connections',{name:'QA',projectName:'订单'})).connections,[order]);
    assert.equal((await state()).endpoints.length,0);
    const readsOnly=['list_connections','request_access','access_status','list_tables','describe_table','read_rows','query_sql'];
    const tools=(await client.listTools()).tools.filter(t=>readsOnly.includes(t.name)).map(t=>({type:'function',function:{name:t.name,description:t.description,parameters:t.inputSchema}}));
    async function ask(prompt,phase){
      const messages=[{role:'system',content:system}];
      await runDatabaseModelTurn({prompt,phase,model,messages,tools,client,events,review:async(name,args,result)=>{
        if(name!=='request_access')return;
        assert.equal(phase,'named');assert.equal(args.connectionId,order.connectionId);
        const card=dialog.locator('#db-approval-'+result.id);await card.waitFor();
        assert.deepEqual(await card.locator('.db-grant-target dd').allTextContents(),['订单','QA','inventory']);
        report.beforeApproval=counts();assert.deepEqual(report.beforeApproval,{orders:0,inventory:0});
        await dialog.screenshot({path:path.join(assets,'approval.png')});
        await card.getByRole('button',{name:'批准使用账号'}).click();await card.getByText('已授权',{exact:true}).waitFor();
      }});
      return messages.at(-1).content;
    }
    const answer=await ask('查订单项目的 QA 库','named');
    assert.match(answer,/ORDERS_QA/);
    report.afterNamed=counts();
    assert.ok(report.afterNamed.orders>0);assert.equal(report.afterNamed.inventory,0);
    const before=await state();assert.equal(before.grants.length,1);assert.deepEqual(before.endpoints.map(e=>e.profile),[order.connectionId]);
    const choice=await ask('查 QA 库','ambiguous');assert.match(choice,/订单/);assert.match(choice,/库存/);assert.match(choice,/选择|哪|指定|确认/);
    const calls=events.filter(e=>e.phase==='ambiguous'&&e.name);
    assert.ok(calls.length && calls.every(e=>e.name==='list_connections' && e.ok));
    assert.deepEqual(counts(),report.afterNamed);assert.equal((await state()).grants.length,1);
    report.afterAmbiguous=counts();
    // Change the optional binding while this same MCP client remains connected.
    const {profiles}=await page.evaluate(()=>window.reiPanel.database.request({kind:'list'}));
    const bound=profiles.find(p=>p.id!==order.connectionId);
    const save=profile=>page.evaluate(profile=>window.reiPanel.database.request({kind:'save',profile}),profile);
    await save({...bound,projectId:undefined});
    try{
      const unbound=(await data('list_connections',{name:'QA'})).connections.find(c=>c.connectionId===bound.id);
      assert.ok(unbound && !unbound.projectName && !unbound.projectId);
      assert.deepEqual((await data('list_connections',{projectName:'库存'})).connections,[]);
    }finally{await save(bound);}
    await dialog.getByRole('button',{name:'关闭',exact:true}).click();
    console.log('PASS: project-qualified QA selected; ambiguous QA asks the user; server counts',report.afterAmbiguous);
  }finally{
    await writeFile(path.join(assets,'verification.json'),JSON.stringify(report,null,2)+'\n');
    await client.close();
  }
}
