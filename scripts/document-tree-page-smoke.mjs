import assert from 'node:assert/strict';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {_electron} from 'playwright-core';

const root=await mkdtemp('/private/tmp/rei-doc-page-'),shots=path.resolve('docs/plans/assets/document-tree-page');
let app;
try {
  await mkdir(shots,{recursive:true});
  await writeFile(path.join(root,'navigation.json'),'["projects","workspace"]');
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+root,'--use-mock-keychain'],env});
  const page=await app.firstWindow();page.setDefaultTimeout(10000);
  const win=await app.browserWindow(page);await win.evaluate(w=>w.setContentSize(1280,830));
  await page.emulateMedia({colorScheme:'light',reducedMotion:'reduce'});
  const title='工作台文档导航设计';
  await page.evaluate(async title=>{
    const api=window.reiPanel,take=r=>{if(!r.ok)throw Error(r.error.message);return r.value;};
    const project=take(await api.projects.create({id:crypto.randomUUID(),name:'个人工作台',category:'software'}));
    const add=async(title,category,module,markdown)=>take(await api.projectContent.createDocument({id:crypto.randomUUID(),projectId:project.id,title,category,module,markdown}));
    await add('最早的验收记录','bugfix','回归验证','历史验收记录');
    for(let i=0;i<200;i++)await add('迭代记录 '+(i+1),['requirement','api_change','general'][i%3],['工作台','接口管理','数据库'][i%3],'迭代记录');
    await add('数据库连接流程','design','数据库','连接流程');
    await add('导入与同步','design','工作台/文档','同步策略');
    await add('编辑器交互','design','工作台/文档','编辑器快捷键');
    const body='# '+title+'\n\n项目资料按分类和模块组织，阅读时保留当前目录位置。\n\n## 目录结构\n\n在左侧展开模块，可以查看同一主题下的需求、设计与变更记录。项目组成员可以按所属项目浏览。\n\n## 阅读与编辑\n\n正文沿页面自然展开，保留 Markdown 标题、列表和表格。\n\n'+Array.from({length:48},(_,i)=>'### 验收记录 '+(i+1)+'\n\n核对已有文档的阅读位置和编辑内容。').join('\n\n');
    await add(title,'design','工作台/文档',body);
  },title);
  const btn=(name,parent=page)=>parent.getByRole('button',{name,exact:true});
  await btn('项目视角',page.getByRole('navigation',{name:'主导航'})).click();
  await page.getByRole('region',{name:'单个项目列表'}).locator('.ws-switcher-main').filter({hasText:'个人工作台'}).click();
  await btn('文档').click();
  const tree=page.locator('.doc-tree'),paper=page.locator('.doc-scroll');
  const leaf=btn(title,tree);
  for(const name of [/^设计\s*4$/,/^工作台\s*3$/,/^文档\s*3$/]){
    const branch=tree.getByRole('button',{name});
    await branch.waitFor();
    if(await branch.getAttribute('aria-expanded')==='false')await branch.click();
  }
  await leaf.click();
  assert.equal(await leaf.getAttribute('aria-current'),'page');
  const sidebar=page.getByRole('region',{name:'文档目录'});
  assert.equal(await page.locator('.doc-page .ws-header').count(),0);
  assert.equal(await sidebar.getByRole('heading').count(),0);
  const create=btn('新建文档',sidebar),importDocs=btn('导入仓库文档',sidebar);
  await create.click();
  const createDialog=page.getByRole('dialog',{name:'新建文档'});
  await btn('取消',createDialog).click();
  await importDocs.click();
  const importDialog=page.getByRole('dialog',{name:/导入仓库文档/});
  await importDialog.waitFor();
  await page.keyboard.press('Escape');await importDialog.waitFor({state:'hidden'});
  const folder=tree.getByRole('button',{name:/^文档\s*3$/});
  await folder.click();assert.equal(await leaf.count(),0);
  await folder.focus();await page.keyboard.press('ArrowRight');await leaf.waitFor();
  const reader=paper.locator('.rich-md-reader');
  await reader.getByRole('heading',{name:'目录结构'}).waitFor();
  const bounds=()=>page.locator('.doc-sidebar').boundingBox();
  const initial=await bounds();
  const pageBounds=await page.locator('.doc-page').boundingBox();
  assert.equal(initial.y-pageBounds.y,12);
  assert.equal(initial.x-pageBounds.x,12);
  await paper.evaluate(e=>e.scrollTop=700);
  assert.ok(await paper.evaluate(e=>e.scrollTop>=690));
  assert.deepEqual(await bounds(),initial);
  assert.ok(await reader.evaluate(e=>e.scrollHeight<=e.clientHeight+1));
  await page.screenshot({path:path.join(shots,'reading-scroll.png')});
  await paper.evaluate(e=>e.scrollTop=0);await page.mouse.move(12,16);
  await page.screenshot({path:path.join(shots,'reading.png')});
  const search=page.locator('.doc-sidebar input').first();await search.fill('最早的验收记录');
  await btn('最早的验收记录',tree).click();
  await paper.getByText('历史验收记录',{exact:true}).waitFor();
  await search.fill('');
  const design=tree.getByRole('button',{name:/^设计\s*4$/});
  if(await design.getAttribute('aria-expanded')!=='true')await design.click();
  for(const name of [/^工作台\s*3$/,/^文档\s*3$/]){
    const f=tree.getByRole('button',{name});
    if(await f.getAttribute('aria-expanded')!=='true')await f.click();
  }
  await leaf.click();await btn('编辑',paper).click();
  const editor=paper.getByRole('textbox',{name:'文档正文'});await editor.waitFor();
  assert.ok(await editor.evaluate(e=>e.scrollHeight<=e.clientHeight+1));
  await paper.evaluate(e=>e.scrollTop=600);assert.deepEqual(await bounds(),initial);
  await editor.locator('p').last().click();await page.keyboard.press('End');await page.keyboard.press('Enter');await page.keyboard.insertText('页面编辑已验证');
  await btn('保存',paper).click();
  await reader.waitFor();
  assert.ok((await reader.innerText()).includes('页面编辑已验证'));
  await paper.evaluate(e=>e.scrollTop=0);
  await win.evaluate(w=>w.setContentSize(960,620));
  await page.waitForFunction(()=>window.innerWidth===960);
  assert.ok(await paper.evaluate(e=>e.scrollWidth<=e.clientWidth+1));
  await page.screenshot({path:path.join(shots,'compact.png')});
  const attributes=btn('文档属性',paper),properties=page.getByRole('dialog',{name:'文档属性'});
  assert.equal(await page.getByLabel('所属模块',{exact:true}).count(),0);
  async function checkPanels(){
    const colors=await page.locator('.doc-page, .doc-sidebar, .doc-scroll').evaluateAll(elements=>
      elements.map(el=>getComputedStyle(el).backgroundColor));
    assert.equal(colors.length,3);
    assert.ok(!colors.includes('rgba(0, 0, 0, 0)'), 'Every surface has its own fill');
    assert.equal(new Set(colors).size,3,'Canvas, directory and document have distinct fills');
    const side=await bounds(),body=await paper.boundingBox();
    assert.ok(side.x+side.width<body.x,'There is space between the panels');
  }
  await checkPanels();
  await attributes.click();
  const category=properties.getByLabel('文档分类'),module=properties.getByLabel('所属模块');
  assert.equal(await module.inputValue(),'工作台/文档');
  await properties.getByText(/更新于.*v2/).waitFor();
  await properties.screenshot({path:path.join(shots,'properties.png')});
  await module.fill('未保存的修改');await btn('取消',properties).click();
  await attributes.click();assert.equal(await module.inputValue(),'工作台/文档');
  await category.selectOption('requirement');await module.fill('工作台/阅读');
  await btn('保存',properties).click();await properties.waitFor({state:'hidden'});
  await tree.getByRole('button',{name:/^阅读\s*1$/}).waitFor();
  await attributes.click();assert.equal(await category.inputValue(),'requirement');
  assert.equal(await module.inputValue(),'工作台/阅读');await properties.getByText(/更新于.*v3/).waitFor();
  await page.keyboard.press('Escape');await properties.waitFor({state:'hidden'});
  await page.emulateMedia({colorScheme:'dark',reducedMotion:'reduce'});
  await checkPanels();await page.screenshot({path:path.join(shots,'reading-dark.png')});
  console.log('PASS: 205 documents, nested tree, search beyond page 1, fixed navigation, page scrolling, editing and narrow layout.');
} finally {await app?.close();await rm(root,{recursive:true,force:true});}
