import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';

export async function verifyTableFilters(page) {
  const shots=path.resolve('docs/plans/assets/database-postgres/filters');
  await mkdir(shots,{recursive:true});
  await page.getByRole('navigation',{name:'数据库连接'}).getByRole('button',{name:'远端预发布库',exact:true}).click();
  await page.getByRole('button',{name:'表浏览',exact:true}).click();
  await page.getByRole('button',{name:'job_runs',exact:true}).dblclick();
  const panel=page.getByRole('region',{name:'表浏览'});
  const button=name=>panel.getByRole('button',{name,exact:true});
  const rows=panel.getByRole('table',{name:'数据预览'}).locator('tbody tr');
  async function checkIds(expected){
    await rows.first().locator('td').first().getByText(String(expected[0]),{exact:true}).waitFor();
    assert.deepEqual((await rows.locator('td:first-child').allTextContents()).map(Number),expected);
  }
  const range=(start,end)=>Array.from({length:end-start+1},(_,i)=>start+i);
  async function filter(column,op,value) {
    await button('筛选').click();
    await panel.getByLabel('筛选列').selectOption(column);await panel.getByLabel('筛选方式').selectOption(op);
    if(value!==undefined)await panel.getByLabel('筛选值').fill(value);
    await button('应用').click();
  }
  await checkIds(range(1,10));assert.ok((await rows.locator('td:nth-child(2)').allTextContents()).every(s=>s==='passed'));
  await filter('status','equals','failed');await checkIds([79,164]);assert.ok(await button('下一页').isDisabled());
  const timeHeader=button('按 checked_at 排序');
  await timeHeader.click();await panel.locator('th[aria-sort=ascending]').getByText('checked_at').waitFor();await checkIds([79,164]);
  await timeHeader.click();await checkIds([164,79]);
  assert.deepEqual(await rows.locator('td:nth-child(2)').allTextContents(),['failed','failed']);
  assert.deepEqual(await rows.locator('td:nth-child(3)').allTextContents(),['2026-11-24 09:16:00','2026-11-24 09:07:00']);
  await page.locator('.db-page').screenshot({path:path.join(shots,'failed-by-time.png')});
  const timeOrder=ids=>ids.sort((a,b)=>Math.floor((b-1)/10)-Math.floor((a-1)/10)||a-b);
  await button('清除筛选').click();
  const all=timeOrder(range(1,200));
  for(let offset=0;offset<200;offset+=10){
    if(offset)await button('下一页').click();
    await checkIds(all.slice(offset,offset+10));
  }
  assert.ok(await button('下一页').isDisabled());
  await filter('note','contains','_%');
  const literal=timeOrder(range(1,100));await checkIds(literal.slice(0,10));
  for(let offset=10;offset<literal.length;offset+=10){await button('下一页').click();await checkIds(literal.slice(offset,offset+10));}
  assert.ok(await button('下一页').isDisabled());await button('上一页').click();await checkIds(literal.slice(80,90));
  await button('清除筛选').click();await checkIds(all.slice(0,10));
  await filter('note','isNull');await checkIds([121]);
  assert.equal(await rows.first().locator('td').last().innerText(),'NULL');
  await button('清除筛选').click();await checkIds(all.slice(0,10));
  await filter('note','equals','');await checkIds([122]);assert.equal(await rows.first().locator('td').last().innerText(),'');
  console.log('PASS: filter all 200 rows, failed IDs 164 and 79 newest first, clear and verify twenty pages, literal contains across pages, SQL NULL distinct from empty text');
}
