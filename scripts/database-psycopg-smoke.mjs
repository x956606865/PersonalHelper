import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';

const cli=promisify(execFile);
const dir=path.resolve('docs/plans/assets/database-psycopg');
const button=(node,name)=>node.getByRole('button',{name,exact:true});
const op=(page,operation)=>page.evaluate(operation=>window.reiPanel.database.request({kind:'agentAccess',operation}),operation);
const columns=['order_no','status','created_at'];
const secret='private-qa-phone-fixture';
const seed=`CREATE TABLE ops.driver_orders(order_no integer,status text,created_at timestamptz,phone text);
  INSERT INTO ops.driver_orders VALUES
  (42,'待发货','2026-11-26 00:00:00.123456+00','${secret}'),
  (42,'前一天','2026-11-26 00:00:00.123455+00','${secret}'),
  (577481,'已发货','2026-11-27 00:00:00.123455+00','${secret}'),
  (577481,'范围外','2026-11-27 00:00:00.123456+00','${secret}');`;
async function run(uri){
  const {stdout}=await cli(process.env.REI_PSYCOPG_PYTHON??'python3',['scripts/database-psycopg-client.py'],{
    env:{...process.env,DATABASE_URL:uri},timeout:12000});
  return JSON.parse(stdout);
}
export async function exercise(app,page,psql,local,remote,localUri){
  psql(local,seed+' GRANT SELECT(order_no,status,created_at) ON ops.driver_orders TO browser');
  const native=await run(localUri);
  assert.deepEqual(native.orders,[[42,'待发货','2026-11-26T00:00:00.123456+00:00'],[577481,'已发货','2026-11-27T00:00:00.123455+00:00']]);
  assert.equal(native.denial,'42501');
  psql(remote,seed+` ALTER ROLE browser CREATEROLE; GRANT USAGE ON SCHEMA ops TO browser WITH GRANT OPTION;
    GRANT SELECT ON ops.driver_orders TO browser WITH GRANT OPTION`);
  await button(page,'临时只读连接').click();
  const manager=page.getByRole('dialog',{name:'临时只读连接',exact:true});
  await button(manager,'创建临时连接').click();
  const form=page.getByRole('dialog',{name:'创建临时只读连接'});
  await form.getByLabel('用途').fill('核对 QA 订单日期和状态');
  await form.getByLabel('ops.driver_orders',{exact:true}).check();
  await form.getByLabel('ops.driver_orders 的读取范围').selectOption('columns');
  for(const name of columns)await form.getByLabel(name,{exact:true}).check();
  await button(form,'签发只读连接').click();
  await button(manager,'复制只读连接串').click();
  const uri=await app.evaluate(({clipboard})=>clipboard.readText());
  const gateway=await run(uri);
  assert.deepEqual(gateway,native);
  const {grants}=await op(page,{action:'state'});
  assert.equal(grants.length,1);
  assert.deepEqual(grants[0].approved[0].columns,columns);
  const {entries}=await op(page,{action:'history',id:grants[0].id});
  const queries=entries.filter(e=>e.operation==='query');
  const successful=queries.filter(e=>e.outcome==='success').reverse();
  assert.equal(successful.length,2);
  assert.equal(new Set(entries.map(e=>e.session.id)).size,1);
  const archived=[];
  for(const [i,e] of successful.entries()){
    const {result}=await op(page,{action:'result',id:e.id});
    assert.equal(result.rows.length,1);
    const [id,status,timestamp]=result.rows[0];
    assert.deepEqual([Number(id),status,timestamp.replace(' ','T').replace(/\+00$/,'+00:00')],gateway.orders[i]);
    assert.deepEqual(e.params,[id,'2026-11-26 00:00:00.123456+00','2026-11-27 00:00:00.123456+00']);
    archived.push({sql:e.sql.trim(),params:e.params,rows:result.rows});
  }
  assert.ok(entries.some(e=>e.sql.includes('SELECT phone') && e.error && e.rows===0));
  assert.ok(!JSON.stringify([entries,archived,gateway]).includes(secret));
  await button(manager,'查询记录').click();
  const detail=page.getByRole('dialog',{name:'查询记录'});
  const second=detail.getByRole('article').filter({hasText:'查询 #'+successful[1].id+' ·'});
  await button(second,'查看留档结果').click();
  await second.getByRole('cell',{name:'已发货'}).waitFor();
  await page.setViewportSize({width:1280,height:1120});
  await second.evaluate(el=>el.scrollIntoView({block:'center'}));
  await mkdir(dir,{recursive:true});
  await detail.screenshot({path:path.join(dir,'orders.png')});
  await writeFile(path.join(dir,'verification.json'),JSON.stringify({native,gateway,grants:grants.length,sessions:1,archived},null,2)+'\n');
  await button(detail,'关闭').click();
}
