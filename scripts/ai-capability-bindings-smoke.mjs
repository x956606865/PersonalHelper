import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron } from 'playwright-core';

const profile = await mkdtemp(path.join(tmpdir(), 'rei-capability-bindings-'));
const keysFile = path.join(profile, 'ai-credentials.json');
const existing = {search:{provider:'Tavily',key:'fixture-search'}, provider:{baseUrl:'https://example.invalid/v1',key:'fixture-chat'}};
await writeFile(keysFile, JSON.stringify(existing), {mode:0o600});
const imageModel = 'gpt-image-2.5-flare', geminiModel = 'gemini-nano-banana-2.1', lunaModel = 'gpt-6-luna';
const fixtures = {
  ['https://api.openai.com/v1/models/' + imageModel]: ['Authorization','Bearer fixture-image',{id:imageModel}],
  ['https://api.openai.com/v1/models/' + lunaModel]: ['Authorization','Bearer fixture-luna',{id:lunaModel}],
  ['https://generativelanguage.googleapis.com/v1beta/models/' + geminiModel]: ['x-goog-api-key','fixture-gemini',{name:'models/' + geminiModel}],
  'https://api.typesafe.ai/v1/models': ['Authorization','Bearer fixture-jev',{models:[{name:'jev-latest'}]}],
};
let app, page;
const section = name => page.getByRole('region',{name,exact:true});
const image = () => section('图像生成'), decision = () => section('快速决策');
const button = (scope,name) => scope.getByRole('button',{name,exact:true});
const stored = async () => JSON.parse(await readFile(keysFile,'utf8'));
async function launch() {
  app = await _electron.launch({
    executablePath:path.resolve('out/Rei 工作台-darwin-' + process.arch + '/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data=' + profile,'--use-mock-keychain'],
    env:{...process.env, HOME:profile, CODEX_HOME:profile, ZDOTDIR:profile, PI_CODING_AGENT_DIR:profile},
  });
  await app.evaluate(({net,safeStorage},fixtures) => {
    globalThis.modelChecks = [];
    for (const method of ['encryptString','decryptString','isEncryptionAvailable']) {
      safeStorage[method] = () => { throw new Error('Unexpected keychain access'); };
    }
    net.fetch = async (url,init) => {
      globalThis.modelChecks.push(url);
      const fixture = fixtures[url];
      if (!fixture || (init.method ?? 'GET') !== 'GET') throw new Error('Unexpected request');
      const [header,expected,payload] = fixture;
      if (new Headers(init.headers).get(header) !== expected) return new Response(null,{status:401});
      return Response.json(payload);
    };
  },fixtures);
  page = await app.firstWindow();
  await button(page,'设置').click();
  await button(page,'AI 服务').click();
}
async function save(scope, provider, key, model) {
  await scope.getByRole('combobox').selectOption(provider);
  assert.equal(await scope.getByLabel('模型 ID').inputValue(), model);
  const input = scope.getByLabel('提供商密钥');
  assert.equal(await input.inputValue(),'');
  await input.fill(key);
  await button(scope,'保存绑定').click();
  await scope.getByText(provider + ' · ' + model,{exact:true}).waitFor();
}
async function check(scope,model) {
  await button(scope,'测试连接').click();
  await scope.getByText('连接成功，当前密钥可访问 ' + model + ' 的模型信息。',{exact:true}).waitFor();
}
try {
  await launch();
  await image().getByText('未绑定').waitFor();
  await decision().getByText('未绑定').waitFor();
  await button(image(),'绑定提供商').click();
  await save(image(),'OpenAI','fixture-image',imageModel);
  await button(decision(),'绑定提供商').click();
  await save(decision(),'TypeSafe','fixture-jev','jev-latest');
  assert.equal(await app.evaluate(() => globalThis.modelChecks.length),0);
  await app.close();
  await launch();
  await check(image(),imageModel);
  await check(decision(),'jev-latest');
  const summary = await page.evaluate(() => window.reiPanel.ai.request({kind:'status'}));
  assert.deepEqual(summary.settings.image,{provider:'OpenAI',model:imageModel});
  assert.deepEqual(summary.settings.decision,{provider:'TypeSafe',model:'jev-latest'});
  assert.ok(!JSON.stringify(summary).includes('fixture-'));

  await button(decision(),'管理绑定').click();
  const screenshots = path.resolve('docs/plans/assets/macos-terminal');
  await mkdir(screenshots,{recursive:true});
  await decision().scrollIntoViewIfNeeded();
  await page.screenshot({path:path.join(screenshots,'ai-capability-bindings.png')});
  await save(decision(),'OpenAI','fixture-luna',lunaModel);
  await check(decision(),lunaModel);
  await button(image(),'管理绑定').click();
  await image().getByRole('combobox').selectOption('Google Gemini');
  assert.ok(await button(image(),'保存绑定').isDisabled());
  await button(image(),'取消').click();
  assert.equal((await stored()).image.provider,'OpenAI');
  await button(image(),'管理绑定').click();
  await save(image(),'Google Gemini','fixture-gemini',geminiModel);
  await check(image(),geminiModel);
  assert.deepEqual(new Set(await app.evaluate(() => globalThis.modelChecks)), new Set(Object.keys(fixtures)));
  await button(image(),'管理绑定').click();
  await save(image(),'Google Gemini','fixture-invalid',geminiModel);
  await button(image(),'测试连接').click();
  await image().getByRole('alert').filter({hasText:'凭据无效'}).waitFor();
  await button(image(),'管理绑定').click();
  await save(image(),'Google Gemini','fixture-gemini',geminiModel);
  await button(decision(),'管理绑定').click();
  await button(decision(),'解除绑定').click();
  await decision().getByText('未绑定').waitFor();
  await app.close();
  await launch();
  await decision().getByText('未绑定').waitFor();
  await check(image(),geminiModel);
  await button(image(),'管理绑定').click();
  await button(image(),'解除绑定').click();
  await image().getByText('未绑定').waitFor();
  assert.deepEqual(await stored(),existing);
  assert.equal((await stat(keysFile)).mode & 0o777,0o600);
  console.log('Packaged optional bindings passed: four authenticated model lookups, restart, switch, cancel and independent unbind.');
} catch (error) {
  if (page && !page.isClosed()) console.error(await page.locator('.settings-panel').ariaSnapshot({timeout:2000}).catch(() => 'Settings panel unavailable'));
  throw error;
} finally { await app?.close(); }
