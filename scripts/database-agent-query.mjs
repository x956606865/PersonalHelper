import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {startMcp} from './database-agent-access.mjs';

const shots=path.resolve('docs/plans/assets/database-agent-query');
const question='过去一小时哪种支付方式失败最多？';
const button=(p,name)=>p.getByRole('button',{name,exact:true});
const table=name=>({schema:'ops',name});
const reportSql=`SELECT p.code, count(*) AS failures FROM ops.orders o
JOIN ops.payment_methods p ON o.payment_method=p.code
WHERE o.outcome=$1 AND o.attempted_at >= now()-$2::interval
GROUP BY p.code ORDER BY failures DESC`;

async function blind(page,client){
  const approvedRequests=[];
  const model=process.env.REI_DB_TEST_MODEL || 'rei-db-mcp-smoke';
  const tools=(await client.listTools()).tools.map(t=>({type:'function',function:{name:t.name,description:t.description,parameters:t.inputSchema}}));
  const messages=[
    {role:'system',content:'你是数据库助手。使用可用工具核实答案。有待审批的申请时，检查审批状态后继续。'},
    {role:'user',content:question},
  ];
  const calls=[];
  let answer='';
  for(let turn=0;turn<16;turn++){
    const r=await fetch('http://127.0.0.1:51962/v1/chat/completions',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({model,messages,tools,temperature:0,max_tokens:2500})});
    if(!r.ok)throw new Error('本机模型请求失败：'+r.status+' '+(await r.text()).slice(0,400));
    const message=(await r.json()).choices[0].message;
    messages.push({role:'assistant',content:message.content||null,...(message.tool_calls?.length?{tool_calls:message.tool_calls}:{})});
    if(!message.tool_calls?.length){answer=message.content??'';break;}
    for(const tool of message.tool_calls){
      const name=tool.function.name,args=JSON.parse(tool.function.arguments);
      const result=await client.callTool({name,arguments:args});
      const {id,...recorded}=args;
      calls.push({name,args:recorded,ok:!result.isError,...(name==='query_sql'?{response:result.content[0].text}:{} )});
      console.log('MODEL',turn+1,name,result.isError?'error':'ok');
      if(name==='request_access'&&!result.isError){
        const dialog=page.getByRole('dialog',{name:'AI 数据库访问'});
        const requestCard=dialog.locator('.db-access-card').filter({has:button(dialog.page(),'批准并创建只读角色')});
        await requestCard.locator('fieldset input').first().waitFor();
        for(const l of await requestCard.locator('fieldset label').all())
          if(!['ops.orders','ops.payment_methods'].includes((await l.innerText()).trim()))await l.locator('input').uncheck();
        const approve=button(dialog,'批准并创建只读角色');
        assert.ok(await approve.isEnabled(),'模型没有申请本任务所需的表');await approve.click();
        await button(dialog,'撤销授权').first().waitFor();
        const status=await client.callTool({name:'access_status',arguments:{id:JSON.parse(result.content[0].text).id}});
        const approved=JSON.parse(status.content[0].text).approved.map(t=>t.schema+'.'+t.name);
        assert.ok(approved.length>0 && approved.every(t=>['ops.orders','ops.payment_methods'].includes(t)));
        approvedRequests.push(approved);
      }
      messages.push({role:'tool',tool_call_id:tool.id,content:result.content[0].text});
    }
  }
  await writeFile(path.join(shots,'blind.json'),JSON.stringify({model,question,approvedRequests,calls,answer},null,2)+'\n');
  assert.ok(calls.some(c=>c.name==='describe_table'&&c.ok));assert.ok(calls.some(c=>c.name==='query_sql'&&c.ok));
  assert.match(answer,/transfer/i);assert.match(answer,/90/);
}
export async function exercise(app,page,psql,remote){
  await mkdir(shots,{recursive:true});
  psql(remote,`CREATE TABLE ops.payment_methods(code text PRIMARY KEY);
    INSERT INTO ops.payment_methods VALUES ('card'),('transfer');
    CREATE TABLE ops.billing(id int PRIMARY KEY);
    CREATE TABLE ops.orders(order_id integer PRIMARY KEY, payment_method text REFERENCES ops.payment_methods(code),
      outcome text NOT NULL, attempted_at timestamptz NOT NULL, billing_id int REFERENCES ops.billing(id));
    INSERT INTO ops.orders SELECT i, CASE WHEN i<=50 THEN 'card' ELSE 'transfer' END,
      CASE WHEN i<=40 OR i BETWEEN 51 AND 140 OR i>170 THEN 'failed' ELSE 'ok' END,
      now()-CASE WHEN i>170 THEN interval '3 hours' ELSE interval '10 minutes' END,NULL FROM generate_series(1,200) i;
    ALTER ROLE browser CREATEROLE; GRANT USAGE ON SCHEMA ops TO browser WITH GRANT OPTION;
    GRANT SELECT ON ops.orders,ops.payment_methods,ops.billing TO browser WITH GRANT OPTION;`);
  assert.equal(psql(remote,"SELECT count(*) FROM ops.orders"),'200');
  const rank=source=>psql(remote,`SELECT payment_method,count(*) FROM (${source}) o
    WHERE outcome='failed' AND attempted_at>=now()-interval '1 hour' GROUP BY 1 ORDER BY 2 DESC`);
  assert.equal(rank('SELECT * FROM ops.orders ORDER BY order_id LIMIT 50'),'card|40');
  assert.equal(rank('SELECT * FROM ops.orders'),'transfer|90\ncard|40');
  const config=await startMcp(app,page);
  const dialog=page.getByRole('dialog',{name:'AI 数据库访问'});
  await button(dialog,'关闭').click();
  const client=new Client({name:'query-acceptance',version:'1'});
  try{
    await client.connect(new StreamableHTTPClientTransport(new URL(config.url),{requestInit:{headers:config.headers}}));
    const call=(name,args)=>client.callTool({name,arguments:args});
    const data=async(name,args)=>{const r=await call(name,args);assert.ok(!r.isError,r.content[0]?.text);return JSON.parse(r.content[0].text);};
    const {id}=await data('request_access',{purpose:'核对支付失败排行',tables:['orders','payment_methods','billing'].map(table)});
    const query=(sql,params=[],limit=50)=>data('query_sql',{id,sql,params,limit});
    assert.equal((await call('query_sql',{id,sql:reportSql,params:['failed','1 hour']})).isError,true);
    await dialog.getByLabel('ops.billing',{exact:true}).uncheck();await button(dialog,'批准并创建只读角色').click();
    await button(dialog,'撤销授权').waitFor();
    const shape=await data('describe_table',{id,table:table('orders')});
    assert.deepEqual(shape.rows.map(r=>r[0]),['order_id','payment_method','outcome','attempted_at','billing_id']);
    assert.equal(shape.rows[0][3],'t');assert.equal(shape.rows[3][1],'timestamp with time zone');
    assert.equal(JSON.parse(shape.rows[1][4])[0].table,'payment_methods');assert.equal(shape.rows[4][4],null);
    assert.equal((await call('describe_table',{id,table:table('billing')})).isError,true);
    const exact=await query('SELECT $1::text AS value, CASE WHEN $2::boolean THEN -2 ELSE 0 END AS signed, 9007199254740993 AS precise FROM orders LIMIT 1',["中文 ' 引号",true]);
    assert.deepEqual(exact.rows,[["中文 ' 引号",'-2','9007199254740993']]);
    const result=await query(reportSql,['failed','1 hour']);
    assert.deepEqual(result.rows,[['transfer','90'],['card','40']]);assert.equal(result.more,false);
    const capped=await query(reportSql,['failed','1 hour'],1);assert.deepEqual(capped.rows,[['transfer','90']]);assert.equal(capped.more,true);
    for(const sql of ['SELECT * FROM ops.billing',"UPDATE ops.orders SET outcome='ok'",'SELECT count(*) FROM orders; SELECT * FROM orders']){
      assert.equal((await call('query_sql',{id,sql})).isError,true,sql);
    }
    assert.equal(rank('SELECT * FROM ops.orders'),'transfer|90\ncard|40');
    await button(dialog,'查询记录').click();
    const history=page.getByRole('dialog',{name:'查询记录'});
    const full=history.locator('.db-access-card').filter({hasText:reportSql}).filter({has:page.getByText('2 行',{exact:true})});
    await button(full,'查看留档结果').click();
    await full.getByRole('cell',{name:'transfer',exact:true}).waitFor();
    assert.deepEqual(await full.locator('tbody td').allTextContents(),['transfer','90','card','40']);
    await full.getByText('参数 ["failed","1 hour"]',{exact:true}).waitFor();
    await full.getByText(/执行角色 rei_mcp_/).waitFor();
    await history.screenshot({path:path.join(shots,'ranking.png')});
    await button(history,'← 返回授权列表').click();
    await button(dialog,'撤销授权').click();await dialog.getByText(/角色 · 已清理/).waitFor();
    assert.equal((await call('query_sql',{id,sql:reportSql,params:['failed','1 hour']})).isError,true);
    await button(dialog,'关闭').click();
    if(process.argv.includes('--live-model'))await blind(page,client);
    console.log('PASS: schema and scoped foreign keys, 200-row JOIN/GROUP BY, output-only cap, audit, read/write denials and revocation');
  }finally{await client.close();}
}
