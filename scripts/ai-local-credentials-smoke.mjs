import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { _electron } from 'playwright-core';

const profile = await mkdtemp(path.join(tmpdir(),'rei-local-keys-'));
const settingsFile = path.join(profile,'ai-settings.json');
const keysFile = path.join(profile,'ai-credentials.json');
const modelKey = 'test-model-' + randomUUID(), searchKey = 'test-search-' + randomUUID();
const marker = randomUUID();
const account = {clientId:'fixture',subject:'fixture',credentials:'opaque-old-chat-session'};
const endpoints = [];
const server = createServer(async (req,res) => {
  try {
    const search = req.url === '/search';
    assert.ok(req.headers.authorization === 'Bearer ' + (search ? searchKey : modelKey), 'Wrong credential');
    endpoints.push(req.url);
    if (req.url === '/v1/models') { res.end(JSON.stringify({data:[{id:'fixture-model'}]})); return; }
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    if (search) {
      assert.equal(body.query,'TypeScript TS2322');
      res.end(JSON.stringify({results:[{title:'Test result',url:'https://example.org/docs',content:marker}]}));
      return;
    }
    assert.equal(req.url,'/v1/chat/completions');
    const result = body.messages.find(message => message.role === 'tool');
    if (result) assert.ok(result.content.includes(marker));
    const delta = result ? {content:'测试搜索结果 ' + marker} : {tool_calls:[{index:0,id:'search',type:'function',
      function:{name:'web_search',arguments:JSON.stringify({query:'TypeScript TS2322',containsPrivateData:false})}}]};
    const event = (delta,reason) => 'data: ' + JSON.stringify({choices:[{index:0,delta,finish_reason:reason}]}) + '\n\n';
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    res.end(event(delta,null) + event({},result ? 'stop' : 'tool_calls') + 'data: [DONE]\n\n');
  } catch (error) { console.error(error.message); res.writeHead(500).end(); }
});
server.listen(0,'127.0.0.1');
await once(server,'listening');
const base = 'http://127.0.0.1:' + server.address().port;
let app;
async function launch(legacy = false) {
  app = await _electron.launch({
    executablePath:path.resolve(`out/Rei 工作台-darwin-${process.arch}/Rei 工作台.app/Contents/MacOS/reiPanel`),
    args:['--core-user-data=' + profile], env:{...process.env,CODEX_HOME:profile,PI_CODING_AGENT_DIR:profile},
  });
  await app.evaluate(({app,net,safeStorage},{profile,base,legacy,modelKey,searchKey}) => {
    if (app.getPath('userData') !== profile || app.commandLine.hasSwitch('use-mock-keychain')) throw new Error('Wrong launch profile');
    globalThis.keychainCalls = [];
    // Fail before touching a real keychain if an API-key path ever regresses.
    for (const name of ['isEncryptionAvailable','encryptString','decryptString','isAsyncEncryptionAvailable','encryptStringAsync','decryptStringAsync']) {
      safeStorage[name] = value => {
        globalThis.keychainCalls.push(name);
        if (legacy && name === 'decryptString') {
          if (value.toString() === 'legacy-model') return modelKey;
          if (value.toString() === 'legacy-search') return searchKey;
        }
        throw new Error('Unexpected safeStorage access: ' + name);
      };
    }
    const fetch = net.fetch.bind(net);
    net.fetch = (input,init) => fetch(input === 'https://api.tavily.com/search' ? base + '/search' : input,init);
  },{profile,base,legacy,modelKey,searchKey});
  const page = await app.firstWindow();
  await page.getByRole('button',{name:'设置',exact:true}).waitFor();
  return page;
}
async function quit() {
  await app.close();
  app = undefined;
}
const calls = () => app.evaluate(() => globalThis.keychainCalls);
const read = async file => JSON.parse(await readFile(file,'utf8'));
async function exercise(page) {
  const response = await page.evaluate(async cwd => {
    const ai = window.reiPanel.ai;
    const {directory} = await ai.request({kind:'inspectBlockDirectory',cwd});
    await ai.request({kind:'trustBlockDirectory',cwd:directory.cwd});
    const parts = [], requestId = crypto.randomUUID();
    const off = ai.onText(event => {if (event.requestId === requestId && event.text) parts.push(event.text);});
    try {
      const reply = await ai.request({kind:'draftCommand',requestId,cwd:directory.cwd,question:'查询公开的 TypeScript TS2322 文档'});
      return {message:reply.message, answer:parts.join(''), searches:reply.searches};
    } finally { off(); }
  },profile);
  assert.ok(response.answer.includes(marker), JSON.stringify({message:response.message, chars:response.answer.length,
    errors:response.searches?.map(r => r.error), endpoints}));
}
try {
  const initial = {hostId:'fixture',accounts:[account]};
  await writeFile(settingsFile,JSON.stringify(initial));
  let page = await launch();
  const firstPid = app.process().pid;
  const button = name => page.getByRole('button',{name,exact:true});
  await button('设置').click();
  await button('AI 服务').click();
  await page.getByLabel('API 基础地址').fill(base + '/v1');
  await page.getByLabel('API 密钥',{exact:true}).fill(modelKey);
  await button('保存服务商').click();
  await page.getByText('已保存服务商。').waitFor();
  await page.getByLabel('搜索密钥').fill(searchKey);
  await button('启用搜索').click();
  await page.getByText('已启用 Tavily 搜索。').waitFor();
  assert.deepEqual(await calls(),[]);
  await quit();
  const stored = await read(keysFile);
  assert.ok(stored.provider.key === modelKey && stored.search.key === searchKey);
  assert.equal((await stat(keysFile)).mode & 0o777,0o600);
  assert.deepEqual(await read(settingsFile),initial);

  page = await launch();
  assert.notEqual(app.process().pid,firstPid);
  await exercise(page);
  assert.deepEqual(endpoints,['/v1/models','/v1/chat/completions','/search','/v1/chat/completions']);
  assert.deepEqual(await calls(),[]);
  await page.evaluate(async () => {
    await window.reiPanel.ai.request({kind:'disableSearch'});
    await window.reiPanel.ai.request({kind:'removeProvider'});
  });
  assert.deepEqual(await read(keysFile),{});
  await quit();
  console.log('Packaged restart: both UI-saved keys authenticated over HTTP, mode 0600, zero keychain calls.');

  // Simulate a pre-upgrade profile and exercise lazy migration with synthetic ciphertext.
  await unlink(keysFile);
  await writeFile(settingsFile,JSON.stringify({...initial,
    provider:{baseUrl:base + '/v1',credentials:Buffer.from('legacy-model').toString('base64')},
    search:{provider:'Tavily',credentials:Buffer.from('legacy-search').toString('base64')},
  }));
  page = await launch(true);
  await page.evaluate(() => window.reiPanel.ai.request({kind:'status'}));
  assert.deepEqual(await calls(),[]);
  await exercise(page);
  assert.deepEqual(await calls(),['decryptString','decryptString']);
  assert.deepEqual((await read(settingsFile)).accounts,[account]);
  assert.ok((await read(keysFile)).search.key === searchKey && (await read(keysFile)).provider.key === modelKey);
  assert.ok(!('provider' in await read(settingsFile)) && !('search' in await read(settingsFile)));
  await exercise(page);
  assert.deepEqual(await calls(),['decryptString','decryptString']);
  console.log('Legacy keys migrated once each; saved ChatGPT credentials unchanged.');
} finally {
  if (app) await quit();
  server.closeAllConnections();
  server.close();
}
