import {focusCheck} from './database-review-focus.mjs';
import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {Client} from 'pg';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {once} from 'node:events';

const dir=path.resolve('docs/plans/assets/database-saved-qa-update');
const button=(scope,name)=>scope.getByRole('button',{name,exact:true});
export async function exercise(app,page,psql,remote,password){
  await mkdir(dir,{recursive:true});
  const admin=sql=>psql(remote,sql);
  admin(`CREATE TABLE ops.orders(id int PRIMARY KEY,status text,phone text,notes text);
    INSERT INTO ops.orders VALUES (42,'待重试','private-qa-42',''),(43,'待重试','private-qa-43','');
    GRANT SELECT(id,status,phone),UPDATE(status,phone) ON ops.orders TO browser;
    ALTER TABLE ops.orders ENABLE ROW LEVEL SECURITY;
    CREATE POLICY qa_orders ON ops.orders FOR ALL TO browser USING(id=42) WITH CHECK(id=42)`);
  assert.equal(admin("SELECT rolsuper OR rolcreaterole FROM pg_roles WHERE rolname='browser'"),'f');
  assert.equal(admin("SELECT has_any_column_privilege('browser','ops.orders','UPDATE WITH GRANT OPTION') OR has_any_column_privilege('browser','ops.orders','SELECT WITH GRANT OPTION') OR has_schema_privilege('browser','ops','USAGE WITH GRANT OPTION')"),'f');
  assert.equal(admin("SELECT has_column_privilege('browser','ops.orders','phone','UPDATE')"),'t');
  const roles=()=>admin('SELECT rolname FROM pg_roles ORDER BY 1');
  const acl=()=>admin("SELECT attname,attacl FROM pg_attribute WHERE attrelid='ops.orders'::regclass ORDER BY attnum");
  const oldRoles=roles(),oldAcl=acl();
  const count=()=>Number(admin("SELECT n_tup_upd FROM pg_stat_user_tables WHERE relid='ops.orders'::regclass"));
  const read='SELECT id,status FROM ops.orders ORDER BY id';
  const sql='UPDATE ops.orders SET status=$1 WHERE id=$2';
  const op=operation=>page.evaluate(operation=>window.reiPanel.database.request({kind:'agentAccess',operation}),operation);
  const direct=spawn('docker',['exec','-i','-e','PGPASSWORD','-e','PGAPPNAME',remote,'psql','-XAtqw','-v','ON_ERROR_STOP=1','-h','127.0.0.1','-U','browser','-d','inventory'],
    {env:{...process.env,PGPASSWORD:password,PGAPPNAME:'值班直连'},stdio:['pipe','pipe','inherit']});
  const done=once(direct,'close');
  const output=createInterface({input:direct.stdout})[Symbol.asyncIterator]();
  async function directQuery(sql){
    direct.stdin.write(sql+';\n');
    const line=await output.next();assert.equal(line.done,false);return line.value;
  }
  let external;
  try{
    const pid=await directQuery('SELECT pg_backend_pid()');
    await button(page,'临时只读连接').click();await button(page,'创建临时连接').click();
    const draft=page.getByRole('dialog',{name:/^创建(?:临时只读|审批更新)连接$/});
    await draft.getByLabel('执行身份').selectOption('saved');
    await draft.getByLabel('用途').fill('QA 订单状态校正');
    await draft.getByText('表写入策略',{exact:true}).click();
    await draft.getByLabel('策略目标表').selectOption({label:'ops.orders'});
    await draft.getByLabel('写入策略').selectOption('confirm');
    const fields=draft.getByRole('group',{name:'ops.orders 的可更新字段'});
    await fields.waitFor();
    assert.deepEqual(await fields.getByRole('checkbox').evaluateAll(nodes=>nodes.map(n=>n.parentElement.textContent)),['status','phone']);
    assert.equal(await button(draft,'签发审批更新连接').isDisabled(),true);
    await fields.getByLabel('status',{exact:true}).check();
    await draft.getByText('表写入策略',{exact:true}).click();
    await focusCheck(page,fields.getByLabel('status',{exact:true}),draft,'field');
    await focusCheck(page,draft.getByLabel('用途'),draft,'manual');
    await draft.screenshot({path:path.join(dir,'scope.png')});
    await button(draft,'签发审批更新连接').click();
    const manager=page.getByRole('dialog',{name:'临时只读连接',exact:true});
    const grantCard=manager.getByRole('article').filter({hasText:'QA 订单状态校正'});
    await button(grantCard,'复制审批更新连接串').click();
    await manager.getByText('已复制审批更新连接串',{exact:true}).waitFor();
    const uri=await app.evaluate(({clipboard})=>clipboard.readText()),url=new URL(uri);
    assert.equal(url.hostname,'127.0.0.1');assert.notEqual(url.username,'browser');assert.notEqual(url.password,password);
    external=new Client({connectionString:uri,application_name:'QA 状态修正脚本'});external.on('error',()=>{});
    await external.connect();assert.deepEqual((await external.query(read)).rows,[{id:42,status:'待重试'}]);
    const ai=page.getByRole('dialog',{name:'AI 数据库访问'}),card=ai.getByRole('article').filter({hasText:'审批单行更新'});
    const running=external.query(sql,['已取消',42]);running.catch(()=>{});
    await button(card,'批准此次更新').waitFor();await card.getByText('"待重试"',{exact:true}).waitFor();
    assert.equal(count(),0);assert.equal(await directQuery(read),'42|待重试');
    await button(ai,'关闭').click();
    const manualReview=manager.getByRole('article').filter({hasText:'审批单行更新'});
    await manualReview.screenshot({path:path.join(dir,'approval.png')});
    await button(manualReview,'批准此次更新').click();
    const result=await running;assert.equal(result.command,'UPDATE');assert.equal(result.rowCount,1);
    assert.deepEqual((await external.query(read)).rows,[{id:42,status:'已取消'}]);
    const deniedSql='UPDATE ops.orders SET phone=$1 WHERE id=$2';
    await assert.rejects(external.query(deniedSql,['未获授权',42]),{code:'42501'});
    const state=await op({action:'state'}),grant=state.grants.find(g=>g.purpose==='QA 订单状态校正');
    assert.equal(state.updates.length,0);assert.equal(grant.account,'browser');assert.equal(grant.role,undefined);
    assert.deepEqual(grant.approved[0].updateColumns,['status']);
    assert.equal(admin('SELECT phone FROM ops.orders WHERE id=42'),'private-qa-42');
    assert.equal(admin('SELECT status FROM ops.orders WHERE id=43'),'待重试');
    const closed=new Promise(resolve=>external.once('end',resolve));await button(grantCard,'撤销授权').click();await closed;
    await grantCard.getByText('已撤销',{exact:true}).waitFor();
    await assert.rejects(external.query(read));
    const newClient=new Client({connectionString:uri,connectionTimeoutMillis:2500});
    try{await assert.rejects(newClient.connect());}finally{await newClient.end();}
    assert.equal(await directQuery('SELECT pg_backend_pid()'),pid);
    assert.equal(await directQuery(read),'42|已取消');
    assert.equal(roles(),oldRoles);assert.equal(acl(),oldAcl);assert.equal(count(),1);
    const {entries}=await op({action:'history',id:grant.id});
    const writes=entries.filter(e=>e.operation==='update'&&e.outcome==='success');
    assert.equal(writes.length,1);assert.equal(writes[0].role,'browser');assert.equal(writes[0].sql,sql);
    assert.ok(entries.some(e=>e.sql===deniedSql&&e.outcome==='blocked'));assert.ok(!JSON.stringify(entries).includes('private-qa-42'));
    await button(grantCard,'查询记录').click();
    const history=page.getByRole('dialog',{name:'查询记录'}),entry=history.getByRole('article').filter({has:page.getByText('已提交',{exact:true})});
    await button(entry,'查看留档结果').click();await entry.getByRole('cell',{name:'已取消',exact:true}).waitFor();
    await entry.screenshot({path:path.join(dir,'audit.png')});await button(history,'关闭').click();
    await writeFile(path.join(dir,'verification.json'),JSON.stringify({account:'browser',superuser:false,createRole:false,grantOptions:false,
      selected:'ops.orders.status',affectedRows:result.rowCount,serverUpdates:count(),denied:'ops.orders.phone',deniedCode:'42501',
      rolesAndColumnGrantsUnchanged:true,directPidBeforeAndAfter:pid,newAndExistingGatewayConnectionsRejected:true},null,2)+'\n');
  }finally{direct.stdin.end();await external?.end();await done;}
  console.log('PASS: saved QA login with column-only ACLs, approved status only, rejected phone, revoked gateway with independent direct session intact.');
}
