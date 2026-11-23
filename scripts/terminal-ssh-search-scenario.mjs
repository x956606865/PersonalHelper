import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';

const filename='packages/relay/src/listener.c';
const marker='CONFIG_PORT_INVALID';
const command='sh build.sh';
export async function prepareSearchRepo({cwd,put,remoteExec,local,remote}) {
  const dir=path.join(cwd,path.dirname(filename));
  await mkdir(dir,{recursive:true});
  remoteExec('mkdir','-p',dir,cwd+'/.git');
  const prefix='#include <stdio.h>\n'+'/* Reserved for configuration schema compatibility and documentation. */\n'.repeat(300);
  const source=(tag,condition)=>prefix+[
    'int main(void) {','  /* '+tag+' */','  const int port = 6127;',
    '  if ('+condition+') {','    puts("'+marker+'");','    return 1;','  }','  return 0;','}','',
  ].join('\n');
  const remoteSource=source(remote,'port < 7200 || port > 7299');
  const localSource=source(local,'port % 2 != 0');
  await writeFile(path.join(cwd,filename),localSource);
  put(cwd+'/'+filename,remoteSource);
  put(cwd+'/build.sh',[
    'set -eu','echo build >> "$HOME/search-build-count"','bin=$(mktemp)','trap \'rm -f "$bin"\' EXIT',
    'cc -o "$bin" packages/*/src/*.c','"$bin"','',
  ].join('\n'));
  const hit=remoteSource.split('\n').findIndex(line=>line.includes(marker))+1;
  assert.ok(remoteSource.indexOf(marker)>16384);
  return {hit,guard:hit-1};
}

export async function checkRemoteSearch({page,app,pane,editor,run,remoteExec,cwd,local,remote,shots,port,fixture}) {
  const builds=()=>Number(remoteExec('sh','-c','wc -l < /home/tester/search-build-count'));
  await run(command,1);
  assert.equal(builds(),1);
  await editor.press('Meta+ArrowUp');
  await page.keyboard.press('Enter');
  await page.getByRole('menuitem',{name:'问这个命令块'}).click();
  const dialog=page.getByRole('dialog',{name:'问这个命令块'});
  await dialog.getByRole('textbox',{name:'问题'}).fill('为什么失败');
  await dialog.getByRole('button',{name:'发送',exact:true}).click();
  const trust=page.getByRole('dialog',{name:'信任此 SSH 目录？'});
  assert.ok((await trust.innerText()).includes('tester@fixture:'+port+' · '+cwd));
  assert.equal(await app.evaluate(()=>globalThis.sshRequests.length),0);
  await trust.getByRole('button',{name:'信任并继续'}).click();
  await dialog.getByRole('textbox',{name:/^(追问|你的回答)$/}).waitFor({timeout:180000});
  const answer=await dialog.locator('.chat-answer').last().innerText();
  const requests=await app.evaluate(()=>globalThis.sshRequests);
  const messages=requests.at(-1).messages;
  const input=JSON.parse(messages.find(m=>m.role==='user').content);
  assert.equal(input.question,'为什么失败');
  const printed=input.output.split('\n').slice(1).map(s=>s.replace(/^\d+: /,'').trim()).filter(Boolean);
  assert.deepEqual(printed,[marker]);
  const calls=messages.flatMap(m=>m.tool_calls ?? []).map(c=>({
    name:c.function.name,args:JSON.parse(c.function.arguments),result:messages.find(m=>m.role==='tool' && m.tool_call_id===c.id)?.content,
  }));
  const search=calls.findIndex(c=>c.name==='search_text' && c.args.pattern.includes(marker) &&
    c.result?.includes(filename+':'+fixture.hit+':'));
  assert.ok(search>=0,'缺少命中远端源码的搜索：'+JSON.stringify(calls));
  assert.ok(calls.slice(search+1).some(c=>c.name==='read_file' && path.resolve(cwd,c.args.path)===cwd+'/'+filename &&
    c.result?.includes(remote) && c.result.includes(fixture.guard+':   if (port < 7200 || port > 7299)')));
  assert.ok(!JSON.stringify(requests).includes(local));
  assert.ok(answer.includes(filename) && answer.includes('6127') && answer.includes('7200') && answer.includes('7299'),answer);
  const references=answer.matchAll(/(?:第\s*|[:：#L]\s*|行\s*)(\d+)(?:\s*[-–—至到~]\s*L?(\d+))?/g);
  assert.ok([...references].some(([,start,end=start])=>Number(end)-Number(start)<=16 &&
    [fixture.guard,fixture.hit].some(line=>Number(start)<=line && line<=Number(end))),answer);
  assert.equal(builds(),1);

  const diagnosis=dialog.locator('.chat-answer p, .chat-answer li, .chat-answer pre')
    .filter({hasText:'6127'}).filter({hasText:'7200'}).last();
  if (await diagnosis.count()) await diagnosis.evaluate(el=>el.scrollIntoView({block:'center'}));
  await dialog.screenshot({path:path.join(shots,'answer.png'),animations:'disabled'});
  await dialog.getByRole('button',{name:'关闭',exact:true}).click();
  assert.equal(await pane.getByRole('group',{name:command,exact:true}).count(),1);
  await writeFile(path.join(shots,'observations.json'),JSON.stringify({model:requests[0].model,question:input.question,
    host:'tester@fixture:'+port,cwd,command,output:input.output,exit:input.exitCode,
    requestsBeforeTrust:0,requests:requests.length,buildsBeforeQuestion:1,buildsAfterAnswer:builds(),
    filename,...fixture,localDecoy:'reject odd ports',remoteCondition:'port < 7200 || port > 7299',calls,answer},null,2)+'\n');
  console.log('Packaged remote project search passed',requests[0].model,filename,fixture);
}
