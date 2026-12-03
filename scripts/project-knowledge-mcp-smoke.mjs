import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { _electron } from 'playwright-core';

const profile = await mkdtemp(path.join(tmpdir(), 'rei-project-knowledge-'));
const shots = path.resolve(process.env.REI_TEST_SCREENSHOTS ?? 'docs/plans/assets/project-knowledge-mcp');
const clients = [];
let app, page;
async function launch() {
  app = await _electron.launch({
    executablePath: path.resolve('out/Rei 工作台-darwin-' + process.arch + '/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args: ['--core-user-data=' + profile, '--use-mock-keychain'],
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  await (await app.browserWindow(page)).evaluate(w => w.setContentSize(1400, 940));
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await app.evaluate(({ clipboard }) => { clipboard.writeText = text => { globalThis.testProjectConfig = text; }; });
}
async function quit() {
  if (!app) return;
  const closed = app.waitForEvent('close');
  await app.evaluate(({ app }) => app.quit()).catch(() => {});
  await closed;
  app = undefined;
}
async function config(id) {
  await page.evaluate(async id => {
    const api = window.reiPanel.projectAgent;
    await api.enable(id);
    await api.copyConfig(id);
  }, id);
  return app.evaluate(() => Object.values(JSON.parse(globalThis.testProjectConfig).mcpServers)[0]);
}
async function connect(config) {
  const client = new Client({ name: 'acceptance', version: '1.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(config.url), { requestInit: { headers: config.headers } }));
  clients.push(client);
  return client;
}
async function call(client, name, args, fails = false) {
  const result = await client.callTool({ name, arguments: args });
  assert.equal(Boolean(result.isError), fails, name + (result.isError ? ': ' + result.content[0].text : ''));
  if (!fails) return JSON.parse(result.content[0].text);
}
async function shot(name) {
  await page.mouse.move(12, 20);
  await page.screenshot({ path: path.join(shots, name + '.png'), animations: 'disabled' });
}
const button = name => page.getByRole('button', {name, exact: true});
try {
  await mkdir(shots, { recursive: true });
  await writeFile(path.join(profile, 'navigation.json'), JSON.stringify(['projects','http']));
  await launch();
  const [alpha,beta] = await page.evaluate(async () => {
    const ids = [];
    for (const name of ['订单工作台','移动客户端']) {
      const result = await window.reiPanel.projects.create({id:crypto.randomUUID(),name,category:'software'});
      if (!result.ok) throw Error(result.error.message);
      ids.push(result.value.id);
    }
    return ids;
  });
  const configA = await config(alpha);
  const a = await connect(configA), b = await connect(await config(beta));
  assert.deepEqual((await a.listTools()).tools.map(t=>t.name).sort(), [
    'search_documents','get_document','save_document','attach_document_image','get_document_image','search_project_apis','get_project_api','save_project_api',
  ].sort());
  const [qaA] = await page.evaluate(async projects => {
    const api = window.reiPanel.database;
    const profiles = [];
    for (const projectId of projects) {
      const id = crypto.randomUUID();
      await api.request({kind:'save',profile:{id,name:'QA',projectId,host:'localhost',port:5432,database:'qa',user:'qa',tls:false}});
      profiles.push(id);
    }
    await api.request({kind:'agentAccess',operation:{action:'start',profiles}});
    await api.request({kind:'agentAccess',operation:{action:'copyConfig'}});
    return profiles;
  }, [alpha,beta]);
  const database = await connect(await app.evaluate(()=>JSON.parse(globalThis.testProjectConfig).mcpServers['rei-database']));
  assert.equal((await call(database,'list_connections',{name:'QA'})).connections.length,2);
  const targets = await call(database,'list_connections',{projectId:alpha,name:'QA'});
  assert.deepEqual(targets.connections.map(c=>c.connectionId),[qaA]);
  await database.close();
  await page.evaluate(()=>window.reiPanel.database.request({kind:'agentAccess',operation:{action:'stop'}}));
  await button('项目').click();
  await page.getByRole('button', { name:/订单工作台/ }).click();
  await page.getByRole('tab', { name:'文档' }).click();
  const docs = [
    ['requirement','订单列表分页需求','运营人员需要逐页查看订单，并在返回时保留当前位置。'],
    ['design','订单列表设计','每页显示二十条订单。服务端使用游标分页。'],
    ['api_change','列表游标字段变更','下一页通过 nextCursor 请求；没有更多订单时返回空值。'],
    ['bugfix','重复订单修复记录','同一秒创建的订单偶尔重复。以创建时间和订单 ID 共同排序，覆盖边界翻页用例。'],
    ['diagram','订单翻页时序','客户端请求第一页，服务端返回订单和游标。'],
  ].map(([category,title,markdown])=>({id:randomUUID(),expectedRevision:0,title,markdown,category,module:'订单'}));
  for (const doc of docs) await call(a,'save_document',doc);
  const bug = docs[3], endpoint = {id:randomUUID(),name:'查询订单列表',method:'GET',path:'/orders',
    folderPath:['交易','订单'],purpose:'分页查询当前用户的订单。',constraints:['同一时间创建的订单按 ID 排序。'],
    examples:['GET /orders?limit=20'],documentIds:[docs[2].id,bug.id]};
  const retry = await call(a,'save_document',bug);
  const updated = await call(a,'save_document',{...bug,expectedRevision:retry.revision,markdown:bug.markdown+' 已验证空页。'});
  assert.ok(updated.revision > retry.revision);
  await call(a,'save_document',{...bug,expectedRevision:retry.revision},true);
  const attachment = await call(a,'attach_document_image',{id:docs[4].id,attachmentId:randomUUID(),expectedRevision:1,fileName:'图例.png',base64:'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/hp8AAAAASUVORK5CYII='});
  const image = await a.callTool({name:'get_document_image',arguments:{id:docs[4].id,attachmentId:attachment.attachmentId}});
  assert.equal(image.content[0].type,'image');
  assert.equal(image.content[0].mimeType,'image/png');
  await call(b,'get_document_image',{id:docs[4].id,attachmentId:attachment.attachmentId},true);
  await call(a,'save_document',{...docs[4],expectedRevision:attachment.revision,markdown:docs[4].markdown+'\n\n'+attachment.markdown});
  const first = await call(a,'search_documents',{limit:2});
  const second = await call(a,'search_documents',{limit:2,cursor:first.nextCursor});
  assert.equal(new Set([...first.items,...second.items].map(d=>d.id)).size,4);
  for (const query of ['重复','共同排序','订单 重复']) {
    const matches = await call(a,'search_documents',{query,module:'订单',category:'bugfix'});
    assert.equal(matches.items[0]?.id,bug.id,query);
    assert.equal(matches.items[0]?.markdown,undefined);
  }
  assert.equal((await call(b,'search_documents',{})).items.length,0);
  await call(b,'get_document',{id:bug.id},true);
  await call(b,'save_document',{...bug,expectedRevision:updated.revision,markdown:'不同项目'},true);
  const repository = path.join(profile,'dual-write-repo');
  const sourcePath = 'ai-wiki/fix/分页.md';
  const sourceFile = path.join(repository,sourcePath);
  await mkdir(path.dirname(sourceFile),{recursive:true});
  await writeFile(sourceFile,'# 分页\r\n与仓库同步的正文');
  await app.evaluate(({dialog},directory)=>{
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:[directory]});
  },repository);
  await page.evaluate(async projectId=>{
    const api=window.reiPanel;
    const current=await api.projects.get({id:projectId});
    const chosen=await api.projectDirectory.choose({projectId});
    const bound=await api.projectDirectory.set({id:projectId,expectedRevision:current.value.revision,selectionId:chosen.value.selectionId});
    if(!bound.ok) throw Error(bound.error.message);
  },alpha);
  const mirror = {sourcePath,title:'分页源文件',markdown:'# 分页\n与仓库同步的正文',category:'bugfix',expectedRevision:0};
  const firstMirror = await call(a,'save_document',mirror);
  assert.equal((await call(a,'get_document',{sourcePath})).id,firstMirror.id);
  assert.equal((await call(a,'save_document',mirror)).revision,firstMirror.revision);
  await writeFile(sourceFile,'只在仓库修订的正文');
  const scan = await page.evaluate(id => window.reiPanel.projectAgent.previewImport(id),alpha);
  const target = scan.rows.find(row=>row.path===sourcePath);
  assert.equal(target.status,'update');
  assert.equal(target.id,firstMirror.id);
  const imported = await page.evaluate(({projectId,entry})=>window.reiPanel.projectAgent.applyImport(projectId,[entry]),
    {projectId:alpha,entry:{path:sourcePath,token:target.token}});
  assert.equal(imported.updated,1);
  assert.equal((await call(a,'get_document',{sourcePath})).markdown,'只在仓库修订的正文');
  await call(a,'save_document',{...mirror,id:bug.id},true);
  await call(b,'get_document',{sourcePath},true);
  const saved = await call(a,'save_project_api',endpoint);
  assert.equal((await call(a,'save_project_api',endpoint)).changed,false);
  const current = await call(a,'get_project_api',{id:endpoint.id});
  assert.deepEqual(current.documents.map(d=>d.id),endpoint.documentIds);
  assert.equal((await call(a,'search_project_apis',{documentId:bug.id})).items[0]?.id,endpoint.id);
  await call(a,'save_project_api',{...endpoint,name:'另一个名称',expectedRevision:'old'},true);
  await call(b,'get_project_api',{id:endpoint.id},true);
  await call(b,'save_project_api',{...endpoint,id:randomUUID()},true);
  assert.equal((await call(b,'search_project_apis',{})).total,0);
  assert.equal(saved.revision,current.revision);
  console.log('Verified eight tools, project scopes, versioned writes, paging, Chinese search and linked history.');
  const search = page.getByLabel('搜索文档',{exact:true});
  await search.fill('共同排序');
  const row = page.getByRole('button',{name:/重复订单修复记录/});
  await row.waitFor();
  await search.fill('');
  const treeNav=page.locator('.doc-tree');
  for(const category of ['图例','Bug 复盘']){
    const branch=treeNav.getByRole('button',{name:new RegExp('^'+category)});
    await branch.waitFor();
    if(await branch.getAttribute('aria-expanded')==='false')await branch.click();
    const module=branch.locator('..').getByRole('button',{name:/^订单\s*\d+$/});
    if(await module.getAttribute('aria-expanded')==='false')await module.click();
  }
  await page.getByRole('button',{name:/订单翻页时序/}).waitFor();
  await shot('documents');
  await row.click();
  await page.locator('.rich-md-reader').getByText(/已验证空页/).waitFor();
  await page.getByText('查询订单列表',{exact:false}).last().waitFor();
  await shot('document-links');
  await button('接口').click();
  await page.getByRole('combobox',{name:'接口所属项目'}).selectOption(alpha);
  const tree = page.locator('main.http-page:visible');
  for (const name of ['交易','订单']) {
    const folder = tree.getByRole('button',{name,exact:true});
    if (await folder.count() && !(await tree.getByRole('button',{name:/GET 查询订单列表/}).isVisible())) await folder.click();
  }
  await tree.getByRole('button',{name:/GET 查询订单列表/}).click();
  const notes = page.getByRole('dialog',{name:'接口知识'}).getByText('重复订单修复记录',{exact:true});
  if (!await notes.isVisible()) await tree.getByRole('button',{name:'接口知识',exact:true}).click();
  await notes.waitFor();
  await shot('api-history');
  await notes.click();
  const linkedDoc = page.getByRole('dialog',{name:bug.title});
  await linkedDoc.locator('.rich-md-reader').getByText(/已验证空页/).waitFor();
  await linkedDoc.getByRole('button',{name:'返回接口知识'}).click();
  await notes.waitFor();
  await page.getByRole('dialog',{name:'接口知识'}).getByRole('button',{name:'关闭'}).click();
  const url = tree.getByLabel('请求 URL');
  await url.fill('/orders?draft=1');
  await call(a,'save_project_api',{...endpoint,expectedRevision:current.revision,path:'/orders/list'});
  const adopt = tree.getByRole('button',{name:'采用最新路由'});
  await adopt.waitFor();
  assert.equal(await url.inputValue(),'/orders?draft=1');
  await tree.getByRole('button',{name:'保存请求',exact:true}).click();
  const saveDialog = page.getByRole('dialog',{name:'保存请求'});
  await saveDialog.getByRole('button',{name:'保存',exact:true}).click();
  await saveDialog.getByText(/请先在请求编辑器中确认/).waitFor();
  await saveDialog.getByRole('button',{name:'取消'}).click();
  await shot('api-route-conflict');
  await adopt.click();
  assert.equal(await url.inputValue(),'/orders/list?draft=1');
  await tree.getByRole('button',{name:'保存请求',exact:true}).click();
  await saveDialog.getByRole('button',{name:'保存',exact:true}).click();
  await saveDialog.waitFor({state:'hidden'});
  assert.equal((await call(a,'get_project_api',{id:endpoint.id})).path,'/orders/list');
  await quit();
  await launch();
  const restored = await connect(configA);
  assert.equal((await call(restored,'get_project_api',{id:endpoint.id})).documents.length,2);
  await page.evaluate(id=>window.reiPanel.projectAgent.disable(id),alpha);
  const revoked = await fetch(configA.url,{method:'POST',headers:configA.headers});
  assert.equal(revoked.status,401);
  console.log('Verified desktop documents and API history, restart and project revocation. Screenshots:',shots);
} catch (error) {
  if (page && !page.isClosed()) await page.screenshot({path:path.resolve('.cache/project-knowledge-failure.png')}).catch(()=>{});
  throw error;
} finally {
  await Promise.allSettled(clients.map(client=>client.close()));
  await quit();
  await rm(profile,{recursive:true,force:true});
}
