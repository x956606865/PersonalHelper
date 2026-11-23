import { useTestCredentials } from './ai-smoke-credentials.mjs';
import { blockStreamFixture, verifyBlockControls } from './ai-block-controls-smoke.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { generateKeyPair, exportJWK, SignJWT } from 'jose';
import { _electron } from 'playwright-core';
import electron from 'electron';

const profile = await mkdtemp(path.join(tmpdir(), 'rei-ai-test-'));
const output = path.resolve(process.argv.slice(2).find(arg => !arg.startsWith('--')) ?? '.cache/settings-screenshots');
const packaged = process.argv.includes('--packaged');
await mkdir(output, { recursive: true });
const { privateKey, publicKey } = await generateKeyPair('RS256');
const jwk = { ...await exportJWK(publicKey), kid: 'fixture', alg: 'RS256' };
const clientId = 'oaiapp_fixture';
const issuer = 'https://auth.openai.com';
const scopes = 'openid email profile offline_access resource.invoke chatgpt.tokens.use.direct';
let pending, firstHost, tokenCount = 0, refreshCount = 0, revoked = false;
const blockControls = process.argv.includes('--block-controls');
let blockStream;
if (blockControls) {
  await writeFile(path.join(profile,'navigation.json'),JSON.stringify(['today','terminal']));
  await writeFile(path.join(profile,'.zshrc'),"PROMPT='%1~ %# '\nHISTFILE=/dev/null\n");
}
let customStatus = 200, wrongNonce = false;
const fixture = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://127.0.0.1');
    // Chromium sends an absolute request target to an HTTP proxy. A direct request
    // to this fixture (including one made by Node fetch) would carry only a path.
    if (url.pathname !== '/authorize') assert.match(req.url, /^http:\/\//, 'AI request bypassed the proxy');
    if (['/v1/chat/completions','/api/v1/responses'].includes(url.pathname)) {
      const chat = url.pathname.endsWith('/responses');
      assert.equal(req.headers.authorization, chat ? 'Bearer renewed' : 'Bearer test-only-key');
      let body = '';
      for await (const data of req) body += data;
      const request = JSON.parse(body);
      if (blockStream && chat && body.includes('按项目文件起草')) {
        assert.deepEqual(request.tools.map(t => t.name).filter(name=>!['read_json_field','read_yaml_field','check_shell_script','inspect_listening_port','search_code_pattern','find_project_paths'].includes(name)),['list_directory','search_text','read_file','ask_user','run_command','edit_lines']);
        const results = request.input.filter(item => item.type === 'function_call_output');
        res.writeHead(200, {'Content-Type':'text/event-stream'});
        const send = event => res.write('data: ' + JSON.stringify(event) + '\n\n');
        if (!results.length) {
          // One allowed file and a symlink to a sibling of the trusted directory.
          for (const [i,file] of ['example.txt','outside-link'].entries()) {
            const item = {type:'function_call',id:'fc_' + i,call_id:'call_' + i,name:'read_file',arguments:JSON.stringify({path:file})};
            send({type:'response.output_item.added',output_index:i,item});
            send({type:'response.output_item.done',output_index:i,item});
          }
        } else {
          assert.equal(results.length,2);
          assert.match(JSON.stringify(results[0].output), /fixture-project-command/);
          assert.match(JSON.stringify(results[1].output), /路径超出当前信任目录/);
          send({type:'response.output_item.added',output_index:0,item:{id:'msg',type:'message',content:[]}});
          send({type:'response.output_text.delta',output_index:0,delta:'```zsh\nfixture-project-command\n```'});
        }
        send({type:'response.completed',response:{id:'reply',status:'completed',output:[]}});
        res.end('data: [DONE]\n\n'); return;
      }
      if (blockStream) { blockStream.serve(res,chat,request); return; }
      assert.equal(request.model, chat ? 'demo' : 'private-test-alias');
      assert.equal(request.stream, true);
      assert.match(body, /TS2322/);
      assert.equal(request.tools, undefined);
      assert.equal(request.reasoning_effort, undefined);
      assert.equal(request.reasoning?.effort, undefined);
      res.writeHead(200, {'Content-Type':'text/event-stream'});
      const send = value => res.write('data: ' + JSON.stringify(value) + '\n\n');
      if (chat) {
        send({type:'response.output_item.added',output_index:0,item:{id:'msg',type:'message',content:[]}});
        send({type:'response.output_text.delta',output_index:0,delta:'类型不匹配。'});
      } else send({choices:[{index:0,delta:{content:'类型不匹配。'},finish_reason:null}]});
      const timer = setTimeout(() => {
        if (chat) {
          send({type:'response.output_text.delta',output_index:0,delta:'检查变量 `name` 的声明。'});
          send({type:'response.completed',response:{id:'reply',status:'completed',output:[]}});
        } else send({choices:[{index:0,delta:{content:'检查变量 `name` 的声明。'},finish_reason:'stop'}]});
        res.end('data: [DONE]\n\n');
      }, 700);
      res.on('close', () => clearTimeout(timer));
      return;
    }
    if (url.pathname === '/v1/models') {
      assert.equal(req.headers.authorization, 'Bearer test-only-key');
      res.writeHead(customStatus).end(JSON.stringify({ data: [{ id: 'local-test', reasoning:false }, ...(blockStream ? [{id:'api-reasoner',supported_reasoning_efforts:['low','medium']}] : [])] }));
      return;
    }
    if (url.pathname === '/authorize') {
      pending = new URL(url.searchParams.get('target')).searchParams;
      assert.equal(pending.get('resource'), 'https://api.openai.com/v1');
      assert.equal(pending.get('code_challenge_method'), 'S256');
      assert.equal(pending.get('scope').split(' ').sort().join(' '), scopes.split(' ').sort().join(' '));
      const host = pending.get('ext_agent_host_id');
      assert.match(host, /^urn:uuid:/);
      if (firstHost) assert.equal(host, firstHost);
      firstHost = host;
      const callback = new URL(pending.get('redirect_uri'));
      callback.searchParams.set('code', 'synthetic-code');
      callback.searchParams.set('state', pending.get('state'));
      if (pending.get('client_id') === 'dynamic_agent_client') {
        assert.ok(pending.get('agent_name_hint'));
        callback.searchParams.set('client_id', clientId);
      } else {
        assert.equal(pending.get('client_id'), clientId);
        assert.equal(pending.has('agent_name_hint'), false);
      }
      const wrongState = new URL(callback);
      wrongState.searchParams.set('state', 'another-attempt');
      assert.equal((await fetch(wrongState)).status, 400);
      assert.equal((await fetch(callback)).status, 200);
    } else if (url.pathname.endsWith('/oauth/token')) {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      const grant = new URLSearchParams(raw);
      assert.equal(grant.get('client_id'), clientId);
      if (grant.get('grant_type') === 'refresh_token') {
        assert.equal(grant.get('refresh_token'), 'test-refresh');
        refreshCount++;
        res.end(JSON.stringify({ access_token: 'renewed', refresh_token: 'rotated', token_type: 'Bearer', expires_in: 3600 }));
        return;
      }
      assert.equal(grant.get('redirect_uri'), pending.get('redirect_uri'));
      assert.equal(createHash('sha256').update(grant.get('code_verifier')).digest('base64url'), pending.get('code_challenge'));
      const token = await new SignJWT({ nonce: wrongNonce ? 'different-nonce' : pending.get('nonce'), email: 'demo@example.test' })
        .setProtectedHeader({ alg: 'RS256', kid: jwk.kid }).setIssuer(issuer).setAudience(clientId)
        .setSubject('local-test-user').setExpirationTime('5m').sign(privateKey);
      tokenCount++;
      res.end(JSON.stringify({ access_token: 'test-access', refresh_token: 'test-refresh', id_token: token, scope: scopes, expires_in: 20, token_type: 'Bearer' }));
      return;
    } else if (url.pathname === '/auth/.well-known/jwks.json') {
      res.end(JSON.stringify({ keys: [jwk] })); return;
    } else if (url.pathname === '/api/v1/models') {
      assert.equal(req.headers.authorization, 'Bearer renewed');
      res.end(JSON.stringify({ models: [{ visibility: 'list', slug: 'demo',supported_reasoning_levels:[] }, ...(blockStream ? [{slug:'chat-reasoner',visibility:'list',supported_reasoning_levels:[{effort:'high'},{effort:'ultra'}]}] : [])] })); return;
    } else if (url.pathname.endsWith('/oauth/revoke')) {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      assert.equal(new URLSearchParams(raw).get('token'), 'rotated');
      revoked = true;
    } else { res.writeHead(404).end(); return; }
    res.end();
  } catch (error) { console.error(error); res.writeHead(500).end(); }
});
await new Promise(resolve => fixture.listen(0, '127.0.0.1', resolve));
const base = 'http://127.0.0.1:' + fixture.address().port;
let app;
try {
  const executablePath = packaged ? path.resolve(`out/Rei 工作台-darwin-${process.arch}/Rei 工作台.app/Contents/MacOS/reiPanel`) : electron;
  app = await _electron.launch({ executablePath, ...(blockControls && {env:{...process.env,ZDOTDIR:profile,PI_CODING_AGENT_DIR:profile,CODEX_HOME:path.join(profile,'mock-codex')}}), args: [...(packaged ? [] : ['.']), '--core-user-data=' + profile, ...(process.platform === 'darwin' ? ['--use-mock-keychain'] : [])] });
  await useTestCredentials(app, profile);
  const page = await app.firstWindow();
  // Use this fixture as the HTTP proxy only in the isolated test session.
  await app.evaluate(async ({ net, session, shell }, base) => {
    await session.defaultSession.setProxy({ mode: 'fixed_servers', proxyRules: 'http=' + new URL(base).host, proxyBypassRules: '<-loopback>' });
    const proxyOnlyOrigin = 'http://ai-smoke.invalid';
    const original = net.fetch.bind(net);
    net.fetch = (input, init) => {
      const url = new URL(input);
      if (url.hostname === 'auth.openai.com') return original(proxyOnlyOrigin + '/auth' + url.pathname, init);
      if (url.hostname === 'api.openai.com') return original(proxyOnlyOrigin + '/api' + url.pathname, init);
      return original(input, init);
    };
    shell.openExternal = async url => {
      if (!url.startsWith('https://auth.openai.com/api/accounts/authorize?')) throw new Error('Unexpected external URL');
      await original(base + '/authorize?target=' + encodeURIComponent(url));
    };
  }, base);
  const button = name => page.getByRole('button', { name, exact: true });
  async function verifyGeneration(kind) {
    const probe = page.locator('.ai-generation');
    const answer = probe.locator('.ai-sample-answer');
    await button('用示例日志测试生成').click();
    await page.getByText('生成完成。',{exact:true}).waitFor();
    assert.equal(await answer.locator('code').innerText(), 'name');
    assert.equal(await answer.innerText(), '类型不匹配。检查变量 name 的声明。');
    await probe.screenshot({path:path.join(output,kind+'-sample.png')});
    await button('用示例日志测试生成').click();
    await answer.getByText('类型不匹配。',{exact:true}).waitFor();
    await button('停止生成').click();
    await page.getByText('已停止生成。',{exact:true}).waitFor();
    assert.equal(await answer.textContent(), '类型不匹配。');
  }
  await button('设置').click();
  await page.getByRole('heading', { name: '通用' }).waitFor();
  await button('深色').click();
  assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
  await button('浅色').click();
  await page.screenshot({ path: path.join(output, 'general.png'), animations: 'disabled' });
  for (const [section, item] of [['网络与共享', '局域网网页版'], ['项目环境', 'env 同名变量'], ['日历', '节假日数据'], ['数据来源', '滴答清单导入']]) {
    await page.getByRole('navigation', { name: '设置分类' }).getByRole('button', { name: section, exact: true }).click();
    await page.getByText(item, { exact: true }).waitFor();
  }
  await button('接入滴答清单').click();
  await page.getByRole('dialog').waitFor();
  await button('完成').click();
  await button('AI 服务').click();
  await page.getByLabel('API 基础地址').fill(base + '/v1');
  await page.getByLabel('API 密钥').fill('test-only-key');
  const sampleModels = page.getByRole('combobox',{name:'测试模型',exact:true});
  await sampleModels.fill('local');
  await page.getByRole('listbox',{name:'测试模型候选'}).getByRole('option',{name:'local-test',exact:true}).click();
  await sampleModels.fill('private-test-alias');
  await sampleModels.press('Tab');
  await button('保存服务商').click();
  await page.getByText('已保存服务商。').waitFor();
  await button('测试连接').click();
  await page.getByText('连接成功，可用模型 1 个。').waitFor();
  await page.screenshot({ path: path.join(output, 'ai-services.png'), animations: 'disabled' });
  await verifyGeneration('provider');
  customStatus = 401;
  await button('测试连接').click();
  await page.getByText(/凭据无效或权限不足/).waitFor();
  await button('Continue with ChatGPT').click();
  await button('知道了').click();
  await button('测试账号连接').click();
  await page.getByText('连接成功，可用模型 1 个。').waitFor();
  await verifyGeneration('chat');
  assert.equal(refreshCount, 1);
  if (blockControls) {
    customStatus = 200;
    blockStream = blockStreamFixture();
    await verifyBlockControls(page,profile,output,blockStream);
    const cwd = path.join(profile,'project');
    await mkdir(cwd);
    await writeFile(path.join(cwd,'example.txt'),'fixture-project-command');
    await symlink(path.join(profile,'.zshrc'), path.join(cwd,'outside-link'));
    const result = await page.evaluate(async ({cwd,clientId}) => {
      const dir = (await window.reiPanel.ai.request({kind:'inspectBlockDirectory',cwd})).directory;
      await window.reiPanel.ai.request({kind:'trustBlockDirectory',cwd:dir.cwd});
      return window.reiPanel.ai.request({kind:'draftCommand',cwd:dir.cwd,clientId,model:'chat-reasoner',question:'按项目文件起草',requestId:crypto.randomUUID()});
    },{cwd,clientId});
    assert.deepEqual(result.accessedPaths,['example.txt']);
    console.log('Responses tool round trip and trusted directory boundary passed.');
  } else {
    await page.reload();
    await button('设置').click();
    await button('AI 服务').click();
    await button('退出账号').click();
    await page.getByText('已断开 ChatGPT 连接。').waitFor();
    assert.ok(revoked);
    await button('Continue with ChatGPT').click();
    await page.getByText('已绑定 ChatGPT 账号。').waitFor();
    assert.equal(tokenCount, 2);
    wrongNonce = true;
    await button('重新授权').click();
    await page.getByText('登录身份与本次授权不一致。').waitFor();
    assert.equal(await button('退出账号').count(), 1);
    const stored = await readFile(path.join(profile, 'ai-settings.json'), 'utf8');
    for (const secret of ['test-only-key', 'test-access', 'test-refresh']) assert.ok(!stored.includes(secret));
    await button('移除服务商').click();
    await page.getByText('已移除服务商。').waitFor();
    assert.equal(await page.getByLabel('API 基础地址').inputValue(), '');
    console.log('Settings navigation, proxied provider and ChatGPT requests, OAuth callback, token validation, refresh, sign-out and returning login passed.');
  }
} finally {
  const page = app?.windows().find(w => !w.isClosed() && w.url().includes('/renderer/index.html'));
  const closing = app?.close();
  if (page && blockControls) await page.getByRole('button',{name:'停止并退出',exact:true}).click({timeout:4000}).catch(() => {});
  await closing;
  fixture.close();
  fixture.closeAllConnections();
}
