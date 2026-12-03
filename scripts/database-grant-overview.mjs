import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {Client as PgClient} from 'pg';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {startMcp} from './database-agent-access.mjs';

const dir=path.resolve('docs/plans/assets/database-grant-overview');
const button=(parent,name)=>parent.getByRole('button',{name,exact:true});
export async function exercise(app,page,psql,local,remote){
  await mkdir(dir,{recursive:true});
  const localName='本机开发库',remoteName='远端预发布库';
  const localPurpose='排查订单来源 · 开发',remotePurpose='排查订单来源 · 预发布';
  const sql='SELECT origin FROM ops."Service checks" WHERE id=1';
  for(const host of [local,remote])psql(host,'ALTER ROLE browser CREATEROLE; GRANT USAGE ON SCHEMA ops TO browser WITH GRANT OPTION; GRANT SELECT ON ops."Service checks" TO browser WITH GRANT OPTION');
  const counts=()=>[local,remote].map(host=>Number(psql(host,"SELECT count(*) FROM pg_roles WHERE rolname LIKE 'rei_mcp_%'")));
  const nav=page.getByRole('navigation',{name:'数据库连接'});
  await button(nav,localName).click();await button(page,'临时只读连接').click();
  const manager=page.getByRole('dialog',{name:'临时只读连接',exact:true});
  await button(manager,'创建临时连接').click();
  const form=page.getByRole('dialog',{name:'创建临时只读连接'});
  await form.getByLabel('用途').fill(localPurpose);
  await form.getByLabel('ops.Service checks',{exact:true}).check();
  await button(form,'签发只读连接').click();
  await button(manager,'复制只读连接串').click();
  const connectionString=await app.evaluate(({clipboard})=>clipboard.readText());
  const client=new PgClient({connectionString});
  try{await client.connect();assert.deepEqual((await client.query(sql)).rows,[{origin:'LOCAL'}]);}finally{await client.end();}
  await button(manager,'撤销授权').click();await manager.getByText(/角色 · 待清理/).waitFor();
  await button(manager,'关闭').click();

  await button(nav,remoteName).click();
  const config=await startMcp(app,page);
  const mcp=new Client({name:'grant-overview-acceptance',version:'1'});
  const ai=page.getByRole('dialog',{name:'AI 数据库访问'});
  let remoteId;
  try{
    await mcp.connect(new StreamableHTTPClientTransport(new URL(config.url),{requestInit:{headers:config.headers}}));
    async function call(name,args){const r=await mcp.callTool({name,arguments:args});assert.ok(!r.isError,r.content[0].text);return JSON.parse(r.content[0].text);}
    const table={schema:'ops',name:'Service checks',columns:['id','origin']};
    const {id}=await call('request_access',{purpose:remotePurpose,tables:[table]});remoteId=id;
    const card=ai.locator('#db-approval-'+id);
    await button(card,'批准任务权限').click();await button(card,'撤销授权').waitFor();
    assert.deepEqual((await call('query_sql',{id,sql})).rows,[['REMOTE']]);
    await button(card,'撤销授权').click();await card.getByText(/角色 · 待清理/).waitFor();
    const other=await call('request_access',{purpose:'临时验证',tables:[table]});
    await button(ai.locator('#db-approval-'+other.id),'拒绝').click();
    await button(ai,'停止 MCP').click();await button(ai,'关闭').click();
  }finally{await mcp.close();}
  await button(nav,localName).click();await button(page,'临时授权总览').click();
  const list=page.getByRole('dialog',{name:'临时授权总览'});
  const table=list.getByRole('table',{name:'全部临时授权'});
  const row=purpose=>table.getByRole('row').filter({hasText:purpose});
  const search=list.getByLabel('搜索用途'),filter=button(list,'待清理');
  await row('临时验证').waitFor();
  assert.equal(await table.locator('tbody tr').count(),3);
  await search.fill('预发布');assert.equal(await table.locator('tbody tr').count(),2);
  await search.fill(remotePurpose);assert.equal(await table.locator('tbody tr').count(),1);
  await row(remotePurpose).getByText('MCP 申请',{exact:true}).waitFor();
  await search.fill('');await filter.click();
  assert.equal(await table.locator('tbody tr').count(),2);
  await row(localPurpose).getByText('手动签发',{exact:true}).waitFor();
  for(const [purpose,name] of [[localPurpose,localName],[remotePurpose,remoteName]]){
    assert.ok((await row(purpose).innerText()).includes(name));
    for(const text of ['inventory','已撤销','待清理'])await row(purpose).getByText(text,{exact:true}).waitFor();
  }
  assert.deepEqual(counts(),[1,1]);await list.screenshot({path:path.join(dir,'pending.png')});
  const detail=page.getByRole('dialog',{name:'授权详情'});
  const back=button(detail,'← 返回授权列表');
  async function checkArchive(expected){
    const query=detail.locator('article').filter({hasText:sql}).filter({has:button(page,'查看留档结果')});
    await button(query,'查看留档结果').click();
    await query.getByRole('cell',{name:expected,exact:true}).waitFor();
  }
  await button(row(remotePurpose),remotePurpose).click();
  await detail.getByText(/获准范围.*id、origin/).waitFor();
  await button(detail,'清理角色').click();
  await detail.getByText(/角色 · 已清理/).waitFor();
  assert.deepEqual(counts(),[1,0]);
  await checkArchive('REMOTE');await detail.screenshot({path:path.join(dir,'remote-archive.png')});
  await back.click();assert.equal(await filter.getAttribute('aria-pressed'),'true');
  assert.equal(await table.locator('tbody tr').count(),1);
  await button(row(localPurpose),localPurpose).click();
  await detail.getByText(/角色 · 待清理/).waitFor();
  await checkArchive('LOCAL');await detail.screenshot({path:path.join(dir,'local-archive.png')});
  await back.click();await filter.click();
  await row(remotePurpose).getByText('已清理',{exact:true}).waitFor();
  await button(list,'关闭').click();
  assert.deepEqual(counts(),[1,0]);
  const evidence={database:'inventory',local:{connection:localName,source:'manual',sql,archived:'LOCAL',roles:1},
    remote:{connection:remoteName,source:'MCP',id:remoteId,sql,archived:'REMOTE',roles:0},beforeCleanup:[1,1],afterCleanup:[1,0]};
  await writeFile(path.join(dir,'verification.json'),JSON.stringify(evidence,null,2)+'\n');
  console.log('PASS: unified grant overview, purpose search, pending-role filter, isolated remote cleanup and both archives.');
}
