// Run against the packaged macOS app. Each section uses disposable local data.
import assert from 'node:assert/strict';
import { _electron } from 'playwright-core';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir, cpus, release } from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import { execFileSync } from 'node:child_process';

const section = process.argv[2] || 'navigation';
const count = Number(process.env.AUDIT_ROUNDS || 11);
const profile = await mkdtemp(path.join(tmpdir(), 'rei-interaction-'));
const output = path.resolve(process.env.AUDIT_OUTPUT || '.cache/interaction-audit');
await mkdir(output, {recursive:true});
const routes = [
  ['看板','dashboard','.dash-tab-add'], ['日历','calendar','.cal-cell'], ['待办','todo','.tasks-col .row-button'],
  ['项目','projects','.project-card-head'], ['表格','tables','.tbl-row-title-text'], ['便利贴墙','pinboard','.pin-wall'],
  ['工具','tools','.tool-nav .target-btn'], ['RSS','rss','.rss-actions button'], ['接口','http','.http-address input'],
  ['数据库','database','.db-empty'], ['终端','terminal','.terminal-add'], ['设置','settings','.settings-panel'],
  ['今日','today','#h-todo'],
];
await writeFile(path.join(profile,'navigation.json'), JSON.stringify(['today', ...routes.map(r=>r[1]).filter(k=>!['settings','today'].includes(k))]));
const env = {...process.env, ZDOTDIR:profile};
delete env.ELECTRON_RUN_AS_NODE;
const app = await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
  args:['--core-user-data='+profile,'--use-mock-keychain'],env});
