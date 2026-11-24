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
const customBase = 'https://images.example.com/api/v1', customModel = 'studio/paper-cut-v2';
const fixtures = {
  'https://api.openai.com/v1/models': ['Authorization',['Bearer fixture-image','Bearer fixture-luna'],{data:[{id:imageModel},{id:lunaModel}]}],
  'https://generativelanguage.googleapis.com/v1beta/models': ['x-goog-api-key','fixture-gemini',{models:[{name:'models/gemini-chat'}],nextPageToken:'next'}],
  'https://generativelanguage.googleapis.com/v1beta/models?pageToken=next': ['x-goog-api-key','fixture-gemini',{models:[{name:'models/' + geminiModel}]}],
  [customBase + '/models']: ['Authorization','Bearer fixture-custom',{data:[
    {id:'studio/ink'}, {id:customModel,architecture:{output_modalities:['image']}},
    {id:'studio/paper-cut-v3',output_modalities:['text','image']}, {id:'flux-1.1-pro'},
    {id:'gpt-image-reader',input_modalities:['image'],output_modalities:['text']},
    ...Array.from({length:200},(_,i) => ({id:'studio/chat-' + i})),
  ]}],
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
      if (![expected].flat().includes(new Headers(init.headers).get(header))) return new Response(null,{status:401});
      return Response.json(payload);
    };
  },fixtures);
  page = await app.firstWindow();
  await button(page,'设置').click();
  await button(page,'AI 服务').click();
}
async function save(scope, provider, key, model) {
  await scope.getByLabel('提供商',{exact:true}).selectOption(provider);
  const input = scope.getByLabel('提供商密钥');
  assert.equal(await input.inputValue(),'');
  await input.fill(key);
  if (key === 'fixture-invalid') {
    await scope.getByRole('status').filter({hasText:'可手动输入'}).waitFor();
    await scope.getByRole('combobox',{name:'模型',exact:true}).fill(model);
    await scope.getByRole('combobox',{name:'模型',exact:true}).press('Enter');
  } else {
    await scope.getByRole('combobox',{name:'模型',exact:true}).click();
    await scope.getByRole('listbox').getByRole('option',{name:model,exact:true}).click();
  }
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
  assert.deepEqual(await app.evaluate(() => globalThis.modelChecks),['https://api.openai.com/v1/models','https://api.typesafe.ai/v1/models']);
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
  await decision().getByRole('combobox',{name:'模型',exact:true}).waitFor();
  await decision().scrollIntoViewIfNeeded();
  await page.screenshot({path:path.join(screenshots,'ai-capability-bindings.png')});
  await save(decision(),'OpenAI','fixture-luna',lunaModel);
  await check(decision(),lunaModel);
  await button(image(),'管理绑定').click();
  await image().getByLabel('提供商',{exact:true}).selectOption('Google Gemini');
  assert.ok(await button(image(),'保存绑定').isDisabled());
  await button(image(),'取消').click();
  assert.equal((await stored()).image.provider,'OpenAI');
  await button(image(),'管理绑定').click();
  await save(image(),'Google Gemini','fixture-gemini',geminiModel);
  await check(image(),geminiModel);
  assert.deepEqual(new Set(await app.evaluate(() => globalThis.modelChecks)), new Set(Object.keys(fixtures).filter(url => url !== customBase + '/models')));
  await button(image(),'管理绑定').click();
  await image().getByLabel('提供商',{exact:true}).selectOption('OpenAI 兼容');
  await image().getByLabel('API 基础地址').fill(customBase + '/');
  await image().getByLabel('提供商密钥').fill('fixture-custom');
  const modelList = () => image().getByRole('combobox',{name:'模型',exact:true});
  await modelList().click();
  const options = () => image().getByRole('listbox').getByRole('option');
  await options().filter({hasText:customModel}).waitFor();
  assert.deepEqual(await options().allTextContents(),[customModel,'studio/paper-cut-v3','flux-1.1-pro']);
  await image().getByLabel('仅显示生图模型').uncheck();
  await modelList().click();
  assert.equal(await options().count(),205);
  await modelList().fill('CHAT-199');
  assert.deepEqual(await options().allTextContents(),['studio/chat-199','使用模型 IDCHAT-199']);
  await modelList().press('Escape');
  await image().getByLabel('仅显示生图模型').check();
  await modelList().fill('studio/private-alias');
  await options().filter({hasText:'使用模型 ID'}).waitFor();
  await modelList().press('Enter');
  await button(image(),'保存绑定').click();
  await image().getByText('OpenAI 兼容 · studio/private-alias',{exact:true}).waitFor();
  await button(image(),'管理绑定').click();
  await modelList().waitFor();
  assert.equal(await modelList().inputValue(),'studio/private-alias');
  await modelList().fill('studio/paper-cut');
  await options().filter({hasText:'使用模型 ID'}).click();
  assert.equal(await modelList().inputValue(),'studio/paper-cut');
  await modelList().fill('CUT paper');
  await options().filter({hasText:customModel}).waitFor();
  assert.deepEqual(await options().allTextContents(),[customModel,'studio/paper-cut-v3','使用模型 IDCUT paper']);
  await modelList().press('ArrowDown');
  await modelList().press('ArrowUp');
  await modelList().press('Enter');
  assert.equal(await modelList().inputValue(),customModel);
  await button(image(),'保存绑定').click();
  await image().getByText('OpenAI 兼容 · ' + customModel,{exact:true}).waitFor();
  await app.close();
  await launch();
  await check(image(),customModel);
  assert.deepEqual(await app.evaluate(() => globalThis.modelChecks),[customBase + '/models']);
  await button(image(),'管理绑定').click();
  assert.equal(await modelList().inputValue(),customModel);
  assert.equal(await image().getByLabel('API 基础地址').inputValue(),customBase);
  assert.equal(await image().getByLabel('提供商密钥').inputValue(),'');
  await modelList().click();
  await options().filter({hasText:customModel}).waitFor();
  await modelList().fill('paper');
  await options().filter({hasText:customModel}).waitFor();
  await image().scrollIntoViewIfNeeded();
  const field = await image().boundingBox();
  const menu = await image().getByRole('listbox').boundingBox();
  const top = Math.min(field.y,menu.y);
  const bottom = Math.max(field.y + field.height,menu.y + menu.height);
  await page.screenshot({path:path.join(screenshots,'custom-image-provider.png'),
    clip:{x:field.x-8,y:top,width:field.width+16,height:bottom-top+4}});
  await modelList().press('Escape');
  await image().getByLabel('API 基础地址').fill('https://different.example.com/v1');
  assert.ok(await button(image(),'保存绑定').isDisabled());
  await button(image(),'取消').click();

  const cat = await readFile('src/renderer/assets/journal/tabby.png','base64');
  const png = await page.evaluate(async cat => {
    const image = new Image();
    image.src = 'data:image/png;base64,' + cat;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 400;
    canvas.getContext('2d').drawImage(image,35,75);
    return canvas.toDataURL().split(',')[1];
  },cat);
  await app.evaluate(({net},{customBase,customModel,png}) => {
    const imageUrl = new URL('/sticker.png',customBase).href;
    let generations = 0;
    let rejected = false;
    net.fetch = async (url, init) => {
      const auth = new Headers(init.headers).get('Authorization');
      if (url === imageUrl && !auth) return new Response(Buffer.from(png,'base64'));
      if (url !== customBase + '/images/generations' || init.method !== 'POST' || auth !== 'Bearer fixture-custom')
        throw Error('Unexpected image request');
      const body = JSON.parse(init.body);
      if (body.model !== customModel || !body.prompt.includes('橘猫') || 'background' in body || 'output_format' in body)
        throw Error('Unexpected image parameters');
      if (!rejected) {
        rejected = true;
        return Response.json({error:{code:'invalid_image_request',message:'Invalid image parameter (tid: req_example_400)'}},{status:400});
      }
      return Response.json({data:[generations++ === 0 ? {url:imageUrl} : {b64_json:png}]});
    };
  },{customBase,customModel,png});
  await button(page,'便利贴墙').click();
  for (let run=0; run<2; run++) {
    await button(page,'生成贴纸').click();
    const dialog = page.getByRole('dialog');
    await dialog.getByLabel('贴纸描述').fill('橘猫');
    await button(dialog,'生成').click();
    if (run === 0) {
      const error = dialog.getByRole('alert');
      await error.waitFor();
      assert.equal(await error.innerText(),'生图服务返回 HTTP 400\ncode: invalid_image_request\nmessage: Invalid image parameter (tid: req_example_400)\ntid: req_example_400');
      assert.equal(await error.evaluate(el => getComputedStyle(el).userSelect),'text');
      await dialog.screenshot({path:path.resolve('docs/plans/assets/pinboard/sticker-provider-error.png')});
      await button(dialog,'生成').click();
    }
    const preview = dialog.getByRole('img',{name:'生成的贴纸预览'});
    await preview.or(dialog.getByRole('alert')).waitFor();
    assert.ok(await preview.isVisible(),await dialog.textContent());
    await button(dialog,'取消').click();
    await dialog.waitFor({state:'hidden'});
  }
  await app.close();
  await launch();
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
  console.log('Packaged optional bindings passed: official and custom model lookups, restart, custom image generation (URL and base64), switch, cancel and independent unbind.');
} catch (error) {
  if (page && !page.isClosed()) console.error(await page.locator('.settings-panel').ariaSnapshot({timeout:2000}).catch(() => 'Settings panel unavailable'));
  throw error;
} finally { await app?.close(); }
