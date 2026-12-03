import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';

export function seedReferences(psql,id,service){
  psql(id,`CREATE SCHEMA registry;
    CREATE TABLE registry.services (service_id integer PRIMARY KEY, name text NOT NULL);
    INSERT INTO registry.services VALUES (42,'${service}');
    CREATE TABLE ops.deployments (id integer PRIMARY KEY, status text NOT NULL,
      service_id integer REFERENCES registry.services(service_id));
    INSERT INTO ops.deployments SELECT i,CASE WHEN i%2=0 THEN 'failed' ELSE 'ready' END,
      CASE WHEN i=98 THEN NULL ELSE 42 END FROM generate_series(1,120) i;
    GRANT USAGE ON SCHEMA registry TO browser;
    GRANT SELECT ON ops.deployments,registry.services TO browser;`);
}
export async function verifyRelatedRecord(app,page){
  const shots=path.resolve('docs/plans/assets/database-postgres/foreign-keys');
  await mkdir(shots,{recursive:true});
  const button=name=>page.getByRole('button',{name,exact:true});
  const table=page.getByRole('table',{name:'数据预览'});
  const rows=table.locator('tbody tr');
  const link=row=>row.getByRole('button',{name:'查看关联记录 registry.services (service_id)',exact:true});
  const dialog=page.getByRole('dialog',{name:'registry.services',exact:true});
  const ids=()=>rows.locator('td:first-child').allTextContents();
  await button('deployments').dblclick();await button('筛选').click();
  await page.getByLabel('筛选列').selectOption('status');await page.getByLabel('筛选方式').selectOption('equals');
  await page.getByLabel('筛选值').fill('failed');await button('应用').click();
  await button('按 id 排序').click();await button('按 id 排序').click();
  await page.getByText('第 1–10 行',{exact:true}).waitFor();await button('下一页').click();
  const checkReturn=async()=>{
    await page.getByText('第 11–20 行',{exact:true}).waitFor();
    assert.deepEqual(await ids(),Array.from({length:10},(_,i)=>String(100-i*2)));
    assert.equal(await table.getByRole('columnheader').first().getAttribute('aria-sort'),'descending');
    await button('status 等于 "failed"').waitFor();
  };
  await checkReturn();
  assert.equal(await link(rows.nth(1)).count(),0);
  await link(rows.first()).click();await dialog.getByText('REMOTE',{exact:true}).waitFor();
  await dialog.getByText('远端预发布库 · inventory',{exact:true}).waitFor();
  await page.locator('.db-page').screenshot({path:path.join(shots,'remote-record.png')});
  await dialog.getByRole('button',{name:'返回 deployments'}).click();await checkReturn();
  // Drag across the text itself, leaving the adjacent navigation icon outside the selection.
  const cell=rows.first().locator('td').nth(2);await cell.scrollIntoViewIfNeeded();
  const box=await cell.evaluate(el=>{
    const range=document.createRange();range.selectNodeContents(el.firstChild);
    const {x,y,width,height}=range.getBoundingClientRect();return {x,y,width,height};
  });
  const y=box.y+box.height/2;
  await page.mouse.move(box.x,y);await page.mouse.down();await page.mouse.move(box.x+box.width+1,y,{steps:8});await page.mouse.up();
  assert.equal(await page.evaluate(()=>window.getSelection().toString()),'42');
  await page.keyboard.press('Meta+c');assert.equal(await app.evaluate(({clipboard})=>clipboard.readText()),'42');
  assert.equal(await dialog.count(),0);await checkReturn();
  await page.locator('.db-browser').screenshot({path:path.join(shots,'remote-return.png')});
  await button('本机开发库').click();await button('deployments').dblclick();await link(rows.first()).click();
  await dialog.getByText('LOCAL',{exact:true}).waitFor();await dialog.getByText('本机开发库 · inventory',{exact:true}).waitFor();
  await dialog.screenshot({path:path.join(shots,'local-record.png')});
  await page.keyboard.press('Escape');
  console.log('PASS: SSH inventory followed 42 to REMOTE, local inventory to LOCAL; retained status=failed, id DESC and page 2 (IDs 100..82); NULL had no link; dragged text and copied exactly 42 via Cmd+C');
}
