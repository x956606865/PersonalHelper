import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';

export async function verifyCompletion(page,psql,local,remote){
  const shots=path.resolve('docs/plans/assets/database-postgres/sql-completion');
  await mkdir(shots,{recursive:true});
  const button=name=>page.getByRole('button',{name,exact:true});
  const editor=page.getByRole('textbox',{name:'SQL 草稿'});
  const list=page.getByRole('listbox',{name:'SQL 补全候选'});
  const option=name=>list.getByRole('option',{name,exact:true});
  const selected=()=>list.getByRole('option',{selected:true}).getAttribute('aria-label');
  const open=async name=>{
    await button(name).click();await button('SQL 查询').click();await editor.waitFor();
  };
  const counts=()=>[local,remote].map(id=>Number(psql(id,`SELECT coalesce(sum(calls),0) FROM pg_stat_statements
    WHERE userid='browser'::regrole AND query ILIKE '%SELECT d.id%FROM ops.deployments AS d%WHERE d.region%'`)));
  const tableDraft='SELECT d.id\nFROM ops.';
  const condition=' AS d\nWHERE d.';
  await open('远端预发布库');
  await editor.fill(tableDraft.slice(0,-1));await editor.press('.');
  await option('deployments').waitFor();
  const first=await selected();await editor.press('ArrowDown');assert.notEqual(await selected(),first);
  await editor.press('ArrowUp');assert.equal(await selected(),first);
  await editor.press('Escape');await list.waitFor({state:'hidden'});assert.equal(await editor.inputValue(),tableDraft);
  await editor.pressSequentially('de');assert.equal(await list.getByRole('option').count(),1);
  await editor.press('Tab');assert.equal(await editor.inputValue(),tableDraft+'deployments');
  await editor.pressSequentially(' AS d');await editor.press('Enter');await editor.pressSequentially('WHERE d.');
  await option('region').waitFor();assert.equal(await option('local_note').count(),0);
  await page.locator('.db-page').screenshot({path:path.join(shots,'remote.png')});
  await editor.press('r');await editor.press('Tab');await editor.pressSequentially(" = 'east'");
  assert.equal(await editor.inputValue(),tableDraft+'deployments'+condition+"region = 'east'");
  assert.deepEqual(counts(),[0,0]);await editor.press('Meta+Enter');
  await page.getByRole('table',{name:'SQL 查询结果'}).getByRole('cell',{name:'42',exact:true}).waitFor();assert.deepEqual(counts(),[0,1]);

  await open('本机开发库');await editor.fill(tableDraft+'deployments'+condition);
  await option('local_note').waitFor();assert.equal(await option('region').count(),0);
  await page.locator('.db-page').screenshot({path:path.join(shots,'local.png')});
  // Match a quoted identifier in the middle of a draft, with the suffix intact.
  await editor.fill('SELECT * FROM ops. WHERE id=1');
  await editor.evaluate(el=>el.setSelectionRange(18,18));await editor.press('s');
  await option('Service checks').click();
  assert.equal(await editor.inputValue(),'SELECT * FROM ops."Service checks" WHERE id=1');
  assert.equal(await editor.evaluate(el=>el.selectionStart),'SELECT * FROM ops."Service checks"'.length);
  for(const [remainingName,tail] of [
    ['', ' WHERE id=1; SELECT 2;'],
    ['', ' WHERE "status" = 1;'],
    ['ervice checks"', ' WHERE "status" = 1;'],
  ]){
    await editor.fill('SELECT * FROM ops.'+remainingName+tail);
    await editor.evaluate(el=>el.setSelectionRange(18,18));await page.keyboard.insertText('"S');
    await option('Service checks').waitFor();await editor.press('Tab');
    assert.equal(await editor.inputValue(),'SELECT * FROM ops."Service checks"'+tail);
  }
  await editor.fill("-- FROM ops.");assert.equal(await list.count(),0);
  await editor.fill("SELECT 'FROM ops.");assert.equal(await list.count(),0);

  psql(remote,'ALTER TABLE ops.deployments ADD COLUMN "release tag" text');
  await open('远端预发布库');await button('表浏览').click();await button('刷新 Schema 结构').click();
  await button('deployments').dblclick();await button('列结构').click();
  await page.getByRole('table',{name:'列结构'}).getByRole('cell',{name:'release tag',exact:true}).waitFor();
  await button('SQL 查询').click();await editor.fill(tableDraft+'deployments'+condition+'re');
  await option('release tag').waitFor();await editor.press('l');await editor.press('Tab');
  assert.equal(await editor.inputValue(),tableDraft+'deployments'+condition+'"release tag"');
  await open('本机开发库');await editor.fill(tableDraft+'deployments'+condition);
  await option('local_note').waitFor();assert.equal(await option('release tag').count(),0);assert.deepEqual(counts(),[0,1]);
  await button('表浏览').click();
  console.log('PASS: table/alias column completion, keyboard selection, Escape, Tab and mouse insertion, preserved cursor/suffix, SSH/local isolation, refreshed quoted column and 0/1 query executions');
}
