import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import {openTerminalTool} from './terminal-tool-picker.mjs';

const queued='INFO job queued for dispatch',failed='ERROR dispatch rejected: carrier account suspended';
const inventoryFailure='ERROR reservation failed: warehouse stock exhausted';
const retry='INFO retry succeeded: parcel dispatched';
const noise='OTHER_REQUEST unrelated timeout';
export function fixture(project,label,tag){
  const services={};
  for(const service of project==='orders'?['web','api','worker']:['api']){
    const message=project==='inventory'?inventoryFailure:service==='worker'?failed:service==='api'?queued:'INFO web received request';
    const trigger=file=>'while [ ! -f /tmp/'+file+' ]; do sleep 0.1; done';
    const command=['echo "'+noise+'"',trigger('emit'),'echo "req-'+tag+' '+message+'"'+(service==='worker'?' >&2':''),
      trigger('retry'),'echo "req-'+tag+' '+retry+'"','exec sleep 600'].join('; ');
    services[service]={image:'debian:bookworm-slim',network_mode:'none',labels:[label],
      scale:project==='orders' && service==='api'?2:1,command:['sh','-c',command]};
  }
  return JSON.stringify({services});
}

export async function verify({app,page,baseUrl,tag,ids,docker,engine,shots}){
  const model=process.env.REI_TEST_MODEL || 'qwen3.8mlx',requestId='req-'+tag;
  const containers=new Map(JSON.parse(docker('inspect',...ids)).map(c=>{
    const l=c.Config.Labels;return [[l['com.docker.compose.project'],l['com.docker.compose.service'],l['com.docker.compose.container-number']].join('/'),c.Id];
  }));
  const emit=(key,signal='emit')=>docker('exec',containers.get(key),'touch','/tmp/'+signal);
  const requests=()=>app.evaluate(()=>globalThis.sshRequests);
  function original(key,text){
    const proc=spawnSync('docker',['logs','--timestamps',containers.get(key)],{encoding:'utf8'});
    assert.equal(proc.status,0);
    return (proc.stdout+'\n'+proc.stderr).split('\n').find(l=>l.endsWith(requestId+' '+text));
  }
  await page.evaluate(({baseUrl,model})=>localStorage.setItem('reipanel.block-ai.model.'+baseUrl,JSON.stringify({model})),{baseUrl,model});
  emit('inventory/api/1');emit('orders/web/1');emit('orders/api/2');
  await openTerminalTool(page,'容器工作区');
  const panel=page.getByRole('dialog',{name:'容器工作区'}),button=(el,name)=>el.getByRole('button',{name,exact:true});
  await button(panel,'Compose').click();await button(panel,'打开项目 orders').click();await button(panel,'项目日志').click();
  const view=panel.getByRole('region',{name:'orders 项目日志'}),table=view.getByRole('table');
  await view.getByLabel('搜索项目日志').fill(requestId);
  await table.getByText(requestId+' '+queued,{exact:true}).waitFor();
  emit('orders/worker/1');
  await table.getByText(requestId+' '+failed,{exact:true}).waitFor();
  await button(view,'api').click();await button(view,'worker').click();
  await table.getByText(requestId+' '+failed,{exact:true}).waitFor();
  const rows=()=>table.locator('tbody tr').evaluateAll(nodes=>nodes.map(tr=>({
    at:tr.querySelector('time').dateTime,source:tr.cells[1].innerText,text:tr.cells[2].innerText
  })));
  const before=await rows();assert.deepEqual(before.map(l=>l.text),[requestId+' '+queued,requestId+' '+failed]);
  assert.deepEqual(before.map(l=>l.source),['api #2','worker #1']);
  assert.ok(original('inventory/api/1',inventoryFailure));
  for(const [i,key] of ['orders/api/2','orders/worker/1'].entries()){
    assert.equal(original(key,i?failed:queued),before[i].at+' '+before[i].text);
  }
  await panel.screenshot({path:path.join(shots,'filtered.png')});
  await button(view,'问 Agent').click();
  const chat=page.getByRole('dialog',{name:'问项目日志',exact:true});
  const question='这次为什么失败？';
  await chat.getByRole('textbox',{name:'问题'}).fill(question);
  await button(chat,'发送').click();
  const trust=page.getByRole('dialog',{name:'信任此项目日志？'});
  await trust.getByText(/2 条日志/).waitFor();assert.equal((await requests()).length,0);
  await button(trust,'信任并继续').click();
  const reference=n=>button(chat,'日志第 '+n+' 行').first();
  await reference(2).waitFor({timeout:300000});await reference(1).waitFor();
  const answer=await chat.locator('.chat-answer').innerText();
  assert.match(answer,/carrier account suspended/i);assert.match(answer,/job queued/i);
  assert.doesNotMatch(answer,/warehouse stock exhausted/i);
  const payloads=await requests();assert.ok(payloads.length);
  const expected=before.map((l,i)=>({line:i+1,text:[l.at,l.source,l.text].join('  ')}));
  for(const payload of payloads){
    assert.equal(payload.model,model);
    const initial=JSON.parse(payload.messages.find(m=>m.role==='user').content);
    assert.equal(initial.question,question);assert.equal(initial.project,'orders');
    assert.equal(initial.totalLines,2);assert.deepEqual(initial.preview,expected);
    assert.doesNotMatch(JSON.stringify(payload),/inventory|warehouse stock exhausted|OTHER_REQUEST|web received request|retry succeeded/i);
    assert.deepEqual(payload.tools.map(t=>t.function.name).sort(),['read_block_lines','search_block_output']);
  }
  await chat.locator('.chat-turn').evaluate(el=>el.scrollIntoView({block:'start'}));
  await chat.screenshot({path:path.join(shots,'answer.png')});
  await button(chat,'返回日志').click();emit('orders/worker/1','retry');
  await table.getByText(requestId+' '+retry,{exact:true}).waitFor();
  const after=await rows();assert.deepEqual(after.slice(0,2),before);assert.equal(after.length,3);
  await panel.screenshot({path:path.join(shots,'retry.png')});
  await button(view,'查看上次问答').click();
  for(const n of [1,2]){
    await reference(n).click();
    const evidence=chat.getByRole('region',{name:'日志原文'});await evidence.waitFor();
    assert.equal(await evidence.locator('[aria-current="location"] > span').last().textContent(),expected[n-1].text);
    assert.doesNotMatch(await evidence.innerText(),/retry succeeded/);
    if(n===2){
      await evidence.evaluate(el=>el.scrollIntoView({block:'center'}));
      await chat.screenshot({path:path.join(shots,'original.png')});
    }
    await reference(n).click();
  }
  assert.equal((await requests()).length,payloads.length);assert.deepEqual(engine.denied,[]);
  await writeFile(path.join(shots,'verification.json'),JSON.stringify({model,requestId,inventoryFailure,before,after,answer,payloads},null,2)+'\n');
  console.log('PASS: real model received only filtered orders logs, cited api #2 and worker #1; both citations reopened the original records after retry.');
}
