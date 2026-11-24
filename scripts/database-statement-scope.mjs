import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import {readCsv,chooseDestination} from './database-csv-export.mjs';

export async function verifyStatementScope(app,page,psql,local,remote,root){
  const shots=path.resolve('docs/plans/assets/database-postgres/statement-scope');
  await mkdir(shots,{recursive:true});
  const first='SELECT min(id) AS scope_first FROM ops."Service checks";';
  const second='SELECT \'告警;仍在运行\' AS scope_second, max(id) AS last_id FROM ops."Service checks";';
  const third='SELECT origin AS scope_third FROM ops."Service checks" WHERE id = 1';
  const draft=[first,second,third+';'].join('\n\n');
  const counts=id=>psql(id,`SELECT coalesce(sum(calls) FILTER (WHERE query LIKE '%AS scope_first%'),0),
    coalesce(sum(calls) FILTER (WHERE query LIKE '%AS scope_second%'),0),
    coalesce(sum(calls) FILTER (WHERE query LIKE '%AS scope_third%'),0)
    FROM pg_stat_statements WHERE userid='browser'::regrole`);
  const button=name=>page.getByRole('button',{name,exact:true});
  const editor=page.getByRole('textbox',{name:'SQL 草稿'});
  const result=page.getByRole('table',{name:'SQL 查询结果'});
  await button('SQL 查询').click();await editor.fill(draft);
  await editor.press('Meta+ArrowUp');await editor.press('ArrowDown');await editor.press('ArrowDown');
  for(let i=0;i<second.indexOf(';')+1;i++)await editor.press('ArrowRight');
  assert.equal(await editor.evaluate(el=>el.selectionStart),draft.indexOf('仍'));
  await button('查看计划').click();await page.getByRole('table',{name:'计划节点'}).waitFor();
  assert.equal(counts(remote),'0|0|0');
  await editor.press('Meta+Enter');await result.getByRole('cell',{name:'告警;仍在运行'}).waitFor();
  assert.deepEqual(await result.locator('tbody td').allTextContents(),['告警;仍在运行','53']);
  assert.equal(counts(remote),'0|1|0');
  await page.locator('.db-page').screenshot({caret:'initial',path:path.join(shots,'caret.png')});

  await editor.press('Meta+ArrowDown');await editor.press('ArrowLeft');await editor.press('Meta+Shift+ArrowLeft');
  assert.equal(await editor.evaluate(el=>el.value.slice(el.selectionStart,el.selectionEnd)),third);
  await page.getByRole('button',{name:/执行选区/}).waitFor();
  await editor.press('Meta+Enter');await result.getByRole('cell',{name:'REMOTE',exact:true}).waitFor();
  assert.equal(counts(remote),'0|1|1');assert.equal(counts(local),'0|0|0');
  assert.equal(await editor.inputValue(),draft);
  await page.locator('.db-page').screenshot({path:path.join(shots,'selection.png')});
  await button('执行历史').click();
  const dialog=page.getByRole('dialog',{name:'SQL 执行历史'});
  const entries=dialog.getByRole('table',{name:'SQL 执行记录'}).locator('tbody tr td:first-child button');
  await entries.first().waitFor();assert.deepEqual(await entries.allTextContents(),[third,second]);
  await dialog.screenshot({path:path.join(shots,'history.png')});await page.keyboard.press('Escape');

  // The displayed result still belongs to the selected third query after moving to the first.
  await editor.press('Meta+ArrowUp');
  const file=path.join(root,'scope.csv');
  await chooseDestination(app,file,'查询 1.csv');await button('重跑原查询并导出全部…').click();
  await page.getByText('已导出全部 1 行',{exact:true}).waitFor();
  assert.deepEqual(readCsv(file),[['scope_third'],['REMOTE']]);
  assert.equal(counts(remote),'0|1|2');
  // The execute button uses the exact selected text, even when it is inside a larger query.
  const inner="SELECT '仅选区' AS picked";
  await editor.fill('SELECT ('+inner+') AS outer_col;');
  await editor.press('Meta+ArrowLeft');
  for(let i=0;i<8;i++)await editor.press('ArrowRight');
  for(let i=0;i<inner.length;i++)await editor.press('Shift+ArrowRight');
  await page.getByRole('button',{name:/执行选区/}).click();
  await result.getByRole('columnheader',{name:'picked',exact:true}).waitFor();
  const quoted=`/* 外层 /* 内层 ; */ 仍是注释 ; */
SELECT $tag$甲;乙$tag$ AS "有;分号", E'it\\'s;ok' AS note;`;
  await editor.fill(first+'\n'+quoted+'\n'+third+';');
  await editor.press('Meta+ArrowDown');await editor.press('Meta+ArrowLeft');await editor.press('ArrowLeft');
  await editor.press('Meta+Enter');
  await result.getByRole('columnheader',{name:'有;分号'}).waitFor();
  assert.deepEqual(await result.locator('tbody td').allTextContents(),['甲;乙',"it's;ok"]);
  await button('表浏览').click();
  console.log('PASS: SSH cursor and selection execution counts 0/1/1 (local 0/0/0), two exact history entries; EXPLAIN ran none, CSV reran only the third SQL, click executed only the selected inner query.');
}
