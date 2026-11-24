import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { _electron } from 'playwright-core';
import { useTestCredentials } from './ai-smoke-credentials.mjs';

const root = await mkdtemp('/private/tmp/rei-search-');
const profile = path.join(root,'profile');
const output = path.resolve('.cache/terminal-tests/web-search');
for (const dir of [profile,output]) await mkdir(dir,{recursive:true});
await writeFile(path.join(profile,'navigation.json'),JSON.stringify(['today','terminal']));
await writeFile(path.join(root,'.zshrc'),"PROMPT='%1~ %# '\nHISTFILE=/dev/null\n");
await writeFile(path.join(root,'captions.ts'),'export function resolveTrack(track) { return track.internalCaption(); }');
const slow = process.argv.includes('--long');
const app = await _electron.launch({executablePath:path.resolve(`out/Rei 工作台-darwin-${process.arch}/Rei 工作台.app/Contents/MacOS/reiPanel`),
  args:['--core-user-data=' + profile,'--use-mock-keychain'],
  env:{...process.env,ZDOTDIR:root,CODEX_HOME:root,PI_CODING_AGENT_DIR:root}});
try {
  await useTestCredentials(app,profile);
  await app.evaluate(({net,shell},slow) => {
    const state = globalThis.searchFixture = {sent:[], opened:[], turns:[]};
    const original = net.fetch.bind(net);
    shell.openExternal = async url => { state.opened.push(url); };
    net.fetch = async (input,init) => {
      const url = String(input);
      if (url.endsWith('/v1/models')) return Response.json({data:[{id:'fixture',reasoning:false}]});
      if (url.endsWith('/search')) {
        const body = JSON.parse(init.body);
        state.sent.push({url,body,key:new Headers(init.headers).get('Authorization')});
        const source = {title:'TypeScript 编译器选项',url:'https://www.typescriptlang.org/tsconfig/'};
        return Response.json({results:[url.includes('tavily') ? {...source,content:'fixture-evidence'} : {...source,summary:'fixture-evidence',snippet:'short'}]});
      }
      if (url.endsWith('/v1/chat/completions')) {
        const {messages,tools} = JSON.parse(init.body);
        const user = JSON.parse(messages.find(m => m.role === 'user').content);
        const question = messages.filter(m => m.role === 'user').length > 1 ? messages.filter(m => m.role === 'user').at(-1).content : user.description;
        const toolsRun = messages.filter(m => m.role === 'tool');
        const tool = toolsRun.at(-1);
        const enabled = tools.some(t => t.function.name === 'web_search');
        state.turns.push({question,enabled});
        const ffmpeg = question.includes('ffmpeg');
        const privateQuery = question.includes('项目源码');
        let name = 'web_search', args, content = '搜索已关闭';
        if (enabled && (!tool || (ffmpeg && toolsRun.length < 13))) {
          if (question==='按上次提过的方法搜索') {
            args={query:'track.internalCaption() API',containsPrivateData:false};
          } else if (question==='按上一轮的文件名搜索') {
            args={query:'captions.ts troubleshooting',containsPrivateData:false};
          } else if (privateQuery) {
            name = 'read_file'; args = {path:'captions.ts'};
          } else {
            const query = ffmpeg ? ['FFmpeg 自带语音识别 asr 滤镜', 'site:ffmpeg.org ffmpeg-filters whisper', 'ffmpeg whisper model language zh subtitles'][toolsRun.length % 3] : 'TypeScript TS2322';
            args = {query,containsPrivateData:false};
            if (ffmpeg && slow) await new Promise(resolve => setTimeout(resolve,7150));
          }
        } else if (privateQuery && toolsRun.length === 1) {
          if (!tool.content.includes('track.internalCaption()')) throw new Error('Missing project source');
          args = {query:'ffmpeg track.internalCaption()', containsPrivateData:false};
        } else if (enabled) {
          content = privateQuery ? '源码中调用 track.internalCaption()。' : tool.content.includes('fixture-evidence') ? (ffmpeg ? '已完成 FFmpeg 资料查询。' : '已查阅文档。') : tool.content;
        }
        const call = !!args;
        const capped = question === '模拟模型输出上限';
        const delta = capped ? {content:'保留这段回答'} : call ? {tool_calls:[{index:0,id:'call_' + toolsRun.length,type:'function',function:{name,arguments:JSON.stringify(args)}}]} : {content};
        const sse = (delta,reason) => 'data: ' + JSON.stringify({choices:[{index:0,delta,finish_reason:reason}]}) + '\n\n';
        return new Response(sse(delta,null) + sse({},capped ? 'length' : call ? 'tool_calls' : 'stop') + 'data: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}});
      }
      return original(input,init);
    };
  },slow);
  const page = await app.firstWindow();
  page.setDefaultTimeout(12000);
  const button = name => page.getByRole('button',{name,exact:true});
  const request = action => page.evaluate(action => window.reiPanel.ai.request(action),action);
  await request({kind:'saveProvider',baseUrl:'http://localhost/v1',key:''});
  await button('设置').click();
  await button('AI 服务').click();
  await page.getByLabel('搜索密钥').fill('fixture-tavily');
  await button('启用搜索').click();
  await page.getByText('已启用 Tavily 搜索。').waitFor();
  const section = page.locator('section.ai-block').filter({has:page.getByRole('heading',{name:'联网搜索'})});
  await section.screenshot({path:path.join(output,'web-search-settings.png')});
  const state = () => app.evaluate(() => globalThis.searchFixture);
  const {directory} = await request({kind:'inspectBlockDirectory',cwd:root});
  await request({kind:'trustBlockDirectory',cwd:directory.cwd});
  const draft = question => request({kind:'draftCommand',requestId:crypto.randomUUID(),cwd:directory.cwd,question,model:'fixture'});
  assert.equal((await draft('公开查询')).searches[0].sources.length,1);
  await page.getByLabel('搜索服务').selectOption('DeepSeek');
  await page.getByLabel('搜索密钥').fill('fixture-deepseek');
  await button('启用搜索').click();
  await page.getByText('已启用 DeepSeek 搜索。').waitFor();
  await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'终端',exact:true}).click();
  await page.keyboard.press('Meta+t');
  const pane = page.locator('.terminal-pane[data-focused=true]:visible');
  const editor = pane.getByRole('textbox',{name:'命令编辑器'});
  await editor.fill('cd ' + root); await editor.press('Enter');
  await pane.getByRole('group',{name:'cd ' + root,exact:true}).getByLabel('退出 0').waitFor();
  await editor.fill('printf original');
  await pane.getByRole('button',{name:'终端 Agent'}).click();
  const chat = page.getByRole('dialog',{name:'终端 Agent'});
  await chat.getByRole('textbox',{name:'描述你想做什么'}).fill('查一下 TypeScript TS2322 的文档');
  await chat.getByRole('button',{name:'发送'}).click();
  const details = chat.locator('.chat-search');
  await details.locator('summary').click();
  await chat.getByRole('link',{name:'TypeScript 编译器选项'}).click();
  await chat.screenshot({path:path.join(output,'web-search-sources.png')});
  const follow = async question => {
    const input = chat.getByRole('textbox',{name:'追问'});
    await input.fill(question); await input.press('Enter');
  };
  const done = timeout => chat.getByRole('button',{name:'关闭',exact:true}).waitFor({timeout});
  const start = Date.now();
  await follow('搜一下最新版 ffmpeg 自带的语音识别怎么用');
  await chat.getByText('已完成 FFmpeg 资料查询。',{exact:true}).waitFor({timeout:125000});
  const elapsed = Date.now() - start;
  if (slow) assert.ok(elapsed > 90000);
  const publicRequests = (await state()).sent;
  assert.equal(publicRequests.length,15);
  assert.equal(publicRequests[0].url,'https://api.tavily.com/search');
  assert.deepEqual(publicRequests[0].body,{query:'TypeScript TS2322',search_depth:'basic',max_results:5});
  assert.equal(publicRequests[0].key,'Bearer fixture-tavily');
  for (const item of publicRequests.slice(1)) {
    assert.equal(item.url,'https://api.deepseek.com/v1/tools/search');
    assert.equal(item.key,'Bearer fixture-deepseek');
    assert.deepEqual(Object.keys(item.body).sort(),['count','query']);
  }
  const card = chat.getByRole('region',{name:'搜索授权'});
  await follow('用项目源码查一下这个方法');
  await card.waitFor();
  assert.equal(await card.locator('code').innerText(),'ffmpeg track.internalCaption()');
  assert.ok(await card.getByRole('button',{name:'跳过搜索'}).evaluate(el => document.activeElement === el));
  assert.equal((await state()).sent.length,15);
  await chat.screenshot({path:path.join(output,'web-search-approval.png')});
  await card.getByRole('button',{name:'跳过搜索'}).click();
  await done(12000);
  assert.equal((await state()).sent.length,15);
  await follow('本次允许用项目源码查询');
  await card.getByRole('button',{name:'允许这一次'}).click();
  await done(12000);
  assert.deepEqual((await state()).sent.slice(15).map(r=>r.body.query),['ffmpeg track.internalCaption()']);
  await follow('按上一轮的文件名搜索');
  await card.waitFor();
  assert.equal(await card.locator('code').innerText(),'captions.ts troubleshooting');
  assert.equal((await state()).sent.length,16);
  await chat.screenshot({path:path.join(output,'prior-file-search.png')});
  await card.getByRole('button',{name:'跳过搜索'}).click();
  await done(12000);
  assert.equal((await state()).sent.length,16);
  await follow('按上次提过的方法搜索');
  await card.waitFor();
  assert.equal(await card.locator('code').innerText(),'track.internalCaption() API');
  await card.getByRole('button',{name:'跳过搜索'}).click();
  await done(12000);
  assert.equal((await state()).sent.length,16);
  await follow('模拟模型输出上限');
  await chat.getByRole('alert').filter({hasText:'模型服务已达到输出上限'}).waitFor();
  assert.equal(await chat.getByText('保留这段回答',{exact:true}).count(),1);
  assert.equal(await chat.getByText('回答已中断',{exact:true}).count(),0);
  await follow('用项目源码再次查询');
  await card.waitFor();
  await chat.getByRole('button',{name:'停止并关闭',exact:true}).click();
  assert.equal(await editor.inputValue(),'printf original');
  assert.deepEqual((await state()).opened,['https://www.typescriptlang.org/tsconfig/']);
  console.log('13 public searches finished in',elapsed,'ms without approval. Private source reviewed inline, rejected, accepted and cancelled.');
  await request({kind:'disableSearch'});
  await draft('关闭后');
  assert.equal((await state()).turns.at(-1).enabled,false);
  console.log('Packaged search passed: Tavily, DeepSeek, approval, denial, sources, draft, disabled.', output);
} finally {
  const page = app.windows().find(page => !page.isClosed());
  const closing = app.close();
  if (page) await page.getByRole('button',{name:'停止并退出',exact:true}).click({timeout:3000}).catch(()=>{});
  await closing;
}
