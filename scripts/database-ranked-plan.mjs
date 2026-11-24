import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';

export async function verifyRankedPlan(page,psql,local,remote){
  const sql='SELECT duration_ms FROM ops.request_samples WHERE request_key = $1';
  const shots=path.resolve('docs/plans/assets/database-postgres/ranked-plan');
  await mkdir(shots,{recursive:true});
  const targets=[
    {id:local,name:'本机开发库',scan:'Seq Scan',index:'—',shot:'local'},
    {id:remote,name:'远端预发布库',scan:'Index Scan',index:'request_samples_key_idx',shot:'remote'},
  ];
  const nav=page.getByRole('navigation',{name:'数据库连接'});
  const button=(name)=>page.getByRole('button',{name,exact:true});
  const panel=page.getByRole('region',{name:'SQL 耗时排行',exact:true});
  const editor=page.getByRole('textbox',{name:'SQL 草稿'});
  const dialog=page.getByRole('dialog',{name:'预计执行计划'});
  const current=async name=>{
    await nav.getByRole('button',{name,exact:true}).click();
    await page.getByRole('heading',{name,exact:true}).waitFor();
  };
  const counts=()=>targets.map(({id})=>Number(psql(id,`SELECT coalesce(sum(calls),0) FROM pg_stat_statements
    WHERE userid='browser'::regrole AND dbid=(SELECT oid FROM pg_database WHERE datname=current_database())
      AND query='${sql}'`)));
  const draft=name=>"SELECT '"+name+"' AS pending;";
  for(const {id,name} of targets){
    psql(id,`CREATE TABLE ops.request_samples AS SELECT i AS request_key, i%1000 AS duration_ms FROM generate_series(1,120000) i;
      GRANT SELECT ON ops.request_samples TO browser`);
    if(id===remote)psql(id,'CREATE INDEX request_samples_key_idx ON ops.request_samples(request_key)');
    psql(id,'ANALYZE ops.request_samples');
    await current(name);await button('SQL 查询').click();await editor.fill(draft(name));
    await button('SQL 耗时排行').click();await button('开始观测').click();
    await panel.getByText(/观测中 ·/).waitFor();
  }
  assert.deepEqual(counts(),[0,0]);
  for(const {id} of targets){
    const result=execFileSync('docker',['exec','-i',id,'psql','-XAt','-U','postgres','-d','inventory','-v','ON_ERROR_STOP=1'],
      {input:'SET ROLE browser;\n'+sql+'\n\\bind 74618\n\\g\n',encoding:'utf8'});
    assert.match(result,/^618$/m);
  }
  assert.deepEqual(counts(),[1,1]);
  for(const {name,scan,index,shot} of targets){
    await current(name);await button('结束观测').click();
    const interval=panel.getByText(/区间排行 ·/);
    await interval.waitFor();
    const ranking=panel.getByRole('table',{name:'SQL 耗时排行'});
    const before=await ranking.innerText(),period=await interval.innerText();
    await ranking.getByRole('button',{name:sql,exact:true}).click();
    const detail=panel.getByRole('region',{name:'SQL 文本'});
    await detail.getByRole('button',{name:'查看计划'}).click();
    await dialog.getByText(name+' · inventory',{exact:true}).waitFor();
    const value=dialog.getByRole('textbox',{name:'$1 示例值'});
    await dialog.getByText('$1 · integer',{exact:true}).waitFor();
    if(shot==='local'){
      await value.fill('abc');await dialog.getByRole('button',{name:'生成计划'}).click();
      await dialog.getByRole('alert').waitFor();
    }
    await value.fill('74618');await dialog.getByRole('button',{name:'生成计划'}).click();
    const row=dialog.getByRole('table',{name:'计划节点'}).locator('tbody tr');
    await row.first().waitFor();
    assert.deepEqual(await row.locator('td').allTextContents(),[scan,'ops.request_samples',index,'1']);
    assert.deepEqual(counts(),[1,1]);
    await page.screenshot({path:path.join(shots,shot+'.png')});
    await dialog.getByRole('button',{name:'返回排行'}).click();
    assert.equal(await interval.innerText(),period);assert.equal(await ranking.innerText(),before);
    assert.equal(await detail.locator('pre').innerText(),sql);
    await button('SQL 查询').click();assert.equal(await editor.inputValue(),draft(name));
    await button('SQL 耗时排行').click();await interval.waitFor();
  }
  await button('查看累计排行').click();
  await panel.getByRole('searchbox',{name:'SQL 片段'}).fill('ops.request_samples WHERE request_key');
  await button('查找').click();
  await panel.getByRole('button',{name:sql,exact:true}).click();
  await button('查看计划').click();await dialog.getByRole('textbox',{name:'$1 示例值'}).fill('74618');
  await dialog.getByRole('button',{name:'生成计划'}).click();
  await dialog.getByRole('cell',{name:'request_samples_key_idx',exact:true}).waitFor();
  await page.keyboard.press('Escape');await dialog.waitFor({state:'hidden'});
  assert.deepEqual(counts(),[1,1]);
  await button('表浏览').click();
  console.log('PASS: ranked SQL with bound $1=74618; local Seq Scan and SSH Index Scan on request_samples_key_idx; estimated rows 1 each; target calls 1/1 before and after; interval, selected SQL and both drafts retained');
}
