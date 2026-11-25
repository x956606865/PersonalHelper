import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import path from 'node:path';
import {openTerminalTool} from './terminal-tool-picker.mjs';

export async function verifyPathProxy({panel,page,https,domain}) {
  const shots=path.resolve('docs/plans/assets/macos-terminal/nginx-path-proxy');
  await mkdir(shots,{recursive:true});
  const button=name=>panel.getByRole('button',{name,exact:true});
  const applyPreview=async()=>{
    await button('检查并应用').click();
    await button('预览配置').waitFor();
  };
  const reopen=async()=>{
    await button('关闭').click();await openTerminalTool(page,'Nginx 管理');
    await button(domain).click();
    await panel.locator('.nginx-site[aria-pressed=true]:enabled').waitFor();
  };
  await reopen();
  await panel.getByLabel('站点类型').selectOption('static');
  await panel.getByLabel('站点目录').fill('/srv/www/frontend');
  await panel.getByRole('checkbox',{name:/单页应用回退/}).check();
  await button('添加路径代理').click();
  await panel.getByLabel('路径前缀').fill('/api');
  await panel.getByLabel('代理上游').fill('http://127.0.0.1:3000/');
  await button('预览配置').click();
  assert.equal(https('/orders/42'),'NODE-B /orders/42|200');
  await applyPreview();
  async function verifyMode(strip){
    const orders='/orders/42?detail=1';
    assert.equal(https('/orders/42'),'SPA-B|200');
    assert.equal(https('/api'+orders),'NODE-B '+(strip?'':'/api')+orders+'|200');
    assert.equal(https('/api?tag=a&tag=b'),'NODE-B '+(strip?'/':'/api')+'?tag=a&tag=b|200');
    assert.equal(https('/api/report.json'),'NODE-B '+(strip?'':'/api')+'/report.json|200');
    const missing=(strip?'':'/api')+'/missing?detail=1';
    assert.equal(https('/api/missing?detail=1'),JSON.stringify({error:'NOT_FOUND',url:missing})+'|404');
    assert.equal(https('/apiary/42'),'SPA-B|200');
  }
  await verifyMode(false);
  await reopen();
  assert.equal(await panel.getByLabel('路径前缀').inputValue(),'/api/');
  assert.equal(await panel.getByLabel('转发方式').inputValue(),'keep');
  await panel.getByLabel('转发方式').selectOption('strip');await button('预览配置').click();
  await verifyMode(false);await applyPreview();await verifyMode(true);
  await reopen();
  assert.equal(await panel.getByLabel('转发方式').inputValue(),'strip');
  await panel.screenshot({path:path.join(shots,'site.png')});
  await panel.locator('.nginx-route').screenshot({path:path.join(shots,'rule.png')});
  await button('停用站点').click();await button('启用站点').waitFor();
  assert.match(https('/api/orders/42'),/\|503$/);
  await button('启用站点').click();await button('停用站点').waitFor();await verifyMode(true);
  await panel.getByLabel('路径前缀').fill('/.well-known/acme-challenge/');
  await button('预览配置').click();await panel.getByRole('alert').filter({hasText:'证书验证'}).waitFor();
  await button('移除路径代理').click();await button('预览配置').click();await applyPreview();
  assert.equal(https('/api/orders/42'),'SPA-B|200');await reopen();await button('添加路径代理').waitFor();
  console.log(JSON.stringify({pathProxy:'passed',frontend:'SPA-B',keep:'/api/orders/42?detail=1',strip:'/orders/42?detail=1',backendError:404,disabled:503,removed:true}));
}
