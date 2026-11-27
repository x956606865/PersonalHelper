import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {writeFile} from 'node:fs/promises';
import path from 'node:path';
import {openTerminalTool} from './terminal-tool-picker.mjs';

const messages={web:'INFO request accepted',api:'INFO job queued',worker:'ERROR dispatch failed',inventory:'INFO inventory lookup'};
export function fixture(name,label,tag){
  const services={};
  for(const service of name==='orders'?['web','api','worker']:['api']){
    const text=messages[name==='orders'?service:'inventory'];
    const command='echo ready; while [ ! -f /tmp/emit ]; do sleep 0.1; done; echo "req-'+tag+' '+text+'"'+
      (service==='worker'?' >&2; exit 7':'; exec sleep 600');
    services[service]={image:'debian:bookworm-slim',network_mode:'none',labels:[label],
      scale:service==='api' && name==='orders'?2:1,command:['sh','-c',command]};
  }
  return JSON.stringify({services});
}

export async function verify({page,docker,tag,shots,ids,engine}){
  const requestId='req-'+tag;
  const containers=new Map();
  const inspected=JSON.parse(docker('inspect',...ids));
  for(const c of inspected){
    const labels=c.Config.Labels;
    const key=[labels['com.docker.compose.project'],labels['com.docker.compose.service'],labels['com.docker.compose.container-number']].join('/');
    containers.set(key,c.Id);
  }
  const text=(service)=>requestId+' '+messages[service];
  const emit=key=>docker('exec',containers.get(key),'touch','/tmp/emit');
  function actual(key,service){
    const raw=spawnSync('docker',['logs','--timestamps',containers.get(key)],{encoding:'utf8'});
    assert.equal(raw.status,0);
    const line=(raw.stdout+'\n'+raw.stderr).split('\n').find(line=>line.endsWith(text(service)));
    assert.ok(line,'Docker should record '+key);return line.slice(0,line.indexOf(' '));
  }
  emit('inventory/api/1');
  await openTerminalTool(page,'容器工作区');
  const panel=page.getByRole('dialog',{name:'容器工作区'});
  const button=name=>panel.getByRole('button',{name,exact:true});
  await button('Compose').click();await button('打开项目 orders').click();await button('项目日志').click();
  const view=panel.getByRole('region',{name:'orders 项目日志'}),table=view.getByRole('table');
  await table.getByText('ready',{exact:true}).first().waitFor();
  assert.equal(await table.getByText('ready',{exact:true}).count(),4);
  await view.getByLabel('搜索项目日志').fill(requestId);
  await view.getByText('没有匹配的日志').waitFor();
  const inventoryAt=actual('inventory/api/1','inventory');
  async function rows(){
    return table.locator('tbody tr').evaluateAll(nodes=>nodes.map(tr=>({
      at:tr.querySelector('time').dateTime,source:tr.cells[1].innerText,text:tr.cells[2].innerText
    })));
  }
  const expected=[];
  for(const [service,replica] of [['web',1],['api',2],['worker',1]]){
    const key='orders/'+service+'/'+replica;
    emit(key);
    await table.getByText(text(service),{exact:true}).waitFor();
    expected.push({at:actual(key,service),source:service+' #'+replica,text:text(service)});
    assert.deepEqual(await rows(),expected);
  }
  assert.deepEqual(expected.map(line=>line.at),expected.map(line=>line.at).sort());
  assert.equal(docker('wait',containers.get('orders/worker/1')),'7');
  await panel.screenshot({path:path.join(shots,'trace.png')});
  await button('api').click();
  await table.getByText(text('api'),{exact:true}).waitFor();
  const filtered=await rows();
  assert.deepEqual(filtered,[expected[1]]);
  assert.equal(await view.getByLabel('搜索项目日志').inputValue(),requestId);
  await panel.screenshot({path:path.join(shots,'api.png')});
  assert.deepEqual(engine.denied,[]);
  await writeFile(path.join(shots,'verification.json'),JSON.stringify({requestId,host:await panel.locator('.docker-environment strong').innerText(),containers:Object.fromEntries(containers),expected,filtered,inventory:{at:inventoryAt,text:text('inventory')},workerExit:7},null,2)+'\n');
  console.log('PASS: live web → api #2 → worker stderr from orders, timestamps match Docker, worker exited 7; same inventory request ID excluded, api-only filter preserved.');
}
