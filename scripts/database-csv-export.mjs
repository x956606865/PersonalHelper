import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdir,stat} from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

export const readCsv=file=>JSON.parse(execFileSync('python3',['-c',`
import csv, json, sys
with open(sys.argv[1], encoding="utf-8", newline="") as f:
    print(json.dumps(list(csv.reader(f, strict=True))))
`,file],{encoding:'utf8'}));

export async function chooseDestination(app,file,expectedName){
  // Substitute only the OS file selection. The packaged app serializes and writes the file.
  await app.evaluate(({dialog},{file,expectedName})=>{
    const original=dialog.showSaveDialog;
    dialog.showSaveDialog=async (_window,options)=>{
      dialog.showSaveDialog=original;
      if(options.defaultPath!==expectedName)throw new Error('Unexpected default file name: '+options.defaultPath);
      return {canceled:!file,filePath:file};
    };
  },{file,expectedName});
}

export async function verifyCsvExport(app,page,psql,local,remote,root){
  const shots=path.resolve('docs/plans/assets/database-postgres/csv-export');
  await mkdir(shots,{recursive:true});
  const columns=['服务,名称','失败次数','备注 "原文"'];
  const records=Array.from({length:80},(_,index)=>{
    const n=80-index;
    return ['服务,'+n,String(n),'第 '+n+' 条："上游", "超时"'+(n%2?'\n':'\r\n')+'等待重试'];
  });
  psql(remote,`CREATE TABLE ops.csv_failures AS SELECT '服务,' || n AS service, n AS failures,
    '第 ' || n || ' 条："上游", "超时"' || CASE WHEN n%2=1 THEN chr(10) ELSE chr(13)||chr(10) END || '等待重试' AS note
    FROM generate_series(1,80) n; GRANT SELECT ON ops.csv_failures TO browser`);
  const ranking=`SELECT service AS "服务,名称", failures AS "失败次数", note AS "备注 ""原文"""
FROM ops.csv_failures ORDER BY failures DESC`;
  const draft="SELECT '草稿尚未执行' AS export_draft";
  const slow='SELECT pg_sleep(90) AS csv_detail_wait';
  const pid=()=>psql(remote,`SELECT pid FROM pg_stat_activity WHERE application_name='reiPanel SQL' AND state='active' AND query='${slow}'`);
  const calls=(id,fragment)=>Number(psql(id,`SELECT coalesce(sum(calls),0) FROM pg_stat_statements
    WHERE userid='browser'::regrole AND query LIKE '%${fragment}%'`));
  const button=name=>page.getByRole('button',{name,exact:true});
  const panel=page.getByRole('tabpanel');
  const editor=panel.getByRole('textbox',{name:'SQL 草稿'});
  const rename=async name=>{
    await button('重命名查询标签').click();
    const field=page.getByRole('textbox',{name:'查询标签名称'});
    await field.fill(name);await field.press('Enter');
  };
  const file=path.join(root,'失败排行.csv');
  await button('SQL 查询').click();await rename('失败排行');
  await editor.fill(ranking);await editor.press('Meta+Enter');
  await panel.getByText('返回 80 行',{exact:true}).waitFor();
  const table=panel.getByRole('table',{name:'SQL 查询结果'});
  assert.deepEqual(await table.getByRole('columnheader').allTextContents(),columns);
  assert.deepEqual(await table.locator('tbody tr').evaluateAll(rows=>rows.map(row=>Array.from(row.cells,c=>c.textContent))),records);
  await editor.fill(draft);
  await button('新建查询标签').click();await rename('请求明细');
  await editor.fill(slow);await editor.press('Meta+Enter');
  let originalPid='';
  for(let i=0;i<50 && !originalPid;i++){originalPid=pid();if(!originalPid)await delay(100);}
  assert.match(originalPid,/^\d+$/);
  await page.getByRole('tab',{name:'失败排行',exact:true}).click();
  const exportRows=button('导出这 80 行');
  assert.equal(calls(remote,'FROM ops.csv_failures'),1);
  await chooseDestination(app,'','失败排行.csv');await exportRows.click();
  await assert.rejects(stat(file),{code:'ENOENT'});
  await chooseDestination(app,file,'失败排行.csv');await exportRows.click();
  await page.getByText('已导出 80 行',{exact:true}).waitFor();
  assert.deepEqual(readCsv(file),[columns,...records]);
  assert.equal(await editor.inputValue(),draft);
  assert.equal(calls(remote,'FROM ops.csv_failures'),1);
  assert.equal(calls(remote,'AS export_draft'),0);
  assert.equal(calls(local,'FROM ops.csv_failures'),0);
  assert.equal(pid(),originalPid);
  await page.locator('.db-page').evaluate(el=>{el.scrollTop=0;});
  await page.locator('.db-page').screenshot({path:path.join(shots,'ranking.png')});
  await page.getByRole('tab',{name:/请求明细/}).click();
  assert.equal(await editor.inputValue(),slow);await button('取消查询').click();
  await panel.getByText('查询已取消',{exact:true}).waitFor();
  console.log(`PASS: CSV parser matched 3 headers and 80 × 3 ordered values, including LF and CRLF. Remote rank calls 1 → 1, edited draft 0, local rank 0, slow detail PID ${originalPid} → ${originalPid}. Cancelled save produced no file.`);
  await button('表浏览').click();
}
