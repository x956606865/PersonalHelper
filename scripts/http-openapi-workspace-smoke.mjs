import {selectExample} from './http-example-tree.mjs';
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {_electron} from 'playwright-core';
import {chooseDestination} from './database-csv-export.mjs';

const root=await mkdtemp(path.join(tmpdir(),'rei-api-workspace-'));
const shots=path.resolve('docs/plans/assets/http-openapi-workspace');
const docFile=path.join(root,'orders.json'),exported=path.join(root,'export.json');
const token=randomUUID(),authId=randomUUID();
const note='两份部署清单',files=[['部署 清单.txt',Buffer.from('中文\n清单')],['data.bin',Buffer.from([0,255,7])]];
const hash=value=>createHash('sha256').update(value).digest('hex');
const hits=[];
const server=createServer(async(req,res)=>{
  const chunks=[];for await(const chunk of req)chunks.push(chunk);
  const bytes=Buffer.concat(chunks);
  const hit={method:req.method,url:req.url,headers:req.headers,bytes};
  hits.push(hit);
  if(req.headers['content-type']?.startsWith('multipart/')){
    const form=await new Response(bytes,{headers:{'content-type':req.headers['content-type']}}).formData();
    hit.fields=[];
    for(const [name,v] of form)hit.fields.push(typeof v==='string'?[name,v]:[name,v.name,hash(Buffer.from(await v.arrayBuffer()))]);
  }
  res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify({received:hits.length}));
});
const ref=name=>({$ref:'#/components/schemas/'+name});
const uploadPath='/orders/{id}/files';
function spec(base){
  const object=properties=>({type:'object',properties,required:Object.keys(properties)});
  const reply={description:'文件已接收',headers:{'X-Trace':{schema:{type:'string'}}},content:{'application/json':{schema:ref('Receipt'),example:{received:2}}}};
  return {openapi:'3.1.0',info:{title:'订单工作区',version:'1.0'},servers:[{url:base},{url:base+'/qa'}],
    components:{securitySchemes:{orderKey:{type:'apiKey',in:'query',name:'access_key'},sessionToken:{type:'http',scheme:'bearer'}},
      schemas:{Receipt:object({received:{type:'integer',description:'接收数量'}}),
        Base:object({sku:{type:'string',default:'SKU-42'}}),Shipping:{oneOf:[{title:'自取',...object({store:{type:'string',default:'A'}})},
          {title:'配送',...object({city:{type:'string',default:'台北'}})}]}}},
    security:[{orderKey:[]},{sessionToken:[]}],paths:{
      [uploadPath]:{parameters:[{in:'path',name:'id',required:true,schema:{type:'integer'},example:42}],
        post:{tags:['订单'],summary:'上传附件',description:'为订单选择一个或多个附件。',parameters:[
          {in:'query',name:'tag',schema:{type:'array',items:{type:'string'}},example:['a','b']},
          {in:'header',name:'X-Client',required:true,schema:{type:'string',enum:['desktop','qa']},example:'desktop'},
          {in:'cookie',name:'lang',schema:{type:'string'},example:'zh'}],
          requestBody:{content:{'multipart/form-data':{schema:object({note:{type:'string'},files:{type:'array',items:{type:'string',format:'binary'}}})},
            'application/octet-stream':{schema:{type:'string',format:'binary'}}}},responses:{200:reply,422:{description:'参数不合法'}}}},
      '/orders':{post:{tags:['订单'],summary:'创建订单',security:[],requestBody:{content:{'application/json':{schema:{allOf:[ref('Base'),object({shipping:ref('Shipping')})]}}}},responses:{201:reply}}},
      '/filter':{post:{tags:['订单'],summary:'筛选订单',security:[],requestBody:{content:{'application/x-www-form-urlencoded':{schema:object({status:{type:'string',enum:['open','closed']}})}}},responses:{200:reply}}},
    }};
}
let app,page;
const button=name=>page.getByRole('button',{name,exact:true});
const dlg=()=>page.getByRole('dialog');
const main=()=>page.locator('main.http-page:visible');
async function launch(profile){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+path.join(root,profile),'--use-mock-keychain']});
  page=await app.firstWindow();page.setDefaultTimeout(8000);
  await page.emulateMedia({reducedMotion:'no-preference',colorScheme:'light'});
  await page.evaluate(async({authId,token})=>window.reiPanel.http.saveEnvironment({id:authId,name:'本地测试',
    variables:[{key:'orderKey',value:token,secret:true},{key:'sessionToken',value:token,secret:true}]}),{authId,token});
  await button('接口').click();
}
async function quit(){const closed=app.waitForEvent('close');await app.evaluate(({app})=>app.quit()).catch(()=>{});await closed;app=undefined;}
async function load(f,n,previewShot){await button('导入请求').click();await dlg().getByLabel('接口文件').setInputFiles(f);
  if(previewShot){await button('导入 '+n+' 条请求').waitFor();await shot('import');}
  if(n)await button('导入 '+n+' 条请求').click();else{await button('导入 0 条请求').waitFor();await button('取消').click();}
  await dlg().waitFor({state:'hidden'});}
