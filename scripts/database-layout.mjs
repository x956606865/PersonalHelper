import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';

export async function verifyLayout(page){
  const shots=path.resolve('docs/plans/assets/database-postgres/layout');
  await mkdir(shots,{recursive:true});
  const button=name=>page.getByRole('button',{name,exact:true});
  const panel=page.getByRole('region',{name:'当前数据库连接'});
  const dialog=page.getByRole('dialog');
  const shot=async name=>{
    await page.locator('.toasts .toast').waitFor({state:'hidden'});
    await page.locator('.db-page').screenshot({path:path.join(shots,name+'.png')});
  };
  const resize=async width=>{
    await page.setViewportSize({width,height:760});
    await page.waitForFunction(w=>window.innerWidth===w,width);
  };
  const textStart=locator=>locator.evaluate(el=>{
    const range=document.createRange();range.selectNodeContents(el);
    return range.getBoundingClientRect().left;
  });
  const left=locator=>locator.evaluate(el=>el.getBoundingClientRect().left);
  const aligned=(a,b)=>assert.ok(Math.abs(a-b)<1,`Expected alignment: ${a} vs ${b}`);
  const fits=async locator=>assert.ok(await locator.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  for(const width of [1280,960]){
    await resize(width);await button('表浏览').click();
    const schema=panel.getByLabel('Schema',{exact:true});
    await schema.selectOption('public');await panel.getByText('当前 Schema 没有可读表。').waitFor();
    const empty=panel.getByText('当前 Schema 没有可读表。');
    aligned(await textStart(empty),await left(empty)+16);
    if(width===960)await shot('empty-narrow');
    await schema.selectOption('ops');await button('Service checks').dblclick();
    await button('数据').click();await button('筛选').click();
    await panel.getByLabel('筛选值').fill('42');await button('应用').click();
    await page.getByText('第 1–1 行').waitFor();
    const first=panel.getByRole('table',{name:'数据预览'}).locator('tbody td').first();
    assert.equal(await first.innerText(),'42');
    const title=panel.getByRole('heading',{name:'Service checks'});
    for(const item of [first,panel.locator('.db-result footer span'),panel.locator('.db-result thead th button').first()]){
      aligned(await textStart(title),await textStart(item));
    }
    aligned(await textStart(title),await left(panel.locator('.db-active-filter button').first()));
    if(width===960)await shot('table-narrow');
    await button('清除筛选').click();await button('列结构').click();await panel.getByLabel('id 显示方式').waitFor();
    await button('DDL 与索引').click();await panel.getByText('表结构 DDL 预览').waitFor();
    const ddl=panel.getByRole('region',{name:'DDL 与索引'});
    assert.ok(await ddl.evaluate(el=>{
      const heading=el.querySelector('h3').getBoundingClientRect(),block=el.querySelector('pre').getBoundingClientRect();
      const text=document.createRange();text.selectNodeContents(el.querySelector('h3'));
      return heading.top-el.getBoundingClientRect().top>=16 && block.top-text.getBoundingClientRect().bottom>=6;
    }));
    if(width===1280)await shot('ddl');
    await button('对比表结构').click();await dialog.getByLabel('选择对比连接').selectOption({label:'本机开发库'});
    await dialog.getByText(/0 处差异/).waitFor();await fits(dialog);await page.keyboard.press('Escape');
    await button('SQL 查询').click();
    const draft=page.getByRole('textbox',{name:'SQL 草稿'});
    await draft.fill('SELECT 42 AS result');await button('查看计划').click();await panel.getByRole('table',{name:'计划节点'}).waitFor();
    await button('存为常用 SQL').click();await dialog.getByLabel('名称').fill('布局检查');
    assert.equal(await dialog.locator('.db-saved-form label').evaluate(el=>getComputedStyle(el).display),'grid');await dialog.getByRole('button',{name:'保存',exact:true}).click();
    await button('常用 SQL').click();await dialog.getByRole('button',{name:'填入 布局检查'}).click();
    await draft.press('Meta+Enter');await panel.getByRole('table',{name:'SQL 查询结果'}).getByRole('cell',{name:'42'}).waitFor();
    await button('活动与锁等待').click();await panel.getByRole('button',{name:'刷新'}).waitFor();
    await button('SQL 耗时排行').click();await page.getByText('当前库未安装 pg_stat_statements。').waitFor();
    const unavailable=panel.getByText('当前库未安装 pg_stat_statements。');
    aligned(await textStart(unavailable),await textStart(panel.locator('.db-stats>header>span')));
    assert.ok(await unavailable.evaluate(el=>parseFloat(getComputedStyle(el).paddingBottom)>=12));
    if(width===960)await shot('stats-narrow');
    await button('编辑连接').click();await dialog.getByRole('combobox',{name:/^SSH 主机/}).waitFor();await fits(dialog);
    await dialog.getByRole('button',{name:'取消'}).click();
    await button('表浏览').click();await button('Service checks').dblclick();
    await fits(page.locator('.db-page'));
    console.log('PASS: '+width+'px database layout, status insets, table gutters, DDL spacing, SQL and connection dialogs');
  }
  await resize(1280);
}
