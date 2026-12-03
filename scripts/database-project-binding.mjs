import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';

const assets=path.resolve('docs/plans/assets/database-project-binding');
export async function seed(page){
  await mkdir(assets,{recursive:true});
  await page.evaluate(async()=>{
    for(const name of ['订单平台','库存平台']){
      const result=await window.reiPanel.projects.create({id:crypto.randomUUID(),name,category:'software'});
      if(!result.ok)throw Error(result.error.message);
    }
  });
}

export async function selectOnCreate(dialog,ssh){
  const select=dialog.getByLabel('所属项目');
  assert.equal(await select.inputValue(),'');
  if(ssh)await select.selectOption({label:'订单平台'});
}

async function edit(page){
  await page.getByRole('button',{name:'编辑连接'}).click();
  return page.getByRole('dialog',{name:'编辑数据库连接'});
}
export async function rebind(page,backendPids){
  await page.locator('.db-identity').getByText('订单平台',{exact:true}).waitFor();
  const before=backendPids();
  assert.match(before,/^\d+$/);
  const dialog=await edit(page);
  await dialog.getByLabel('所属项目').selectOption({label:'库存平台'});
  await dialog.screenshot({path:path.join(assets,'edit.png')});
  await dialog.getByRole('button',{name:'保存连接'}).click();
  await page.locator('.db-identity').getByText('库存平台',{exact:true}).waitFor();
  await page.getByRole('table',{name:'数据预览'}).locator('tbody tr').first().getByText('11',{exact:true}).waitFor();
  assert.equal(backendPids(),before);
  await page.locator('.db-browser').screenshot({path:path.join(assets,'connection.png')});
  console.log('PASS: reassigned SSH connection on page two, retained PostgreSQL backend PID',before);
}

export async function verifyRestart(page,local,remote){
  const nav=page.getByRole('navigation',{name:'数据库连接'});
  await nav.getByRole('button',{name:local,exact:true}).click();
  let dialog=await edit(page);
  assert.equal(await dialog.getByLabel('所属项目').inputValue(),'');
  await dialog.getByRole('button',{name:'取消'}).click();
  await nav.getByRole('button',{name:remote,exact:true}).click();
  await page.locator('.db-identity').getByText('库存平台',{exact:true}).waitFor();
  dialog=await edit(page);
  assert.equal(await dialog.getByLabel('所属项目').locator('option:checked').innerText(),'库存平台');
  await dialog.getByLabel('所属项目').selectOption('');
  await dialog.getByRole('button',{name:'保存连接'}).click();
  await dialog.waitFor({state:'hidden'});
  const {profiles}=await page.evaluate(()=>window.reiPanel.database.request({kind:'list'}));
  assert.equal(profiles.length,2);
  assert.ok(profiles.every(p=>p.projectId===undefined));
  console.log('PASS: local connection independent, SSH project persisted across restart and can be cleared');
}
