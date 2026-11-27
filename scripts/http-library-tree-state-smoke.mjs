import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const profile=await mkdtemp(path.join(tmpdir(),'rei-http-tree-'));
const shots=path.resolve('docs/plans/assets/http-library-tree-state');
const executablePath=path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel');
const otherId=randomUUID();
let app,page;
async function launch(){
  app=await _electron.launch({executablePath,args:['--core-user-data='+profile,'--use-mock-keychain']});
  page=await app.firstWindow();
  page.setDefaultTimeout(10000);
  await page.emulateMedia({reducedMotion:'reduce'});
}
const library=()=>page.getByRole('complementary',{name:'已保存请求'});
const button=name=>library().getByRole('button',{name,exact:true});
const picker=()=>library().getByLabel('接口所属项目');
async function expanded(name,expected){
  await button(name).waitFor();
  assert.equal(await button(name).getAttribute('aria-expanded'),String(expected),name);
}
async function screenshot(filename){
  await page.mouse.move(1,1);
  await library().screenshot({path:path.join(shots,filename+'.png')});
}
try{
  await mkdir(shots,{recursive:true});
  await launch();
  await page.evaluate(async other=>{
    const api=window.reiPanel;
    await api.projects.create({id:other,name:'库存项目',category:'software'});
    for(const client of [api.http,api.httpForProject(other)]){
      const root=await client.createFolder(null,'业务接口');
      const orders=await client.createFolder(root.id,'订单');
      await client.createFolder(null,'运维接口');
      await client.save({id:crypto.randomUUID(),folderId:orders.id,name:'查订单',request:{method:'GET',url:'/orders',headers:[],body:''},
        examples:[{id:crypto.randomUUID(),name:'成功',query:'',body:'',contentType:'text/plain'}]});
    }
  },otherId);
  await page.getByRole('button',{name:'接口',exact:true}).click();
  const firstId=await picker().inputValue();
  await button('展开示例 · 查订单').click();
  await button('订单').click();
  await button('业务接口').click();
  await button('运维接口').click();
  const search=library().getByRole('searchbox');
  await search.fill('/orders');
  await button('展开示例 · 查订单').click();
  await button('收起示例 · 查订单').click();
  await search.fill('');
  await expanded('业务接口',false);
  await picker().selectOption(otherId);
  await expanded('业务接口',true);
  await button('运维接口').click();
  await picker().selectOption(firstId);
  await expanded('业务接口',false);
  await app.close();app=undefined;
  await launch();
  await page.getByRole('button',{name:'接口',exact:true}).click();
  await expanded('业务接口',false);await expanded('运维接口',false);
  await screenshot('reopened');
  await button('业务接口').click();
  await expanded('订单',false);
  await button('订单').click();
  await expanded('收起示例 · 查订单',true);
  await button('成功').waitFor();
  await screenshot('nested');
  await picker().selectOption(otherId);
  await expanded('业务接口',true);await expanded('运维接口',false);await expanded('订单',true);
  await expanded('展开示例 · 查订单',false);
  console.log('PASS: both roots collapsed on restart, nested folder and example choices restored, search and second project isolated.');
}finally{
  try{await app?.close();}finally{await rm(profile,{recursive:true,force:true});}
}
