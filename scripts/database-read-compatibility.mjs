import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {Pool} from 'pg';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {startMcp} from './database-agent-access.mjs';

const run=promisify(execFile);
const dir=path.resolve('docs/plans/assets/database-read-compatibility');
const button=(p,name)=>p.getByRole('button',{name,exact:true});
const purpose='查询每笔订单最新的发货状态';

function externalClient(uri){
  const url=new URL(uri);
  const env={...process.env,PGHOST:url.hostname,PGPORT:url.port,PGUSER:url.username,PGDATABASE:url.pathname.slice(1),
    PGPASSWORD:url.password,PGSSLMODE:'disable',PGAPPNAME:'psql',LC_ALL:'C'};
  return async (script,tuplesOnly=true)=>{
    const proc=run(process.env.REI_PSQL??'psql',[tuplesOnly?'-XAtqw':'-XAqw','-v','ON_ERROR_STOP=1','-f','-'],{env,timeout:15000});
    proc.child.stdin.on('error',()=>{});
    proc.child.stdin.end(script+'\n');
    const {stdout,stderr}=await proc;
    assert.equal(stderr.trim(),'');
    return stdout.trim();
  };
}
export async function exercise(app,page,psql,remote){
  await mkdir(dir,{recursive:true});
  psql(remote,`CREATE TABLE ops.private_accounts(id text PRIMARY KEY);
    CREATE TABLE ops.orders(order_no int PRIMARY KEY, phone text REFERENCES ops.private_accounts);
    CREATE TABLE ops.shipping_events(order_no int REFERENCES ops.orders, seq int, status text);
    INSERT INTO ops.private_accounts VALUES('fixture-private-value');
    INSERT INTO ops.orders VALUES(41,'fixture-private-value'),(42,NULL),(43,NULL);
    INSERT INTO ops.shipping_events VALUES (41,1,'queued'),(41,2,'shipped'),(42,1,'held'),(42,2,'released');
    ALTER ROLE browser CREATEROLE; GRANT USAGE ON SCHEMA ops TO browser WITH GRANT OPTION;
    GRANT SELECT ON ops.orders,ops.shipping_events,ops.private_accounts TO browser WITH GRANT OPTION`);
  const config=await startMcp(app,page);
  const mcp=new Client({name:'readonly-compatibility',version:'1'});
  const panel=page.getByRole('dialog',{name:'AI 数据库访问'});
  const tool=(name,args)=>mcp.callTool({name,arguments:args});
  async function data(name,args){const reply=await tool(name,args);assert.ok(!reply.isError,reply.content[0].text);return JSON.parse(reply.content[0].text);}
  let pool;
  try{
    await mcp.connect(new StreamableHTTPClientTransport(new URL(config.url),{requestInit:{headers:config.headers}}));
    const table=name=>({schema:'ops',name});
    const {id}=await data('request_access',{purpose,tables:[{...table('orders'),columns:['order_no']},table('shipping_events')]});
    await button(panel,'批准任务权限').click();await button(panel,'撤销授权').waitFor();
    const {uri}=await data('get_readonly_connection',{id});
    const cli=externalClient(uri);
    const listing=await cli('\\dt');
    const names=listing.split('\n').map(line=>line.split('|').slice(0,2).join('.')).sort();
    assert.deepEqual(names,['ops.orders','ops.shipping_events']);
    const [orders,events]=names;
    const descriptions=await cli('\\d '+orders+'\n\\d '+events,false);
    assert.match(descriptions,/order_no\|integer/);assert.match(descriptions,/status\|text/);
    assert.match(descriptions,/FOREIGN KEY \(order_no\) REFERENCES ops.orders\(order_no\)/);
    assert.doesNotMatch(descriptions,/phone|private_accounts|fixture-private/);
    const sql=`WITH ranked AS (
  SELECT order_no, status, row_number() OVER (PARTITION BY order_no ORDER BY seq DESC) AS rn
  FROM ${events}
)
SELECT o.order_no, coalesce(r.status, 'no event') AS latest
FROM ${orders} o LEFT JOIN ranked r ON r.order_no=o.order_no AND r.rn=1
ORDER BY o.order_no`;
    const expected=[['41','shipped'],['42','released'],['43','no event']];
    assert.deepEqual((await cli(sql+';')).split('\n').map(line=>line.split('|')),expected);
    assert.deepEqual((await data('query_sql',{id,sql})).rows,expected);
    assert.deepEqual((await data('list_tables',{id})).tables.map(t=>t.name).sort(),['orders','shipping_events']);
    assert.deepEqual((await data('list_tables',{id,table:table('orders')})).columns,['order_no']);
    assert.ok((await tool('list_tables',{id,table:table('private_accounts')})).isError);
    const shape=await data('describe_table',{id,table:table('orders')});
    assert.deepEqual(shape.rows.map(r=>r[0]),['order_no']);
    const eventShape=await data('describe_table',{id,table:table('shipping_events')});
    assert.equal(JSON.parse(eventShape.rows.find(row=>row[0]==='order_no')[4])[0].column,'order_no');
    pool=new Pool({connectionString:uri,application_name:'订单查询池'});
    const allowed=await pool.query('SELECT table_name,column_name,data_type FROM information_schema.columns WHERE table_schema=$1 ORDER BY table_name, ordinal_position',['ops']);
    assert.deepEqual(allowed.rows.map(r=>r.column_name),['order_no','order_no','seq','status']);
    assert.deepEqual((await pool.query('SELECT table_name FROM information_schema.tables ORDER BY table_name')).rows.map(r=>r.table_name),['orders','shipping_events']);
    const missing=await pool.query(`SELECT o.order_no FROM ${orders} o WHERE NOT EXISTS
      (SELECT 1 FROM (SELECT order_no FROM ${events}) e WHERE e.order_no=o.order_no) ORDER BY o.order_no LIMIT $1 OFFSET 0`,[10]);
    assert.deepEqual(missing.rows,[{order_no:43}]);
    const denials=[];
    for(const denied of [`WITH private_data AS (SELECT phone FROM ${orders}) SELECT * FROM private_data`,
      'SELECT id FROM ops.private_accounts','UPDATE ops.orders SET phone=NULL','SELECT pg_advisory_lock(1)',
      'WITH changed AS (UPDATE ops.orders SET phone=NULL RETURNING order_no) SELECT order_no FROM changed',
      'SELECT order_no FROM ops.orders FOR UPDATE']){
      await assert.rejects(pool.query(denied),err=>{denials.push(err.message);return true;});
      assert.equal((await tool('query_sql',{id,sql:denied})).isError,true);
    }
    assert.match(denials[0],/可读字段：ops.orders（order_no）/);
    assert.equal(psql(remote,'SELECT phone FROM ops.orders WHERE order_no=41'),'fixture-private-value');
    const grant=await data('access_status',{id});
    assert.equal(grant.extensions?.length??0,0);assert.equal(grant.status,'active');
    const operation=op=>page.evaluate(operation=>window.reiPanel.database.request({kind:'agentAccess',operation}),op);
    const state=await operation({action:'state'});assert.equal(state.grants.length,1);
    const {entries}=await operation({action:'history',id});
    const entry=entries.find(e=>e.session?.application==='psql' && e.sql.includes('WITH ranked AS'));
    assert.ok(entry);assert.equal(entry.outcome,'success');
    const archive=await operation({action:'result',id:entry.id});
    assert.deepEqual(archive.result.rows,expected);
    await button(panel,'关闭').click();
    await button(page,'临时授权总览').click();await button(page.getByRole('dialog',{name:'临时授权总览'}),purpose).click();
    const detail=page.getByRole('dialog',{name:'授权详情'});
    await detail.getByLabel('按客户端会话筛选').selectOption(entry.session.id);
    const card=detail.getByRole('article').filter({hasText:'WITH ranked AS'});
    await button(card,'查看留档结果').click();
    await card.getByRole('cell',{name:'no event',exact:true}).waitFor();
    await detail.screenshot({path:path.join(dir,'archived-result.png')});
    await button(detail,'关闭').click();
    await writeFile(path.join(dir,'verification.json'),JSON.stringify({names,descriptions,allowed:allowed.rows,sql,expected,
      psqlArchive:archive.result,missing:missing.rows,denials,initialApprovals:1,additionalApprovals:0},null,2)+'\n');
    console.log('PASS: scoped psql discovery, FK and types, latest status via windowed CTE, subqueries and pagination, MCP parity, denials and per-session audit.');
  }catch(error){
    const sql=await page.evaluate(async()=>{
      const access=operation=>window.reiPanel.database.request({kind:'agentAccess',operation});
      const state=await access({action:'state'});
      const grant=state.grants[0];
      if(grant)return (await access({action:'history',id:grant.id})).entries.slice(0,2).map(e=>({sql:e.sql,error:e.error}));
    });
    console.error(sql);throw error;
  }finally{await pool?.end();await mcp.close();}
}