const samples = [], layouts = [], errors = [];
const page = await app.firstWindow();
const win = await app.browserWindow(page);
const report = {section, count, cpu:cpus()[0]?.model, os:release(), revision:execFileSync('git',['rev-parse','--short','HEAD'],{encoding:'utf8'}).trim(),samples, layouts,errors};
const verify = process.env.AUDIT_VERIFY === '1';
report.rendererModified = !!execFileSync('git',['diff','--name-only','HEAD','--','src/renderer'],{encoding:'utf8'}).trim();
const save = () => writeFile(path.join(output,section+'.json'),JSON.stringify(report,null,2));
const button = (name, area=page) => area.getByRole('button',{name,exact:true});
const rail = name => button(name,page.locator('.rail'));
const pause = ms => new Promise(resolve=>setTimeout(resolve,ms));
page.setDefaultTimeout(5000);
page.on('pageerror',e=>errors.push(e.message));
async function visit(name) {
  const route = routes.find(r=>r[0]===name);
  await rail(name).click();
  await page.locator(route[2]).first().waitFor({state:'visible'});
  await pause(400);
}
async function screenshot(name) {
  await page.mouse.move(2,2);
  await page.screenshot({path:path.join(output,name+'.png')});
}
// Start in the renderer at the trusted input timestamp, excluding Playwright's actionability wait.
// rAF checks track paint opportunities, not GPU presentation. Stop polling DOM once the target appears.
async function measure(name, action, condition, event='click') {
  const spec = typeof condition==='string'?{selector:condition}:condition;
  await page.evaluate(({spec,event})=>{
    window.auditPending = new Promise(resolve=>{
      window.addEventListener(event,e=>{
        const start=e.timeStamp, animations=new Map();
        window.auditInputTime=start;
        let first, ready, prev=start, maxGap=0;
        const animation=ev=>{
          const key=ev.animationName;
          animations.set(key,(animations.get(key)??0)+1);
        };
        document.addEventListener('animationstart',animation,true);
        function frame(){
          const now=performance.now(), elapsed=now-start;
          first??=elapsed;
          maxGap=Math.max(maxGap,now-prev); prev=now;
          if(ready===undefined){
            const root=spec.shadowHost ? document.querySelector(spec.shadowHost)?.shadowRoot : document;
            const el=root?.querySelector(spec.selector);
            const visible=el && el.getClientRects().length && getComputedStyle(el).visibility!=='hidden';
            if(spec.absent?!visible:visible && (!spec.text || el.textContent.includes(spec.text)) &&
              (!spec.value || el.value===spec.value) && (!spec.scroll || el.scrollTop>=spec.scroll)) ready=elapsed;
          }
          if(ready!==undefined && elapsed>=400 || elapsed>=4000){
            document.removeEventListener('animationstart',animation,true);
            resolve({first,ready:ready??null,maxGap,animations:Object.fromEntries(animations)});
          } else requestAnimationFrame(frame);
        }
        requestAnimationFrame(frame);
      },{capture:true,once:true});
    });
  },{spec,event});
  await action();
  const result=await page.evaluate(()=>new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('Input event was not observed')),6000);
    window.auditPending.then(value=>{clearTimeout(timer);resolve(value);},reject);
  }));
  if(result.ready===null)throw Error('Target did not appear for '+name+' '+JSON.stringify(spec));
  const presentation = await page.evaluate(event => window.auditEvents?.findLast(entry =>
    entry.name === event && Math.abs(entry.startTime-window.auditInputTime)<1)?.duration,event);
  samples.push({name,...result,presentation});
}
const liveDialog='.dialog-backdrop:not(.leaving) [role="dialog"]';
async function pair(label, open, target, close, closed, closeEvent='click'){
  for(let i=0;i<count;i++){
    await measure(label+' · 开',open,target);
    await measure(label+' · 关',close,closed,closeEvent);
  }
  await save();
}
async function captureLayout(label){
  const data=await page.evaluate(()=>{
    const box=el=>{const b=el.getBoundingClientRect();return {x:Math.round(b.x),y:Math.round(b.y),w:Math.round(b.width),h:Math.round(b.height)};};
    const label=el=>(el.getAttribute('aria-label')||el.title||el.innerText||'').trim().slice(0,42);
    const scope=document.querySelector('.dialog-backdrop:not(.leaving) .dialog')||document.querySelector('.shell');
    const buttons=[...scope.querySelectorAll('button:not(:disabled),[role=tab]')].filter(el=>{
      const b=el.getBoundingClientRect();return !el.closest('.rail') && b.width && b.height && b.x>=0 && b.right<=innerWidth+1 && b.y>=0 && b.bottom<=innerHeight+1 && getComputedStyle(el).visibility!=='hidden';
    });
    const tight=[];
    for(const el of buttons){
      const other=el.nextElementSibling;
      if(!buttons.includes(other))continue;
      const a=box(el),b=box(other);
      if(Math.abs(a.y-b.y)>3)continue;
      const gap=b.x-a.x-a.w;
      if(gap>=-1 && gap<=5 && Math.min(a.w,a.h,b.w,b.h)<29){
        const cs=getComputedStyle(el);
        tight.push({a:label(el),b:label(other),size:[a.w,a.h],next:[b.w,b.h],gap,padding:cs.padding,cls:el.className});
      }
    }
    return {size:[innerWidth,innerHeight],tight};
  });
  layouts.push({label,...data});
}
try {
  await win.evaluate(w=>{w.setContentSize(1280,820);w.show();w.focus();});
  await page.emulateMedia({colorScheme:'light',reducedMotion:'no-preference'});
  await page.waitForFunction(()=>!!window.reiPanel?.projects);
  const projectId=await page.evaluate(async ()=>{
    const api=window.reiPanel, take=r=>{if(!r.ok)throw Error(JSON.stringify(r.error));return r.value;};
    const p=take(await api.projects.create({id:crypto.randomUUID(),name:'交互走查',category:'study'}));
    take(await api.projectContent.createDocument({id:crypto.randomUUID(),projectId:p.id,title:'评审记录',markdown:'## 本周评审\n\n'+('讨论计划与验收。'.repeat(12)+'\n\n').repeat(200)}));
    for(let i=0;i<120;i++)take(await api.tasks.create({id:crypto.randomUUID(),title:'走查任务 '+String(i).padStart(3,'0')}));
    return p.id;
  });
  await page.evaluate(()=>{
    window.auditEvents=[];
    const observer=new PerformanceObserver(list=>{
      for(const entry of list.getEntries())window.auditEvents.push({name:entry.name,startTime:entry.startTime,duration:entry.duration});
    });
    observer.observe({type:'event', durationThreshold:16});
  });
  report.versions=await app.evaluate(()=>({electron:process.versions.electron,chromium:process.versions.chrome}));
  report.frameBaseline=await page.evaluate(()=>new Promise(resolve=>{
    const gaps=[];let prev;function tick(t){if(prev!==undefined)gaps.push(t-prev);prev=t;if(gaps.length<60)requestAnimationFrame(tick);else resolve(gaps.sort((a,b)=>a-b)[30]);}requestAnimationFrame(tick);
  }));
  if(section==='navigation'){
    for(let i=0;i<count;i++){
      for(const [name,,target] of routes)await measure(name,()=>rail(name).click(),target);
      console.log('navigation',i+1);await save();
    }
  } else if(section==='layout'){
    for(const [width,height] of [[1280,820],[960,600]]){
      await win.evaluate((w,[x,y])=>w.setContentSize(x,y),[width,height]);
      for(const [name] of routes){
        await visit(name);
        await captureLayout(name);
        await screenshot(width+'-'+name);
      }
      await visit('表格');
      await button('展开 数字订阅与云服务总览 详情').click();
      await captureLayout('表格抽屉');await screenshot(width+'-抽屉');
      await visit('数据库');await button('新建连接').click();await pause(400);
      await captureLayout('数据库连接表单');await screenshot(width+'-数据库连接');await page.keyboard.press('Escape');await pause(400);
      await save();
    }
  } else if(section==='actions'){
    for(const [name,trigger,target] of [['今日','新建任务',liveDialog+' input'],['日历','新建日程',liveDialog+' .vditor-ir .vditor-reset[contenteditable=true]'],
      ['待办','新建清单',liveDialog+' input'],['RSS','添加订阅','#rss-add-form input'],['数据库','新建连接',liveDialog+' .db-form input']]){
      await visit(name);
      await pair(name+' / '+trigger,()=>button(trigger).click(),target,()=>page.keyboard.press('Escape'),{selector:liveDialog,absent:true},'keydown');
    }
    await visit('表格');
    await pair('表格 / 行详情',()=>button('展开 数字订阅与云服务总览 详情').click(),'.tbl-drawer-title-input',
      ()=>button('收起详情抽屉').click(),{selector:'.tbl-drawer',absent:true});
    await pair('表格 / 切换看板与网格',()=>page.getByRole('tab',{name:'状态看板'}).click(),'.tbl-board-card',
      ()=>page.getByRole('tab',{name:'全部层级'}).click(),'.tbl-row-title-text');
    await visit('接口');
    await pair('接口 / 请求设置',()=>button('请求设置').click(),'.http-config-panel:popover-open',
      ()=>page.keyboard.press('Escape'),{selector:'.http-config-panel:popover-open',absent:true},'keydown');
    await visit('项目');
    await page.locator('.project-card-head').filter({hasText:'交互走查'}).click();
    await page.getByRole('tab',{name:'文档'}).click();await page.getByRole('button',{name:/评审记录/}).click();
    await pair('项目 / 两万字文档编辑',()=>button('编辑').click(),'.vditor-ir .vditor-reset[contenteditable=true]',
      ()=>button('取消').click(),'.rich-md-reader h2');
  } else if(section==='workflows'){
    await visit('设置');
    await pair('设置 / AI 与通用',()=>button('AI 服务').click(),{selector:'#settings-heading',text:'AI 服务'},
      ()=>button('通用').click(),{selector:'#settings-heading',text:'通用'});
    await visit('待办');
    const search=page.getByRole('textbox',{name:'搜索任务'});
    for(let i=0;i<count;i++){
      await search.focus();
      await measure('待办 / 检索 120 项',()=>page.keyboard.insertText('119'),{selector:'.tasks-col .row-button',text:'119'},'beforeinput');
      await search.fill('');await pause(400);
      await measure('待办 / 选择任务',()=>button('走查任务 119').click(),{selector:'.detail-title',value:'走查任务 119'});
      await button('走查任务 118').click();await pause(400);
    }
    await visit('日历');
    await pair('日历 / 日与月',()=>button('日').click(),'[aria-label="前一天"]',
      ()=>button('月').click(),'.cal-cell');
    await visit('终端');
    await pair('终端 / 输出搜索',()=>button('搜索当前窗格').click(),'input[aria-label="搜索终端输出"]',
      ()=>page.keyboard.press('Escape'),{selector:'input[aria-label="搜索终端输出"]',absent:true},'keydown');
    await visit('项目');await page.locator('.project-card-head').filter({hasText:'交互走查'}).click();await page.locator('.page').getByRole('button',{name:'项目视角',exact:true}).click();
    await pair('项目视角 / 文档与概览',()=>rail('文档').click(),'input[aria-label="按标题搜索文档"]',
      ()=>rail('概览').click(),'#ws-h-note');
  } else if(section==='motion'){
    await page.evaluate(async projectId=>{
      const api=window.reiPanel;
      const table=await api.tables.create({name:'分页验收清单',csvImport:{hasHeader:true,csvText:'名称,阶段\n甲,评审\n乙,复查\n丙,完成'}});
      if(!table.ok)throw Error(JSON.stringify(table.error));
      const doc=table.value;
      const result=await api.projectContent.createDocument({id:crypto.randomUUID(),projectId,title:'引用走查',
        markdown:['上段正文','','```rei-table',[doc.id,doc.views[0].id,2].join('/'),'```','','下段正文'].join('\n')});
      if(!result.ok)throw Error(JSON.stringify(result.error));
    },projectId);
    await visit('项目');await page.locator('.project-card-head').filter({hasText:'交互走查'}).click();
    await page.getByRole('tab',{name:'文档'}).click();await page.getByRole('button',{name:/引用走查/}).click();
    const ref=page.getByRole('region',{name:'分页表格引用'}),tail=page.getByText('下段正文',{exact:true});
    report.pagination=[];
    for(const mode of ['阅读','编辑']){
      if(mode==='编辑')await button('编辑').click();
      await ref.getByText('甲',{exact:true}).waitFor();await pause(400);
      for(let i=0;i<count;i++){
        const startY=(await tail.boundingBox()).y;
        const selector='.table-reference',shadowHost=mode==='编辑'?'.ref-host':undefined;
        await measure(mode+' / 引用下一页',()=>button('下一页',ref).click(),{selector,shadowHost,text:'丙'});
        report.pagination.push({mode,shift:(await tail.boundingBox()).y-startY});
        await measure(mode+' / 引用上一页',()=>button('上一页',ref).click(),{selector,shadowHost,text:'甲'});
      }
      if(mode==='阅读'){
        await measure('引用 / 打开关联表格',()=>button('分页验收清单',ref).click(),'dialog.tbl-project-dialog .tbl-row-title-text');
        report.linkedDialog=await page.locator('dialog.tbl-project-dialog').evaluate(el=>({animation:getComputedStyle(el).animationName,transition:getComputedStyle(el).transitionDuration}));
        if (verify) {
          assert.equal(report.linkedDialog.animation,'table-dialog-in');
          await screenshot('linked-dialog');
        }
        if (verify) await page.evaluate(()=>{
          window.auditExitMotion=[];
          document.addEventListener('animationstart',event=>window.auditExitMotion.push(event.animationName),true);
        });
        await button('关闭表格').click();
        await page.locator('dialog.tbl-project-dialog').waitFor({state:'detached'});
        if (verify) {
          assert.ok(await page.evaluate(()=>window.auditExitMotion.includes('table-dialog-out')));
          await page.emulateMedia({reducedMotion:'reduce'});
          await button('分页验收清单',ref).click();
          assert.equal(await page.locator('dialog.tbl-project-dialog').evaluate(el=>getComputedStyle(el).animationDuration),'0.001s');
          await page.keyboard.press('Escape');
          await page.locator('dialog.tbl-project-dialog').waitFor({state:'detached'});
          await page.emulateMedia({reducedMotion:'no-preference'});
        }
      }
    }
    await button('取消').click();await visit('今日');
    await page.emulateMedia({reducedMotion:'reduce'});await button('新建任务').click();
    report.reducedMotion=await page.locator(liveDialog).evaluate(el=>({animation:getComputedStyle(el).animationDuration}));
    await page.keyboard.press('Escape');
    report.reducedMotion.leaving=await page.locator('.dialog-backdrop.leaving').count();
  } else if(section==='editing'){
    await visit('表格');
    const firstRow=page.locator('.tbl-row').first();
    for(let i=0;i<count;i++){
      await measure('网格 / 右键菜单',()=>firstRow.locator('td.tbl-td').nth(2).click({button:'right'}),'[role="menu"] [role="menuitem"]','contextmenu');
      await measure('网格 / 退出右键菜单',()=>page.keyboard.press('Escape'),{selector:'[role="menu"]',absent:true},'keydown');
    }
    await page.getByRole('tab',{name:'状态看板'}).click();
    const card=page.locator('.tbl-board-card').filter({hasText:'书桌人体工学升级清单'});
    const origin=await card.locator('xpath=ancestor::section[1]').getAttribute('aria-label');
    const lanes=await page.locator('.tbl-board-lane').evaluateAll(els=>els.map(el=>el.getAttribute('aria-label')));
    const destination=lanes.find(label=>label && label!==origin);
    const laneSelector=label=>'.tbl-board-lane[aria-label='+JSON.stringify(label)+']';
    const keep=page.locator(laneSelector(destination));
    for(let i=0;i<count;i++){
      await measure('看板 / 跨栏投放',()=>card.dragTo(keep,{sourcePosition:{x:48,y:18},targetPosition:{x:120,y:24}}),
        {selector:laneSelector(destination),text:'书桌人体工学升级清单'},'drop');
      await measure('看板 / 撤销移动',()=>button('撤销上一步').click(),{selector:laneSelector(origin),text:'书桌人体工学升级清单'});
    }
    await visit('项目');await page.locator('.project-card-head').filter({hasText:'交互走查'}).click();await page.getByRole('tab',{name:'文档'}).click();
    await page.getByRole('button',{name:/评审记录/}).click();await button('编辑').click();
    const input=page.getByRole('textbox',{name:'文档正文'});
    await input.locator('p').first().click();
    for(let i=0;i<count;i++){
      const word='补充'+i+'。';
      await measure('长文档 / 输入文字',()=>page.keyboard.insertText(word),{selector:'.vditor-ir .vditor-reset p',text:word},'beforeinput');
    }
    await button('取消').click();await save();
    const server=createServer((req,res)=>{setTimeout(()=>{res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8'});res.end(req.url);},200);});
    await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    try{
      await visit('接口');
      for(let i=0;i<count;i++){
        const token='audit-'+i+'-done';
        await page.getByLabel('请求 URL').fill('http://127.0.0.1:'+server.address().port+'/'+token);
        await measure('接口 / 等待本地响应（服务端延迟 200ms）',()=>button('发送').click(),{selector:'.http-response pre',text:token});
      }
    } finally {server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
  } else if(section==='detail'){
    await visit('表格');
    const row=page.locator('.tbl-row').first();
    await row.hover();await pause(250);
    report.titleControls=await row.locator('.tbl-title-cell').evaluate(el => [...el.children].slice(0,3).map(child=>{
      const b=child.getBoundingClientRect();return {name:child.getAttribute('aria-label'),width:b.width,height:b.height,x:b.x,padding:getComputedStyle(child).padding};
    }));
    await page.screenshot({path:path.join(output,'row-targets.png')});
    const large=await page.evaluate(async()=>{
      const api=window.reiPanel.tables;
      const r=await api.create({name:'分组走查',csvImport:{hasHeader:true,csvText:['名称,团队,备注',...Array.from({length:3000},(_,i)=>'验收 '+i+',组'+i%5+',待处理')].join('\n')}});
      if(!r.ok)throw Error(JSON.stringify(r.error));const doc=r.value;
      const group=crypto.randomUUID(),board=crypto.randomUUID(),select=crypto.randomUUID();
      for(const c of [{kind:'column.add',id:select,name:'状态',type:'select'},
        {kind:'view.add',id:board,viewKind:'board',name:'交付看板',boardColumnId:select},
        {kind:'view.add',id:group,viewKind:'table',name:'按团队分组'},
        {kind:'view.update',viewId:group,groupBy:[doc.columns[0].id]}]){
        const res=await api.apply(doc.id,c);if(!res.ok)throw Error(JSON.stringify(res.error));
      }
      return {id:doc.id,group,columns:doc.columns.map(col=>col.id),name:doc.name,view:doc.views[0].name};
    });
    await page.locator('.tbl-side-nav').getByRole('button',{name:new RegExp(large.name)}).click();
    for(const [view,selector] of [['交付看板','.tbl-board-card'],['按团队分组','.tbl-group-row']]){
      for(let i=0;i<count;i++){
        await measure(view,()=>page.getByRole('tab',{name:view}).click(),selector);
        await pause(150);
        samples.at(-1).presentation=await page.evaluate(()=>window.auditEvents.findLast(e=>e.name==='click'&&Math.abs(e.startTime-window.auditInputTime)<1)?.duration);
        if(i===0){
          const container=page.locator(view==='交付看板'?'.tbl-board-scroll':'.tbl-scroll-area');
          report[view]=await container.evaluate(el=>({nodes:el.querySelectorAll('*').length,rows:el.querySelectorAll('.tbl-row,.tbl-board-card').length}));
          await screenshot('scale-'+view);
        }
        await measure(view+' / 返回网格',()=>page.getByRole('tab',{name:large.view}).click(),'.tbl-grid-surface .tbl-virtual-spacer');
        await save();
      }
    }
    if (verify) {
      assert.ok(report.titleControls.every(control => control.width >= 24 && control.height >= 24));
      for (const name of ['交付看板','按团队分组']) assert.ok(report[name].rows > 0 && report[name].rows < 80);
      await page.getByRole('tab',{name:'交付看板'}).click();
      const board=page.locator('.tbl-board-scroll');
      await board.locator('article').first().waitFor();
      const cards=board.locator('article'),firstId=await cards.first().getAttribute('data-card-id');
      await cards.first().dragTo(cards.nth(1),{sourcePosition:{x:42,y:12},targetPosition:{x:42,y:115}});
      await page.waitForFunction(id=>document.querySelectorAll('.tbl-board-card')[1]?.dataset.cardId===id,firstId);
      await button('撤销上一步').click();
      await page.waitForFunction(id=>document.querySelector('.tbl-board-card')?.dataset.cardId===id,firstId);
      await board.evaluate(el=>el.scrollTop=el.scrollHeight);
      const lastCard=board.locator('article').filter({has:page.getByRole('heading',{name:'验收 2999',exact:true})});
      await lastCard.waitFor();
      await button('详情',lastCard).click();
      assert.equal(await page.locator('.tbl-drawer-title-input').inputValue(),'验收 2999');
      await button('收起详情抽屉').click();
      await page.locator('.tbl-drawer').waitFor({state:'detached'});
      await page.getByRole('tab',{name:'按团队分组'}).click();
      const grid=page.locator('.tbl-scroll-area'),toggle=grid.locator('.tbl-group-toggle').first();
      await toggle.click();
      assert.equal(await toggle.getAttribute('aria-expanded'),'false');
      assert.equal(await grid.locator('.tbl-row-title-text').first().textContent(),'验收 1');
      await toggle.click();
      await grid.evaluate(el=>el.scrollTop=el.scrollHeight);
      await grid.getByText('验收 2999',{exact:true}).click();
      await page.keyboard.press('ArrowUp');
      assert.equal(await grid.locator('td.is-focused .tbl-row-title-text').textContent(),'验收 2994');
      await screenshot('grouped-end');
      await grid.evaluate(el=>el.scrollTop=0);
      const result=await page.evaluate(({id,group,columns})=>window.reiPanel.tables.apply(id,
        {kind:'view.update',viewId:group,groupBy:columns.slice(0,2)}),large);
      assert.ok(result.ok);
      const subgroup=grid.locator('.tbl-group-row.is-sub .tbl-group-toggle').first();
      await subgroup.click();
      assert.equal(await subgroup.getAttribute('aria-expanded'),'false');
      await subgroup.click();
      assert.equal(await grid.locator('.tbl-row-title-text').first().textContent(),'验收 0');

    }
    await win.evaluate(w=>w.setContentSize(960,600));await visit('数据库');await button('新建连接').click();await pause(400);
    report.form=await page.locator(liveDialog).evaluate(el=>{
      const rect=el.getBoundingClientRect(),footer=el.querySelector('.dialog-foot').getBoundingClientRect();
      return {innerHeight,dialogBottom:rect.bottom,footerTop:footer.top,footerBottom:footer.bottom,scrollHeight:el.scrollHeight,clientHeight:el.clientHeight,footerHeight:footer.height,padding:getComputedStyle(el).padding};
    });
    if (verify) {
      assert.ok(report.form.footerBottom <= report.form.dialogBottom);
      await screenshot('narrow-connection');
      await page.getByLabel('连接方式').selectOption('ssh');
      const saveButton=button('保存连接'),before=await saveButton.boundingBox();
      await page.locator('.db-ai-account-option input').focus();
      assert.ok(await page.locator('.db-connection-fields').evaluate(el=>el.scrollTop>0));
      const after=await saveButton.boundingBox();
      assert.equal(before.y,after.y);
      await screenshot('narrow-ssh');
    }
    await page.keyboard.press('Escape');await visit('表格');await button('展开 数字订阅与云服务总览 详情').click();
    report.drawer=await page.evaluate(()=>Object.fromEntries(['.tbl-sidebar','.tbl-scroll-area','.tbl-drawer','.tbl-drawer-body'].map(s=>{
      const el=document.querySelector(s);return [s,{width:el.clientWidth,contentWidth:el.scrollWidth,padding:getComputedStyle(el).padding}];
    })));
    if (verify) {
      assert.ok(report.drawer['.tbl-scroll-area'].width > 450);
      await pause(220);
      await screenshot('narrow-drawer');
      assert.equal(await page.locator('.tbl-drawer').evaluate(el=>getComputedStyle(el).animationName),'table-drawer-in');
      await page.evaluate(()=>{
        window.auditDrawerMotion=[];
        document.addEventListener('animationstart',event=>window.auditDrawerMotion.push(event.animationName),true);
      });
      await button('收起详情抽屉').click();
      await page.locator('.tbl-drawer').waitFor({state:'detached'});
      assert.ok(await page.evaluate(()=>window.auditDrawerMotion.includes('table-drawer-out')));
      const trigger=button('展开 数字订阅与云服务总览 详情');
      assert.ok(await trigger.evaluate(el=>el===document.activeElement));
      assert.ok(await page.locator('.tbl-sidebar').isVisible());
      const first=page.locator('.tbl-row').first(), check=first.getByRole('checkbox',{name:'选择 数字订阅与云服务总览'});
      assert.equal(Math.round((await first.boundingBox()).height),38);
      await check.click({position:{x:1,y:1}});
      assert.equal(await check.getAttribute('aria-checked'),'true');
      await check.click();
      await button('折叠子行',first).click();
      await button('展开子行',first).click();
      await page.emulateMedia({reducedMotion:'reduce'});
      await trigger.click();
      assert.equal(await page.locator('.tbl-drawer').evaluate(el=>getComputedStyle(el).animationDuration),'0.001s');
      await page.keyboard.press('Escape');
      await page.locator('.tbl-drawer').waitFor({state:'detached'});
      await visit('日历');await button('日').click();
      assert.equal(await page.locator('[aria-label="当天安排"]').evaluate(el=>getComputedStyle(el).animationName),'swap-in');
    }
  } else if(section==='scale'){
    await visit('表格');
    const table=await page.evaluate(async()=>{
      const csv=['事项,负责人,状态,备注',...Array.from({length:3000},(_,i)=>'版本验收 '+String(i).padStart(4,'0')+',林青,待复核,核对发布清单')].join('\n');
      const r=await window.reiPanel.tables.create({name:'三千行验收',csvImport:{hasHeader:true,csvText:csv}});
      if(!r.ok)throw Error(JSON.stringify(r.error));
      const doc=r.value;
      const id=crypto.randomUUID();
      for(const command of [{kind:'column.add',id,name:'分栏',type:'select'},
        {kind:'view.add',viewKind:'board',name:'压力看板',boardColumnId:id}]){
        const changed=await window.reiPanel.tables.apply(doc.id,command);if(!changed.ok)throw Error(JSON.stringify(changed.error));
      }
      return {name:doc.name,view:doc.views[0].name};
    });
    const sidebar=page.locator('.tbl-side-nav');
    for(let i=0;i<count;i++){
      await measure('表格 / 进入 3000 行',()=>sidebar.getByRole('button',{name:new RegExp(table.name)}).click(),{selector:'.tbl-row-title-text',text:'版本验收'});
      const field=page.locator('.tbl-search input');await field.focus();
      await measure('表格 / 筛选 3000 行',()=>page.keyboard.insertText('2999'),{selector:'.tbl-row-title-text',text:'2999'},'beforeinput');
      await field.fill('');await page.waitForFunction(()=>document.querySelector('.tbl-row-title-text')?.textContent.includes('0000'));
      const scroll=page.locator('.tbl-scroll-area');await scroll.hover();
      await measure('表格 / 滚动 3000 行',()=>page.mouse.wheel(0,750),{selector:'.tbl-scroll-area',scroll:100},'wheel');
      await measure('表格 / 3000 行切看板',()=>page.getByRole('tab',{name:'压力看板'}).click(),'.tbl-board-card');
      if(i===0){
        report.boardDom=await page.locator('.tbl-board-scroll').evaluate(el=>({cards:el.querySelectorAll('article').length,nodes:el.querySelectorAll('*').length}));
        await screenshot('scale-board');
      }
      await measure('表格 / 3000 行切网格',()=>page.getByRole('tab',{name:table.view}).click(),'.tbl-row-title-text');
      if(i===0)report.gridDom=await page.locator('.tbl-scroll-area').evaluate(el=>({rows:el.querySelectorAll('tr.tbl-row').length,nodes:el.querySelectorAll('*').length}));
      await measure('表格 / 返回 8 行',()=>sidebar.getByRole('button',{name:/日常整理示例/}).click(),{selector:'.tbl-doc-title',text:'日常整理示例'});
      await save();
    }
  } else throw Error('Unknown audit section '+section);
  if (verify) assert.deepEqual(errors,[]);
  report.complete=true;
} catch(error){
  report.failure=error.message;throw error;
} finally {
  await save();
  const closed=app.close();
  await page.getByRole('button',{name:'停止并退出'}).click({timeout:1200}).catch(()=>{});
  await closed;
  await rm(profile,{recursive:true,force:true});
}
