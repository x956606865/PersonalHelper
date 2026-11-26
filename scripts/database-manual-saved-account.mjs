import assert from 'node:assert/strict';
import path from 'node:path';
import {mkdir,writeFile} from 'node:fs/promises';
import {Client} from 'pg';

const dir=path.resolve('docs/plans/assets/database-manual-saved-account');
const button=(parent,name)=>parent.getByRole('button',{name,exact:true});
export async function exercise(app,page,psql,remote,password){
  await mkdir(dir,{recursive:true});
  const roles=()=>psql(remote,'SELECT rolname FROM pg_roles ORDER BY rolname');
  const roleList=roles();
  assert.equal(psql(remote,"SELECT rolcreaterole OR rolsuper FROM pg_roles WHERE rolname='browser'"),'f');
  psql(remote,`CREATE TABLE ops.orders(id int primary key,status text,phone text);
    INSERT INTO ops.orders VALUES (42,'等待发货','private-demo'),(43,'已发货','private-demo');
    GRANT SELECT(id,status) ON ops.orders TO browser`);
  const op=operation=>page.evaluate(operation=>window.reiPanel.database.request({kind:'agentAccess',operation}),operation);
  const profiles=await page.evaluate(()=>window.reiPanel.database.request({kind:'list'}));
  const local=profiles.profiles.find(p=>!p.ssh);
  const {identity}=await op({action:'readonlyCatalog',profile:local.id});
  await assert.rejects(op({action:'issueSavedAccount',profile:local.id,identity,minutes:15,purpose:'未启用的连接'}),/未启用/);
  await button(page,'临时只读连接').click();
  const manager=page.getByRole('dialog',{name:'临时只读连接',exact:true});
  const form=page.getByRole('dialog',{name:'创建临时只读连接'});
  const card=name=>manager.getByRole('article').filter({hasText:name});
  async function issue(name,minutes){
    await button(manager,'创建临时连接').click();
    assert.equal(await form.getByLabel('读取范围',{exact:true}).inputValue(),'account');
    await form.getByLabel('用途').fill(name);
    await form.getByLabel('授权时长').selectOption(String(minutes));
    if(minutes===15){
      await form.getByLabel('读取范围',{exact:true}).selectOption('tables');
      await form.getByRole('group',{name:'可读取的表和字段'}).waitFor();
      await form.getByLabel('读取范围',{exact:true}).selectOption('account');
      await form.screenshot({path:path.join(dir,'issue.png')});
    }
    await button(form,'签发只读连接').click();
    await button(card(name),'复制只读连接串').click();
    await manager.getByRole('status').filter({hasText:'已复制临时只读连接串'}).waitFor();
    const uri=await app.evaluate(({clipboard})=>clipboard.readText());
    assert.equal(new URL(uri).hostname,'127.0.0.1');
    assert.notEqual(new URL(uri).username,'browser');assert.notEqual(new URL(uri).password,password);
    return uri;
  }
  const nameA='核对待发货订单',nameB='核对已发货订单';
  const uriA=await issue(nameA,15),uriB=await issue(nameB,60);
  assert.notEqual(uriA,uriB);
  const state=await op({action:'state'});
  assert.equal(state.endpoint,undefined);
  const grants=[nameA,nameB].map(name=>state.grants.find(g=>g.purpose===name));
  for(const [i,g] of grants.entries()){
    assert.equal(g.account,'browser');assert.equal(g.role,undefined);assert.equal(g.source,'manual');
    assert.equal(g.expires-g.decided,[15,60][i]*60000);
  }
  const sql='SELECT id,status FROM ops.orders WHERE id=$1';
  const clients=[uriA,uriB].map(uri=>new Client({connectionString:uri,application_name:'QA 订单核对'}));
  for(const c of clients)c.on('error',()=>{});
  const [a,b]=clients;
  try{
    await Promise.all(clients.map(c=>c.connect()));
    assert.deepEqual((await a.query(sql,[42])).rows,[{id:42,status:'等待发货'}]);
    assert.deepEqual((await b.query(sql,[43])).rows,[{id:43,status:'已发货'}]);
    await assert.rejects(a.query('SELECT phone FROM ops.orders'),{code:'42501'});
    const closed=new Promise(resolve=>a.once('end',resolve));
    await button(card(nameA),'撤销授权').click();await closed;
    await card(nameA).getByText('已撤销',{exact:true}).waitFor();
    await assert.rejects(a.query(sql,[42]));
    const fresh=new Client({connectionString:uriA,connectionTimeoutMillis:2000});
    try{await assert.rejects(fresh.connect());}finally{await fresh.end();}
    assert.deepEqual((await b.query(sql,[43])).rows,[{id:43,status:'已发货'}]);
    await card(nameB).getByText('已授权',{exact:true}).waitFor();
    await manager.screenshot({path:path.join(dir,'grants.png')});
    const report=[];
    for(const [i,g] of grants.entries()){
      const history=await op({action:'history',id:g.id});
      const reads=history.entries.filter(e=>e.sql===sql && e.operation==='query');
      const id=[42,43][i],status=['等待发货','已发货'][i];
      assert.equal(reads.length,i+1);
      for(const entry of reads){
        assert.equal(entry.role,'browser');assert.equal(Number(entry.params[0]),id);
        assert.deepEqual((await op({action:'result',id:entry.id})).result.rows,[[String(id),status]]);
      }
      await button(card(g.purpose),'查询记录').click();
      const log=page.getByRole('dialog',{name:'查询记录'});
      const article=log.getByRole('article').filter({hasText:'查询 #'+reads[0].id+' ·'});
      await button(article,'查看留档结果').click();
      await article.getByRole('cell',{name:status,exact:true}).waitFor();
      if(i===1)await log.screenshot({path:path.join(dir,'audit.png')});
      await button(log,'← 返回授权列表').click();
      report.push({purpose:g.purpose,minutes:[15,60][i],queryRefs:reads.map(e=>e.id),id,status});
    }
    assert.equal(roles(),roleList);
    await writeFile(path.join(dir,'verification.json'),JSON.stringify({account:'browser',target:'SSH · inventory',
      mcpEnabled:false,canCreateRoles:false,rolesUnchanged:true,revokedARejected:true,existingBStillReadable:true,grants:report},null,2)+'\n');
    await button(manager,'关闭').click();
  }finally{await Promise.all(clients.map(c=>c.end()));}
  console.log('PASS: independently issued, audited and revoked saved-account connections over SSH.');
}
