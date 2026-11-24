import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';

const shots=path.resolve('docs/plans/assets/database-postgres/restore-tabs');
const localName='本机开发库',remoteName='远端预发布库';
const baseline='SELECT max(id) + min(id) AS restore_baseline FROM ops."Service checks"';
const localDraft='-- 本机失败排行\nSELECT sum(id) AS restore_local_rank FROM ops."Service checks";';
const remoteDraft='-- 预发布失败排行\nSELECT avg(id) AS restore_remote_rank FROM ops."Service checks";';
const detail='SELECT origin, note AS restore_detail\nFROM ops."Service checks"\nWHERE id = 2\nORDER BY id;';
const caret=detail.indexOf('2')+1;
const input=page=>page.getByRole('textbox',{name:'SQL 草稿'});
const tab=(page,name)=>page.getByRole('tab',{name,exact:true});
const switchTo=(page,name)=>page.getByRole('navigation',{name:'数据库连接'}).getByRole('button',{name,exact:true}).click();
const result=page=>page.getByRole('table',{name:'SQL 查询结果'});
const selection=editor=>editor.evaluate(el=>[el===document.activeElement,el.selectionStart,el.selectionEnd]);
function counters(psql,id){
  return psql(id,`SELECT coalesce(sum(calls) FILTER (WHERE query LIKE '%AS restore_baseline%'),0),
    coalesce(sum(calls) FILTER (WHERE query LIKE '%AS restore_%_rank%'),0),
    coalesce(sum(calls) FILTER (WHERE query LIKE '%AS restore_detail%'),0)
    FROM pg_stat_statements WHERE userid='browser'::regrole`);
}
async function rename(page,name){
  await page.getByRole('button',{name:'重命名查询标签'}).click();
  const field=page.getByRole('textbox',{name:'查询标签名称'});
  await field.fill(name);await field.press('Enter');
}
export async function prepareTabs(page,psql,local,remote){
  await mkdir(shots,{recursive:true});
  const editor=input(page);
  for(const [name,draft] of [[localName,localDraft],[remoteName,remoteDraft]]){
    await switchTo(page,name);await page.getByRole('button',{name:'SQL 查询',exact:true}).click();
    await rename(page,'失败排行');await editor.fill(baseline);await editor.press('Meta+Enter');
    await result(page).getByRole('columnheader',{name:'restore_baseline'}).waitFor();
    await editor.fill(draft);
  }
  await page.getByRole('button',{name:'新建查询标签'}).click();await rename(page,'请求明细');
  await editor.fill(detail);
  for(let i=caret;i<detail.length;i++)await page.keyboard.press('ArrowLeft');
  assert.deepEqual(await selection(editor),[true,caret,caret]);
  assert.deepEqual([counters(psql,local),counters(psql,remote)],['1|0|0','1|0|0']);
}
export async function verifyRestoredTabs(page,psql,local,remote){
  const editor=input(page);
  await page.getByRole('heading',{name:remoteName,exact:true}).waitFor();
  await editor.waitFor();
  assert.deepEqual(await page.getByRole('tab').allTextContents(),['失败排行','请求明细']);
  assert.equal(await tab(page,'请求明细').getAttribute('aria-selected'),'true');
  assert.equal(await editor.inputValue(),detail);
  assert.deepEqual(await selection(editor),[true,caret,caret]);
  assert.equal(await result(page).count(),0);
  await page.locator('.db-page').screenshot({caret:'initial',path:path.join(shots,'remote.png')});
  await page.keyboard.insertText('1');
  const edited=detail.replace('id = 2','id = 21');
  assert.equal(await editor.inputValue(),edited);
  await tab(page,'失败排行').click();assert.equal(await editor.inputValue(),remoteDraft);
  await tab(page,'请求明细').click();
  await switchTo(page,localName);await editor.waitFor();
  assert.deepEqual(await page.getByRole('tab').allTextContents(),['失败排行']);
  assert.equal(await editor.inputValue(),localDraft);
  await page.locator('.db-page').screenshot({path:path.join(shots,'local.png')});
  await switchTo(page,remoteName);await editor.waitFor();
  assert.equal(await editor.inputValue(),edited);
  assert.deepEqual(await selection(editor),[true,caret+1,caret+1]);
  assert.deepEqual([counters(psql,local),counters(psql,remote)],['1|0|0','1|0|0']);
  await page.keyboard.press('Meta+Enter');
  await result(page).getByRole('cell',{name:'check 21',exact:true}).waitFor();
  assert.deepEqual(await result(page).locator('tbody td').allTextContents(),['REMOTE','check 21']);
  assert.deepEqual([counters(psql,local),counters(psql,remote)],['1|0|0','1|0|1']);
  await page.locator('.db-page').screenshot({path:path.join(shots,'executed.png')});
  console.log(`PASS: normal relaunch restored SSH inventory, both ordered tabs and caret ${caret}. Typed 1 at the caret, id 2 → 21. Local inventory retained only its own rank. Baseline calls stayed 1/1, rank drafts 0/0, detail 0/0 → 0/1 after Cmd+Enter.`);
}
