import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron } from 'playwright-core';

const profile = await mkdtemp(path.join(tmpdir(),'rei-sticker-'));
const shots = path.resolve('docs/plans/assets/pinboard');
await mkdir(shots,{recursive:true});
const brief = '一只蜷成一团打盹的橘猫';
let app, page;
const button = name => page.getByRole('button',{name,exact:true});
async function launch() {
  app = await _electron.launch({
    executablePath:path.resolve('out/Rei 工作台-darwin-' + process.arch + '/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data=' + profile,'--use-mock-keychain'],
    env:{...process.env,HOME:profile,CODEX_HOME:profile,ZDOTDIR:profile,PI_CODING_AGENT_DIR:profile},
  });
  page = await app.firstWindow();
  await button('便利贴墙').click();
}
const request = action => page.evaluate(action => window.reiPanel.ai.request(action),action);
const pins = () => page.evaluate(async () => {
  const board = window.reiPanel.pinboard;
  return (await board.list((await board.walls())[0].id)).filter(pin => pin.photoStyle === 'sticker');
});
async function bind(provider,model) {
  await request({kind:'bindCapability',capability:'image',provider,model,key:'fixture-' + provider});
}
async function generate() {
  await button('生成贴纸').click();
  await page.getByRole('dialog').getByRole('textbox',{name:'贴纸描述'}).fill(brief);
  await button('生成').click();
}
try {
  await launch();
  await button('生成贴纸').click();
  await button('去绑定').click();
  await page.getByRole('region',{name:'图像生成'}).waitFor();
  await button('便利贴墙').click();
  const cat = await readFile('src/renderer/assets/journal/tabby.png','base64');
  const fixtures = await page.evaluate(async cat => {
    const img = new Image();
    img.src='data:image/png;base64,' + cat;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width=canvas.height=768;
    const ctx=canvas.getContext('2d');
    function sample(bg) {
      ctx.clearRect(0,0,768,768);
      if (bg) { ctx.fillStyle=bg; ctx.fillRect(0,0,768,768); }
      ctx.drawImage(img,134,196,500,376);
      if (bg === '#ff00ff') ctx.fillRect(256,352,64,64); // An enclosed opening in the silhouette.
      return canvas.toDataURL().split(',')[1];
    }
    return {alpha:sample(), matte:sample('#ff00ff'), bad:sample('#333333')};
  },cat);
  await app.evaluate(({net},{fixtures,brief}) => {
    globalThis.requests = [];
    net.fetch = async (url,init) => {
      const google = url === 'https://generativelanguage.googleapis.com/v1beta/interactions';
      if (!google && url !== 'https://api.openai.com/v1/images/generations') throw Error('Unexpected URL');
      const body = JSON.parse(init.body);
      const headers = new Headers(init.headers);
      if (!google && (body.quality !== 'low' || body.size !== '1024x1024' || body.n !== 1 || 'extra' in body))
        throw Error('OpenAI sticker must request one low-quality square');
      if (init.method !== 'POST' || (google ? headers.get('x-goog-api-key') !== 'fixture-Google Gemini' : headers.get('authorization') !== 'Bearer fixture-OpenAI')) throw Error('Wrong authentication');
      if (google ? (body.input !== brief || !body.system_instruction.includes('#FF00FF') || body.model !== 'gemini-nano-banana-2.1')
        : (!body.prompt.includes(brief) || !body.prompt.includes('die-cut') || body.background !== 'transparent' || body.model !== 'gpt-image-2.5-flare')) throw Error('Wrong model or brief');
      globalThis.requests.push(body.model);
      if (globalThis.hold) await new Promise((resolve,reject) => {
        globalThis.finishGeneration = resolve;
        init.signal.addEventListener('abort',() => { globalThis.aborted=true; reject(Error('Stopped')); },{once:true});
      });
      const data=globalThis.bad ? fixtures.bad : google ? fixtures.matte : fixtures.alpha;
      return Response.json(google ? {steps:[{type:'model_output',content:[{type:'image',mime_type:'image/png',data}]}]} : {data:[{b64_json:data}]});
    };
  },{fixtures,brief});
  await bind('OpenAI','gpt-image-2.5-flare');
  await button('生成贴纸').click();
  const dialog = page.getByRole('dialog',{name:'生成贴纸'});
  const description = dialog.getByRole('textbox',{name:'贴纸描述'});
  await description.click();
  await description.evaluate(el => {
    globalThis.imeEvents = [];
    for (const type of ['compositionstart','compositionend','blur']) {
      el.addEventListener(type,() => globalThis.imeEvents.push(type));
    }
  });
  const cdp = await page.context().newCDPSession(page);
  for (const text of ['y','yi','yizhi']) {
    await cdp.send('Input.imeSetComposition',{text,selectionStart:text.length,selectionEnd:text.length});
    await page.evaluate(() => new Promise(requestAnimationFrame));
    assert.deepEqual(await page.evaluate(() => globalThis.imeEvents), ['compositionstart'],
      'Pinyin must remain one uninterrupted composition while the prompt updates');
  }
  await description.evaluate(el => el.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',isComposing:true,bubbles:true})));
  assert.ok(await dialog.isVisible());
  await cdp.send('Input.insertText',{text:'一只'});
  assert.equal(await description.inputValue(),'一只');
  const phrase = 'quan cheng yi tuan da dun de ju mao';
  await cdp.send('Input.imeSetComposition',{text:phrase,selectionStart:phrase.length,selectionEnd:phrase.length});
  await cdp.send('Input.insertText',{text:brief.slice(2)});
  assert.equal(await description.inputValue(),brief);
  assert.deepEqual(await page.evaluate(() => globalThis.imeEvents),['compositionstart','compositionend','compositionstart','compositionend']);
  await dialog.screenshot({path:path.join(shots,'sticker-chinese-input.png')});
  await cdp.detach();
  await app.evaluate(() => { globalThis.hold = true; });
  await button('生成').click();
  await button('正在生成').waitFor();
  const clickOutside = () => page.locator('.dialog-backdrop:not(.leaving)').click({position:{x:5,y:5}});
  await clickOutside();
  assert.ok(await dialog.isVisible(), 'Clicking outside must keep the running generation open');
  await page.keyboard.press('Escape');
  assert.ok(await button('正在生成').isVisible());
  await dialog.screenshot({path:path.join(shots,'sticker-generation-after-outside-click.png')});
  await app.evaluate(() => { globalThis.hold = false; globalThis.finishGeneration(); });
  const preview = () => page.getByRole('img',{name:'生成的贴纸预览'});
  await preview().waitFor();
  assert.equal((await pins()).length,0);
  const png = await preview().getAttribute('src');
  await clickOutside();
  await page.keyboard.press('Escape');
  assert.ok(await preview().isVisible(), 'An unsaved preview must survive passive dismissal');
  assert.equal(await preview().getAttribute('src'),png);
  assert.equal(await app.evaluate(() => globalThis.requests.length),1);
  await page.screenshot({path:path.join(shots,'generated-sticker-preview.png')});
  await dialog.screenshot({path:path.join(shots,'save-generated-sticker.png')});
  await button('保存到贴纸库').click();
  await button('已保存到贴纸库').waitFor();
  assert.equal((await pins()).length,0);
  assert.deepEqual(await page.evaluate(() => window.reiPanel.pinboard.cutouts()),[png]);
  await button('贴到墙上').click();
  await page.getByRole('dialog').waitFor({state:'hidden'});
  assert.deepEqual((await pins()).map(p => p.preview),[png]);
  await page.locator('.leaving').first().waitFor({state:'detached'});
  await page.screenshot({path:path.join(shots,'generated-sticker-wall.png')});

  await bind('Google Gemini','gemini-nano-banana-2.1');
  await app.evaluate(() => { globalThis.bad=true; });
  await generate();
  await page.getByRole('alert').filter({hasText:'背景不够干净'}).waitFor();
  assert.equal((await pins()).length,1);
  await app.evaluate(() => { globalThis.bad=false; });
  await button('生成').click();
  await preview().waitFor();
  const dimensions = await preview().evaluate(img => {
    const c=document.createElement('canvas');
    c.width=img.naturalWidth; c.height=img.naturalHeight;
    const ctx=c.getContext('2d'); ctx.drawImage(img,0,0);
    return {w:c.width,h:c.height,corner:ctx.getImageData(0,0,1,1).data[3],
      center:ctx.getImageData(c.width/2,c.height/2,1,1).data[3],hole:ctx.getImageData(c.width*0.31,c.height/2,1,1).data[3]};
  });
  assert.ok(dimensions.w < 360 && dimensions.h < 270 && dimensions.w > 300);
  assert.equal(dimensions.corner,0); assert.equal(dimensions.hole,0); assert.equal(dimensions.center,255);
  await button('取消').click();
  await app.evaluate(() => { globalThis.hold=true; });
  await generate();
  await button('停止并关闭').click();
  await page.getByRole('dialog').waitFor({state:'hidden'});
  assert.equal(await app.evaluate(() => globalThis.aborted),true);
  assert.equal(await app.evaluate(() => globalThis.requests.length),4);
  await button('生成贴纸').click();
  await description.waitFor();
  assert.ok(await description.evaluate(el => document.activeElement === el));
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  assert.ok(await button('生成贴纸').evaluate(el => document.activeElement === el));
  const baseUrl = 'https://api.inferera.com/v1';
  const gemini = 'gemini-3-pro-image', gpt = 'gpt-image-2.6-flare';
  await app.evaluate(({net},{gemini,gpt,fixtures,brief}) => {
    const origin = 'https://api.inferera.com';
    const contentUrl = 'https://aihubmix.com/ai/v1/images/task_demo/content/result_demo';
    net.fetch = async (url,init) => {
      const headers = new Headers(init.headers);
      if (url === origin + '/api/v1/models?type=image_generation' && !headers.has('authorization'))
        return Response.json({data:[gemini,gpt,'qwen-image','doubao-seedream-5-5'].map(model_id=>({model_id}))});
      if (url === origin + '/gemini/v1beta/models/' + gemini + ':generateContent' && headers.get('x-goog-api-key') === 'fixture-hub') {
        const body = JSON.parse(init.body);
        if (!body.contents[0].parts[0].text.includes(brief) || 'prompt' in body || !body.generationConfig.responseModalities.includes('IMAGE'))
          throw Error('Wrong Gemini request');
        return Response.json({candidates:[{content:{parts:[{text:'Done'},{inlineData:{mimeType:'image/png',data:fixtures.matte}}]}}]});
      }
      if (headers.get('authorization') !== 'Bearer fixture-hub') throw Error('Wrong authentication');
      if (url === origin + '/v1/models') return Response.json({data:[{id:gemini}]});
      if (url === contentUrl) return new Response(Buffer.from(fixtures.matte,'base64'),{headers:{'Content-Type':'image/png'}});
      if (url === origin + '/ai/v1/images/generations') {
        const body = JSON.parse(init.body);
        if (body.extra?.quality !== 'low' || body.size !== '1024x1024' || body.n !== 1 || 'quality' in body)
          throw Error('AiHubMix sticker must request one low-quality square using extra.quality');
        if (body.model !== gpt || !body.prompt.includes(brief)) throw Error('Wrong media request');
        return Response.json({status:'completed',output:[{content_url:contentUrl}],error:null});
      }
      throw Error('Unexpected AiHubMix request');
    };
  },{gemini,gpt,fixtures,brief});
  const hub = {capability:'image',provider:'OpenAI 兼容',key:'fixture-hub',baseUrl};
  const catalog = await request({kind:'listCapabilityModels',...hub});
  assert.deepEqual(catalog.imageModels,[gemini,gpt,'qwen-image','doubao-seedream-5-5']);
  assert.deepEqual(new Set(catalog.models),new Set(catalog.imageModels));
  for (const model of [gemini,gpt]) {
    await request({kind:'bindCapability',...hub,model});
    assert.ok((await request({kind:'testCapability',capability:'image'})).message.includes(model));
    await generate();
    await preview().or(dialog.getByRole('alert')).waitFor();
    assert.ok(await preview().isVisible(),await dialog.innerText());
    await button('取消').click();
    await dialog.waitFor({state:'hidden'});
  }
  await app.close();
  await launch();
  assert.deepEqual((await pins()).map(p => p.preview),[png]);
  await page.locator('[data-pin-id]').first().click({button:'right'});
  await page.getByRole('menuitem',{name:'保存到贴纸库'}).click();
  await page.getByText('已保存到贴纸库',{exact:true}).waitFor();
  assert.deepEqual(await page.evaluate(() => window.reiPanel.pinboard.cutouts()),[png]);
  await page.locator('.pin-surface').press('Shift+F10');
  await page.getByRole('menuitem',{name:'手账素材'}).click();
  await page.getByRole('menuitem',{name:'手账贴纸'}).click();
  await button('添加收藏贴纸 1').click();
  await page.getByRole('dialog').waitFor({state:'hidden'});
  assert.deepEqual((await pins()).map(pin => pin.preview),[png,png]);
  console.log('Packaged sticker flow passed: binding, both request formats, alpha and matte, rejection, cancellation and persisted preview.');
} finally { await app?.close(); }