async function shot(name){await page.mouse.move(2,14);await page.locator('.toast:visible').last().waitFor({state:'hidden',timeout:6500});await main().screenshot({path:path.join(shots,name+'.png'),animations:'disabled'});}
async function pick(selector,paths){
  const cdp=await page.context().newCDPSession(page);
  try{const {root}=await cdp.send('DOM.getDocument');
    const {nodeId}=await cdp.send('DOM.querySelector',{nodeId:root.nodeId,selector});
    await cdp.send('DOM.setFileInputFiles',{nodeId,files:paths});
  }finally{await cdp.detach();}
}
async function setWindow(width,height){
  const win=await app.browserWindow(page);
  await win.evaluate((window,[w,h])=>window.setContentSize(w,h),[width,height]);
  await page.waitForFunction(w=>window.innerWidth===w,width);
}
try{
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port,specification=spec(base);
  await mkdir(shots,{recursive:true});await writeFile(docFile,JSON.stringify(specification));
  for(const [name,bytes] of files)await writeFile(path.join(root,name),bytes);
  await launch('first');await load(docFile,3,true);await button('POST 上传附件').click();
  await page.getByLabel('当前环境').selectOption(authId);
  await page.getByLabel('文本值 1').fill(note);
  assert.equal(await button('发送').isDisabled(),true);
  await pick('input[aria-label="选择文件 2"]',files.map(([name])=>path.join(root,name)));
  await page.getByText(files[1][0],{exact:true}).waitFor();
  await button('请求头').click();await button('请求头 X-Client 的定义').click();
  await page.getByRole('group',{name:'请求头 X-Client 的定义'}).getByRole('button',{name:'qa',exact:true}).click();
  await button('接口文档').click();await dlg().getByRole('button',{name:'用于草稿'}).nth(1).click();
  await button('请求体').click();assert.equal(await page.getByLabel('文本值 1').inputValue(),note);
  await button('请求设置').focus();await page.keyboard.press('Enter');await page.getByLabel('请求超时秒数').fill('12');
  await page.keyboard.press('Escape');assert.equal(await page.getByRole('group',{name:'请求设置'}).count(),0);
  assert.equal(hits.length,0);await shot('upload');
  await button('发送').click();await page.getByText('200 OK',{exact:true}).waitFor();
  assert.equal(hits.length,1);const hit=hits[0],url=new URL(hit.url,base);
  assert.equal(url.pathname,'/qa/orders/42/files');assert.deepEqual(url.searchParams.getAll('tag'),['a','b']);
  assert.deepEqual(url.searchParams.getAll('access_key'),[token]);assert.equal(hit.headers.cookie,'lang=zh');assert.equal(hit.headers['x-client'],'qa');
  assert.deepEqual(hit.fields,[['note',note],...files.map(([name,bytes])=>['files',name,hash(bytes)])]);
  await button('接口文档').click();await button('响应定义').click();await button('查看 Receipt').click();await dlg().getByText(/接收数量/).first().waitFor();
  await button('导出已导入接口…').focus();await page.keyboard.press('Tab');
  assert.equal(await dlg().getByRole('button',{name:'关闭',exact:true}).evaluate(el=>el===document.activeElement),true);
  await page.keyboard.press('Shift+Tab');
  assert.equal(await button('导出已导入接口…').evaluate(el=>el===document.activeElement),true);
  await dlg().getByRole('heading',{name:'上传附件 · 接口文档'}).click();
  await shot('documentation');await chooseDestination(app,exported,'订单工作区.openapi.json');await button('导出已导入接口…').click();
  await page.getByText('已导出 3 条接口定义',{exact:true}).waitFor();await page.keyboard.press('Escape');
  const data=await readFile(exported,'utf8');assert.ok(!data.includes(token));
  const result=JSON.parse(data);assert.deepEqual(Object.keys(result.paths).sort(),Object.keys(specification.paths).sort());
  assert.deepEqual(result.components.schemas.Receipt,specification.components.schemas.Receipt);
  await selectExample(page,'application/octet-stream');await pick('input[aria-label="选择请求体文件"]',[path.join(root,files[1][0])]);
  await button('鉴权').click();await page.getByLabel('文档鉴权方案').selectOption('sessionToken');
  await button('发送').click();await page.waitForFunction(()=>document.querySelector('.http-response .http-summary strong')?.textContent==='200 OK');
  assert.equal(hits.length,2);assert.equal(hits[1].headers.authorization,'Bearer '+token);assert.deepEqual(hits[1].bytes,files[1][1]);
  await button('POST 创建订单').click();await button('请求体').click();await button('生成草稿').click();
  await dlg().getByRole('combobox').selectOption({label:'配送'});await button('填入请求体').click();
  const generated={sku:'SKU-42',shipping:{city:'台北'}};assert.deepEqual(JSON.parse(await page.getByRole('textbox',{name:'请求体',exact:true}).inputValue()),generated);
  await button('发送').click();await page.getByRole('region',{name:'响应',exact:true}).getByText('200 OK',{exact:true}).waitFor();assert.deepEqual(JSON.parse(hits[2].bytes),generated);
  assert.equal(hits[2].headers.authorization,undefined);assert.equal(hits[2].url,'/orders');
  await button('POST 筛选订单').click();await button('请求体').click();await button('表单字段 status 的定义').click();
  await button('closed').click();await button('发送').click();await page.getByRole('region',{name:'响应',exact:true}).getByText('200 OK',{exact:true}).waitFor();assert.equal(hits[3].bytes.toString(),'status=closed');
  await setWindow(960,680);await page.emulateMedia({colorScheme:'dark',reducedMotion:'reduce'});
  await main().locator('[data-library=false]').waitFor();
  assert.equal(await main().getAttribute('data-compact'),'true');
  await button('请求库').press('Enter');await button('POST 上传附件').click();
  await dlg().getByRole('button',{name:'放弃并切换'}).click();
  await page.getByRole('tab',{name:'创建订单'}).press('Enter');
  await button('请求体').click();assert.deepEqual(JSON.parse(await page.getByRole('textbox',{name:'请求体',exact:true}).inputValue()),generated);
  const layout=await main().evaluate(el=>({width:el.clientWidth,scroll:el.scrollWidth,motion:getComputedStyle(el.querySelector('.http-option-content')).animationName}));
  assert.ok(layout.width<960 && await main().getAttribute('data-compact')==='true',JSON.stringify(layout));assert.ok(layout.scroll<=layout.width+1,JSON.stringify(layout));assert.equal(layout.motion,'none');await shot('compact-dark');
  await setWindow(1280,820);await page.emulateMedia({colorScheme:'light',reducedMotion:'no-preference'});
  await button('历史').click();await dlg().locator('.http-history-row').first().click();await shot('history');await page.keyboard.press('Escape');
  await button('新建 WebSocket').click();await page.getByLabel('WebSocket 地址').fill('ws://127.0.0.1/stream');
  await page.getByLabel('消息正文').fill('{"event":"subscribe"}');await shot('websocket');
  await load(docFile,0);assert.equal(hits.length,4);await quit();
  await launch('roundtrip');await load(exported,3);await button('POST 上传附件').click();assert.equal(await page.getByLabel('字段名称 2').inputValue(),'files');
  assert.equal(hits.length,4);
  const legacy=path.join(root,'legacy.json'),schema=path.join(root,'schemas','receipt.yaml');
  await mkdir(path.dirname(schema));
  await writeFile(schema,'Order:\n  type: object\n  properties:\n    name:\n      $ref: "#/Label"\nLabel:\n  type: string\n  description: 单据名称\n');
  await writeFile(legacy,JSON.stringify({swagger:'2.0',info:{title:'附件服务',version:'1'},host:new URL(base).host,
    schemes:['http'],paths:{'/legacy':{post:{summary:'旧版附件',consumes:['multipart/form-data'],
      parameters:[{in:'formData',name:'file',type:'file',required:true}],
      responses:{200:{description:'ok',schema:{$ref:'./schemas/receipt.yaml#/Order'}}}}}}}));
  await button('导入请求').click();await pick('input[aria-label="接口文件"]',[schema,legacy]);
  await button('导入 1 条请求').click();await dlg().waitFor({state:'hidden'});
  await button('POST 旧版附件').click();assert.equal(await page.getByLabel('字段名称 1').inputValue(),'file');
  await button('接口文档').click();await button('响应定义').click();await button('查看 ref1').click();
  await button('查看 ref2').click();await dlg().getByText(/单据名称/).first().waitFor();
  assert.equal(hits.length,4);
  console.log('PASS: Swagger 2 multi-file JSON/YAML import with nested references and multipart files.');
  console.log('PASS: 3 imported operations, 4 explicit sends, both file SHA-256 values and wire order, binary, form, composed JSON, two servers and auth schemes, response reference, export roundtrip, keyboard, reduced motion, and 960px layout.');
}finally{try{await app?.close();}finally{server.closeAllConnections();server.close();await rm(root,{recursive:true,force:true});}}
