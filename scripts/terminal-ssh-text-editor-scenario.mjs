import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';

export async function verifyEdit({qa,prod,connect,openFiles,panel,page,editor,shots,docker}){
  const file='/srv/checkout/config/app.conf';
  const content=(host,port,level='info')=>'\uFEFF# '+host+' 服务\r\nport='+port+'\r\nlog_level='+level+'\r\n';
  const original=h=>content(h.alias,8300);
  const raw=h=>execFileSync('docker',['exec',h.id,'cat',file]).toString();
  const meta=h=>h.run('stat','-c','%a:%u:%g',file);
  const state=h=>h.run('sh','-ec','pid=$(cat /tmp/edit-service.pid); kill -0 "$pid"; wget -qO- http://127.0.0.1:8300; cat /tmp/edit-service.starts; echo "$pid"');
  for(const h of [qa,prod]){
    h.put(file,original(h));h.run('chown','tester:tester',file);h.run('chmod','640',file);
    h.put('/tmp/edit-http',`#!/bin/sh
while IFS= read -r line && [ "$line" != "$(printf '\\r')" ]; do :; done
printf 'HTTP/1.0 200 OK\\r\\nConnection: close\\r\\n\\r\\n%s serving\\n' ${h.alias}
`);h.run('chmod','755','/tmp/edit-http');
    docker('exec','-d',h.id,'sh','-ec','echo $$ >/tmp/edit-service.pid; echo start >> /tmp/edit-service.starts; port=$(sed -n "s/^port=//p" "$1" | tr -d "\\r"); exec nc -lk -s 127.0.0.1 -p "$port" -e /tmp/edit-http','--',file);
    h.run('sh','-ec','for i in $(seq 1 30); do wget -qO /dev/null http://127.0.0.1:8300 2>/dev/null && exit 0; sleep .1; done; exit 1');
  }
  qa.put('/srv/checkout/config/read-only.conf','protected\n');qa.run('chmod','444','/srv/checkout/config/read-only.conf');
  qa.put('/srv/checkout/config/binary.dat',Buffer.from([0,255,128]));
  const before=[qa,prod].map(state),perms=[qa,prod].map(meta);
  const button=(s,n)=>s.getByRole('button',{name:n,exact:true});
  const form=page.getByRole('dialog',{name:'编辑远端文件'}),review=page.getByRole('dialog',{name:'确认文件更改'});
  const field=form.getByRole('textbox',{name:'文件内容'}),diff=review.getByLabel('文件差异');
  const select=async()=>{await button(panel,'app.conf').click();await button(panel,'编辑文本').click();await field.waitFor();};
  const open=async()=>{await openFiles();await button(panel,'config').dblclick();await select();};
  const plain=s=>s.replace(/^\uFEFF/,'').replaceAll('\r\n','\n');
  await connect('prod');await open();assert.equal(await field.inputValue(),plain(original(prod)));await button(form,'取消').click();await button(panel,'关闭').click();
  await connect('qa');await editor.fill('echo 保留草稿');await open();
  assert.equal(await field.inputValue(),plain(original(qa)));
  const draft=plain(content('qa',8400));
  async function preview(value){
    await field.fill(value);await button(form,'查看更改').click();
    await review.getByText('tester@qa:'+qa.port,{exact:true}).waitFor();await review.getByText(file,{exact:true}).waitFor();
  }
  await preview(draft);assert.match(await diff.textContent(),/-port=8300\n\+port=8400/);
  assert.equal(raw(qa),original(qa));await button(review,'取消').click();await panel.waitFor();
  assert.deepEqual([raw(qa),raw(prod)],[original(qa),original(prod)]);
  await select();await preview(draft);await review.screenshot({path:shots+'/review.png'});
  await button(review,'确认保存').click();await panel.waitFor();
  assert.deepEqual([raw(qa),raw(prod)],[content('qa',8400),original(prod)]);
  assert.deepEqual([qa,prod].map(meta),perms);assert.deepEqual([qa,prod].map(state),before);
  await select();const later=plain(content('qa',8500));await preview(later);
  qa.put(file,content('qa',8400,'warn'));
  await button(review,'确认保存').click();await form.getByRole('alert').filter({hasText:'草稿已保留'}).waitFor();
  assert.equal(await field.inputValue(),later);assert.equal(raw(qa),content('qa',8400,'warn'));
  await form.screenshot({path:shots+'/conflict.png'});
  await button(form,'与远端重新比较').click();const againstLatest=await diff.textContent();
  assert.ok(againstLatest.includes('-log_level=warn'));assert.ok(againstLatest.includes('+log_level=info'));
  await button(review,'继续编辑').click();await preview(plain(content('qa',8500,'warn')));
  assert.ok(!(await diff.textContent()).includes('-log_level=warn'));
  await button(review,'确认保存').click();await panel.waitFor();
  assert.deepEqual([raw(qa),raw(prod)],[content('qa',8500,'warn'),original(prod)]);
  assert.deepEqual([qa,prod].map(meta),perms);assert.deepEqual([qa,prod].map(state),before);
  await button(panel,'read-only.conf').click();await button(panel,'编辑文本').click();
  await field.fill('changed');await button(form,'查看更改').click();await button(review,'确认保存').click();
  await review.getByRole('alert').filter({hasText:'写入权限'}).waitFor();
  assert.equal(qa.run('cat','/srv/checkout/config/read-only.conf'),'protected');
  await button(review,'取消').click();
  await button(panel,'binary.dat').click();await button(panel,'编辑文本').click();
  await form.getByRole('alert').filter({hasText:'UTF-8'}).waitFor();assert.equal(await field.count(),0);
  await button(form,'取消').click();await button(panel,'关闭').click();assert.equal(await editor.inputValue(),'echo 保留草稿');
  console.log(JSON.stringify({mode:perms,services:before,bytes:'UTF-8 BOM + CRLF',draftPreserved:true,conflictReviewed:true}));
}
