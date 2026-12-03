import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { checkRouteChange, requestRoute } from '../src/contracts/project-knowledge-apis';
import { currentDefinition, registerKnowledgeApis, restoreApiVersion, saveVersionedRequest } from '../src/main/project-knowledge-apis';
import { HttpFolders } from '../src/main/http-folders';
import { saveRequest, getSavedRequest } from '../src/main/http-client';

test('editing a runnable request through MCP preserves private request fields and its origin', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'rei-api-definition-'));
  const store = { requests:path.join(root,'requests'), folders:new HttpFolders(path.join(root,'folders.sqlite')) };
  t.after(() => { store.folders.close(); return rm(root,{recursive:true,force:true}); });
  const projectId=randomUUID(), id=randomUUID();
  const old = {id,name:'订单详情',auth:{kind:'bearer',variable:'privateCredential'},
    reference:{document:JSON.stringify({paths:{'/orders':{post:{summary:'按编号读取',description:'可查找被归档的订单。',responses:{}}}},
      servers:[{url:'https://private.invalid'}]}),servers:['https://private.invalid'],security:[]},
    request:{method:'POST',url:'https://private.invalid/orders?auth=privateQuery#privateFragment',
      headers:[['Authorization','privateHeader']],body:'privateBody'},
    examples:[{id:randomUUID(),name:'真实样例',query:'secret=privateDemo',body:'privateExample'}]};
  await saveRequest(store.requests,old);
  const server = new McpServer({name:'test',version:'1'});
  registerKnowledgeApis(server,projectId,{http:{read:async()=>store,write:(_,run)=>run(store),changed:()=>{}},
    getDocument:async()=>{throw new Error('unexpected document access');}});
  const [clientTransport,serverTransport] = InMemoryTransport.createLinkedPair();
  const client = new Client({name:'test-client',version:'1'});
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  t.after(()=>client.close());
  const get = async () => {
    const reply=await client.callTool({name:'get_project_api',arguments:{id}});
    assert.ok(!reply.isError);
    const content=reply.content as {type:'text';text:string}[];
    assert.doesNotMatch(content[0]!.text,/private/);
    return JSON.parse(content[0]!.text) as {revision:string;path:string;purpose:string};
  };
  const save=(input:Record<string,unknown>)=>client.callTool({name:'save_project_api',arguments:input});
  const initial=await get();
  assert.equal(initial.purpose,'按编号读取 — 可查找被归档的订单。');
  const matches=await client.callTool({name:'search_project_apis',arguments:{query:'被归档'}});
  assert.ok(!matches.isError);
  const searchContent=matches.content as {text:string}[];
  assert.deepEqual(JSON.parse(searchContent[0]!.text).items.map((item:{id:string})=>item.id),[id]);
  const change={id,name:old.name,method:'POST',path:'/v2/orders/{id}',folderPath:['交易','订单'],purpose:'订单明细',expectedRevision:initial.revision};
  assert.ok(!(await save(change)).isError);
  const updated=await get();
  assert.equal(updated.path,change.path);
  assert.equal(updated.purpose,change.purpose);
  const actual=await getSavedRequest(store.requests,id);
  assert.ok(actual && actual.kind!=='websocket');
  assert.deepEqual(actual.auth,old.auth);
  assert.deepEqual(actual.examples,old.examples);
  assert.deepEqual(actual.request,{...old.request,url:'https://private.invalid/v2/orders/{id}?auth=privateQuery#privateFragment'});
  const retry=await save(change);
  assert.ok(!retry.isError);
  const retryContent=retry.content as {text:string}[];
  assert.deepEqual(JSON.parse(retryContent[0]!.text),{id,revision:(await get()).revision,changed:false});
  const current = {...change,expectedRevision:(await get()).revision};
  assert.equal((await save({...change,purpose:'stale'})).isError,true);
  for(const address of ['https://elsewhere.invalid/','//elsewhere.invalid','/bad?token=zzz','/v2/{{privateCredential}}']) {
    assert.equal((await save({...current,path:address})).isError,true);
  }
  const folder=store.folders.create(null,'另一个服务');
  store.folders.update(folder.id,{baseUrlVariable:'otherService'});
  assert.equal((await save({...current,folderPath:[folder.name]})).isError,true);
  assert.equal((await save({...current,method:'GET'})).isError,true);
  assert.equal((await get()).revision,current.expectedRevision);
  const history=store.folders.versions;
  assert.deepEqual(history.list(id).map(v=>[v.version,v.source]),[[2,'mcp'],[1,'baseline']]);
  assert.deepEqual(history.list(id,2).map(v=>v.version),[1]);
  assert.doesNotMatch(JSON.stringify([history.read(id,1),history.read(id,2)]),/private/i);
  // Changing only private request data must survive a restore without creating an API definition version.
  const privateEdit={...actual,request:{...actual.request,body:'newPrivateBody',headers:[['x-current','newPrivateHeader'] as [string,string]]}};
  await saveVersionedRequest(store,privateEdit,actual,'desktop');
  assert.equal((await currentDefinition(store,id)).currentVersion,2);
  await restoreApiVersion(store,id,1,2,async()=>true);
  assert.deepEqual(history.list(id).map(v=>[v.version,v.source,v.restoredFrom]),[[3,'restore',1],[2,'mcp',null],[1,'baseline',null]]);
  const restored=await getSavedRequest(store.requests,id);
  assert.ok(restored && restored.kind!=='websocket');
  assert.deepEqual(restored.request,{...privateEdit.request,url:old.request.url});
  assert.deepEqual(restored.auth,old.auth);
  assert.deepEqual(history.read(id,3),history.read(id,1));
  assert.notEqual((await get()).revision,initial.revision);
  assert.equal((await save(change)).isError,true);
  await assert.rejects(restoreApiVersion(store,id,2,1,async()=>true),/接口已更新/);
  assert.equal(history.list(id).length,3);
});

