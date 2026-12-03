import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron } from 'playwright-core';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const root = await mkdtemp(path.join(tmpdir(),'rei-group-shared-'));
const clients = [];
let app, page;

async function start() {
  app = await _electron.launch({
    executablePath:path.resolve('out/Rei 工作台-darwin-' + process.arch + '/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data=' + path.join(root,'profile'),'--use-mock-keychain'],
  });
  page = await app.firstWindow();
  await app.evaluate(({clipboard}) => {
    clipboard.writeText = value => { globalThis.testConfig = value; };
  });
}
async function stop() {
  await Promise.allSettled(clients.splice(0).map(client => client.close()));
  if (!app) return;
  const closed = app.waitForEvent('close');
  await app.evaluate(({app})=>app.quit()).catch(()=>{});
  await closed;
  app = undefined;
}
async function project(name,manageApis) {
  const directory = path.join(root,name);
  await mkdir(directory);
  await app.evaluate(({dialog},p)=>{dialog.showOpenDialog=async()=>({canceled:false,filePaths:[p]});},directory);
  return page.evaluate(async ({name,manageApis}) => {
    const api = window.reiPanel, take = result => {if (!result.ok) throw Error(result.error.message); return result.value;};
    const p = take(await api.projects.create({id:crypto.randomUUID(),name,category:'software'}));
    const chosen = take(await api.projectDirectory.choose({projectId:p.id}));
    take(await api.projectDirectory.set({id:p.id,expectedRevision:p.revision,selectionId:chosen.selectionId}));
    const options = {includeDatabase:false,manageApis};
    await api.projectAgent.enable(p.id);
    const preview = await api.projectAgent.preview(p.id,options);
    await api.projectAgent.apply(p.id,options,preview.hash);
    return p.id;
  },{name,manageApis});
}
async function clientFor(id) {
  await page.evaluate(id => window.reiPanel.projectAgent.copyConfig(id),id);
  const config = await app.evaluate(()=>Object.values(JSON.parse(globalThis.testConfig).mcpServers)[0]);
  const client = new Client({name:'shared-knowledge-acceptance',version:'1'});
  await client.connect(new StreamableHTTPClientTransport(new URL(config.url),{requestInit:{headers:config.headers}}));
  clients.push(client);
  return client;
}
const toolNames = async client => (await client.listTools()).tools.map(t=>t.name);
async function call(client,name,args) {
  const reply = await client.callTool({name,arguments:args});
  if (reply.isError) throw Error(name + ' ' + reply.content[0].text);
  return reply.content[0].type === 'image' ? reply.content[0] : JSON.parse(reply.content[0].text);
}
async function setGroup(operation,settings) {
  await page.evaluate(async ({operation,settings}) => {
    const result = await window.reiPanel.projectGroups[operation](settings);
    if (!result.ok) throw Error(result.error.message);
  },{operation,settings});
}
const document = (title,markdown) => ({id:randomUUID(),title,markdown,category:'design',expectedRevision:0});
const definition = (name,route,folderPath,documentIds=[]) => ({id:randomUUID(),name,path:route,method:'GET',purpose:name,folderPath,documentIds});

