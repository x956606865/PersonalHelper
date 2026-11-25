import {selectExample} from './http-example-tree.mjs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {mkdir,mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';

const dir=await mkdtemp(path.join(tmpdir(),'rei-openapi-json-upload-'));
const shots=path.resolve('docs/plans/assets/http-openapi-multipart-json');
const fileName='库存 清单.csv';
const fileBytes=Buffer.from('sku,仓位\n零件-42,A3\n');
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const metadata={warehouse:'北仓',batch:42};
const lines=[{sku:'A-73',count:2},{sku:'B-42',count:0}];
let requests=0,app,received;
const server=createServer(async(req,res)=>{
  requests++;
  try{
    assert.equal(req.method,'POST');assert.equal(req.url,'/inventory/import');
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const raw=Buffer.concat(chunks),type=req.headers['content-type'];
    const boundary=/boundary=([^;]+)/.exec(type)[1];
    const headers=raw.toString('utf8').split('--'+boundary).slice(1,-1).map(part=>part.trimStart().split('\r\n\r\n')[0]);
    for(const key of ['metadata','lines']){
      const matched=headers.filter(header=>header.includes('name="'+key+'"'));
      assert.equal(matched.length,1);
      assert.match(matched[0],/\r\nContent-Type: application\/json(?:\r\n|$)/i);
      assert.doesNotMatch(matched[0],/filename=/i);
    }
    const form=await new Response(raw,{headers:{'Content-Type':type}}).formData();
    assert.deepEqual([...form.keys()],['file','metadata','lines','tag','tag']);
    const file=form.get('file');
    received={name:file.name,sha256:sha(Buffer.from(await file.arrayBuffer())),metadata:JSON.parse(form.get('metadata')),
      lines:JSON.parse(form.get('lines')),tags:form.getAll('tag')};
    res.writeHead(201,{'Content-Type':'text/plain; charset=utf-8'});res.end('已接收 2 条库存明细');
  }catch(error){res.statusCode=400;res.end(String(error));}
});
try{
  await mkdir(shots,{recursive:true});await writeFile(path.join(dir,fileName),fileBytes);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const document={openapi:'3.1.0',info:{title:'库存管理',version:'1.0'},servers:[{url:'http://127.0.0.1:'+server.address().port}],
    components:{schemas:{Metadata:{type:'object',properties:{warehouse:{type:'string'},batch:{type:'integer'}},examples:[{warehouse:'默认仓',batch:1}]}}},
    paths:{'/inventory/import':{post:{summary:'导入库存清单',requestBody:{required:true,content:{'multipart/form-data':{
      schema:{type:'object',required:['file','metadata','lines'],properties:{file:{type:'string',format:'binary'},
        metadata:{$ref:'#/components/schemas/Metadata'},lines:{type:'array',items:{type:'object',properties:{sku:{type:'string'},count:{type:'integer'}}}},
        tag:{type:'array',items:{type:'string'},examples:[['入库','复核']]},extra:{type:'object',properties:{note:{type:'string'}}}}},
      encoding:{metadata:{contentType:'application/json'},lines:{contentType:'application/json'}},
      examples:{upload:{summary:'北仓入库',value:{metadata,lines}},empty:{summary:'空明细',value:{lines:[]}}}
    }}},responses:{201:{description:'已导入'}}}}}};
  const spec=path.join(dir,'inventory.json');await writeFile(spec,JSON.stringify(document));
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+path.join(dir,'profile'),'--use-mock-keychain']});
  const page=await app.firstWindow();page.setDefaultTimeout(9000);await page.emulateMedia({reducedMotion:'reduce'});
  const button=name=>page.getByRole('button',{name,exact:true});
  const dialog=page.getByRole('dialog');
  await button('接口').click();await button('导入请求').click();await dialog.getByLabel('接口文件').setInputFiles(spec);
  await button('导入 1 条请求').click();await dialog.waitFor({state:'hidden'});
  await button('POST 导入库存清单').click();await button('请求体').click();
  const json=async n=>JSON.parse(await page.getByLabel('JSON 值 '+n,{exact:true}).inputValue());
  assert.deepEqual(await json(2),metadata);assert.deepEqual(await json(3),lines);
  assert.equal(await page.getByLabel('启用表单字段 6').isChecked(),false);assert.deepEqual(await json(6),{});
  assert.equal(await button('发送').isEnabled(),false);
  await selectExample(page,'空明细');
  assert.deepEqual(await json(2),{warehouse:'默认仓',batch:1});assert.deepEqual(await json(3),[]);
  await selectExample(page,'北仓入库');
  assert.deepEqual(await json(2),metadata);assert.deepEqual(await json(3),lines);
  const session=await page.context().newCDPSession(page);
  try{
    const {root}=await session.send('DOM.getDocument');
    const {nodeId}=await session.send('DOM.querySelector',{nodeId:root.nodeId,selector:'input[aria-label="选择文件 1"]'});
    await session.send('DOM.setFileInputFiles',{nodeId,files:[path.join(dir,fileName)]});
  }finally{await session.detach();}
  await page.getByText(fileName,{exact:true}).waitFor();
  await button('预览请求').click();
  for(const [key,value] of Object.entries({metadata,lines})){
    const field=dialog.locator('dl>div').filter({has:page.getByText(key,{exact:true})}).locator('dd');
    assert.deepEqual(JSON.parse((await field.textContent()).replace(/^JSON · /,'')),value);
  }
  await page.mouse.move(10,20);await dialog.screenshot({path:path.join(shots,'preview.png')});
  await button('返回编辑').click();assert.equal(requests,0);
  await button('发送').click();await page.getByText('201 Created',{exact:true}).waitFor();
  assert.equal(requests,1);
  assert.deepEqual(received,{name:fileName,sha256:sha(fileBytes),metadata,lines,tags:['入库','复核']});
  await button('实际请求').click();const parts=page.getByRole('table',{name:'已发送表单'});
  assert.equal(await parts.getByRole('row').count(),5);
  await parts.scrollIntoViewIfNeeded();await page.locator('main.http-page').screenshot({path:path.join(shots,'sent.png')});
  assert.equal(requests,1);console.log(JSON.stringify({beforeSend:0,afterSend:requests,...received},null,2));
}finally{
  try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(dir,{recursive:true,force:true});}
}