test('reconciles interrupted API writes and checks linked documents before restoring', async t=>{
  const root=await mkdtemp(path.join(tmpdir(),'rei-api-version-'));
  const store={requests:path.join(root,'requests'),folders:new HttpFolders(path.join(root,'folders.sqlite'))};
  t.after(()=>{store.folders.close();return rm(root,{recursive:true,force:true});});
  const id=randomUUID(), doc=randomUUID();
  const original={id,name:'用户列表',knowledge:{purpose:'读取用户',constraints:[],examples:[],documentIds:[doc]},
    request:{method:'GET' as const,url:'/users',headers:[],body:''}};
  await saveVersionedRequest(store,original,undefined,'desktop');
  const first=(await currentDefinition(store,id)).current;
  const second={...first,name:'读取账户',documentIds:[]};
  const history=store.folders.versions;
  history.stage(first,second,'mcp');
  assert.equal((await currentDefinition(store,id)).currentVersion,1);
  assert.deepEqual(history.list(id).map(v=>v.source),['desktop']);
  history.stage(first,second,'mcp');
  await saveRequest(store.requests,{...original,name:second.name,knowledge:{...original.knowledge,documentIds:[]}});
  assert.equal((await currentDefinition(store,id)).currentVersion,2);
  assert.deepEqual(history.list(id).map(v=>v.source),['mcp','desktop']);
  await assert.rejects(restoreApiVersion(store,id,1,2,async candidate=>{assert.equal(candidate,doc);return false;}),/关联文档已删除/);
  assert.equal((await currentDefinition(store,id)).currentVersion,2);
});

test('saving a stale editor draft cannot restore an API route until its change is acknowledged', () => {
  const baseline=requestRoute({method:'POST',url:'https://private.invalid/orders?old=1'});
  const edited=requestRoute({method:'POST',url:'https://private.invalid/orders?user-edit=1'});
  const saved=requestRoute({method:'PUT',url:'https://private.invalid/v2/orders'});
  assert.throws(()=>checkRouteChange(baseline,saved,edited),/路由有变化/);
  assert.doesNotThrow(()=>checkRouteChange(baseline,saved,saved));
  assert.doesNotThrow(()=>checkRouteChange(saved,saved,edited));
});