try {
  await start();
  const backend = await project('订单服务',true), frontend = await project('网页端',false);
  const third = await project('独立工具',true);
  let b = await clientFor(backend), f = await clientFor(frontend);
  const outside = await clientFor(third);
  const sources = 'list_shared_api_sources';
  assert.ok(!(await toolNames(f)).includes(sources));
  assert.ok(!(await toolNames(f)).includes('save_project_api'));
  const privateDoc = document('内部故障','此记录仅限后台开发');
  const linkedDoc = document('订单分页约定','联调应保留游标和排序字段。');
  const frontDoc = document('列表交互','返回时保留滚动位置。');
  await call(b,'save_document',privateDoc);
  await call(b,'save_document',linkedDoc);
  await call(f,'save_document',frontDoc);
  assert.equal((await call(f,'get_document',{id:frontDoc.id})).markdown,frontDoc.markdown);
  await assert.rejects(call(f,'get_document',{id:privateDoc.id}));
  await assert.rejects(call(f,'save_document',{...linkedDoc,expectedRevision:1,markdown:'应被拒绝'}));
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/hp8AAAAASUVORK5CYII=';
  const image = await call(b,'attach_document_image',{id:linkedDoc.id,attachmentId:randomUUID(),expectedRevision:1,fileName:'流程.png',base64:png});
  const allowed = definition('订单列表','/orders',['应用接口','订单'],[linkedDoc.id]);
  const hidden = definition('内部结算','/internal',['内部'],[privateDoc.id]);
  const rootApi = definition('存活检查','/ping',[]);
  for (const endpoint of [allowed,hidden,rootApi]) await call(b,'save_project_api',endpoint);
  const ids = await page.evaluate(async ({backend,id})=>{
    const http = window.reiPanel.httpForProject(backend);
    const old = (await http.list()).find(entry=>entry.id===id);
    await http.save({...old,request:{...old.request,url:'https://private.invalid/orders?key=privateQuery',headers:[['X-Token','privateHeader']]}});
    return Object.fromEntries((await http.listFolders()).map(folder=>[folder.name,folder.id]));
  },{backend,id:allowed.id});
  const grant = {sourceProjectId:backend,consumerProjectId:frontend,folderIds:[ids['应用接口']]};
  const group = {id:randomUUID(),name:'订单',primaryProjectId:backend,projectIds:[backend,frontend],apiShares:[grant]};
  await setGroup('create',group);
  const search = {sourceProjectId:backend}, context = {...search,apiId:allowed.id}, doc = {...context,documentId:linkedDoc.id};
  assert.deepEqual((await call(f,sources,{})).sources,[{sourceProjectId:backend,name:'订单服务'}]);
  assert.ok(!(await toolNames(outside)).includes(sources));
  assert.ok(!(await toolNames(b)).includes(sources));
  assert.equal((await call(f,'search_shared_apis',{...search,limit:1})).total,1);
  assert.equal((await call(f,'search_shared_apis',{...search,query:'结算'})).total,0);
  assert.equal((await call(f,'search_shared_apis',{...search,documentId:privateDoc.id})).total,0);
  const api = await call(f,'get_shared_api',context);
  assert.equal(api.path,'/orders');
  assert.equal(api.documents[0].id,linkedDoc.id);
  assert.doesNotMatch(JSON.stringify(api),/privateQuery|privateHeader|private.invalid/);
  assert.equal((await call(f,'get_shared_api_document',doc)).markdown,linkedDoc.markdown);
  assert.equal((await call(f,'get_shared_api_image',{...doc,attachmentId:image.attachmentId})).data,png);
  for (const apiId of [hidden.id,rootApi.id]) await assert.rejects(call(f,'get_shared_api',{...search,apiId}));
  await assert.rejects(call(f,'search_shared_apis',{sourceProjectId:third}));
  await assert.rejects(call(f,'get_shared_api_document',{...doc,documentId:privateDoc.id}));
  await assert.rejects(call(f,'get_shared_api_image',{...doc,documentId:privateDoc.id,attachmentId:image.attachmentId}));
  await assert.rejects(call(f,'get_shared_api_image',{...doc,attachmentId:randomUUID()}));
  await assert.rejects(call(f,'save_project_api',{...allowed,purpose:'应被拒绝'}));
  assert.equal((await call(b,'get_project_api',{id:allowed.id})).purpose,allowed.purpose);
  const setLinks = async documentIds => {
    const {revision} = await call(b,'get_project_api',{id:allowed.id});
    await call(b,'save_project_api',{...allowed,expectedRevision:revision,documentIds});
  };
  await setLinks([]);
  await assert.rejects(call(f,'get_shared_api_document',doc));
  await assert.rejects(call(f,'get_shared_api_image',{...doc,attachmentId:image.attachmentId}));
  await setLinks([linkedDoc.id]);
  const move = folderId=>page.evaluate(async ({backend,id,folderId})=>window.reiPanel.httpForProject(backend).moveRequest(id,folderId),
    {backend,id:allowed.id,folderId});
  await move(ids['内部']);
  await assert.rejects(call(f,'get_shared_api',context));
  await assert.rejects(call(f,'get_shared_api_document',doc));
  await move(ids['订单']);
  assert.equal((await call(f,'get_shared_api_document',doc)).id,linkedDoc.id);
  await stop();
  await start();
  f = await clientFor(frontend);
  b = await clientFor(backend);
  assert.equal((await call(f,'get_shared_api',context)).name,allowed.name);
  assert.ok(!(await toolNames(f)).includes('save_project_api'));
  await setGroup('update',{...group,apiShares:[{...grant,folderIds:null}]});
  assert.equal((await call(f,'search_shared_apis',search)).total,3);
  await setGroup('update',{...group,apiShares:[]});
  assert.ok(!(await toolNames(f)).includes(sources));
  await assert.rejects(call(f,'get_shared_api',context));
  assert.equal((await call(f,'get_document',{id:frontDoc.id})).id,frontDoc.id);
  assert.equal((await call(b,'get_project_api',{id:allowed.id})).path,'/orders');
  console.log('PASS packaged consumer reads only shared APIs, linked documents and images; scope updates, unlink, folder moves, restart and revocation verified.');
} finally {
  await stop();
  await rm(root,{recursive:true,force:true});
}
