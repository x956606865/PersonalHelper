import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {writeFile} from 'node:fs/promises';
import path from 'node:path';

export async function prepareDraftRepo({cwd,put,remoteExec,local,remote}) {
  await writeFile(path.join(cwd,'package.json'),JSON.stringify({
    name:'local-fixture',description:local,scripts:{'check:local':'touch local-check-ran'},
  }));
  await writeFile(path.join(cwd,'package-lock.json'),JSON.stringify({name:'local-fixture',lockfileVersion:3}));
  put(cwd+'/package.json',JSON.stringify({name:'remote-fixture',private:true,description:remote,
    scripts:{typecheck:'sh check.sh'}}));
  put(cwd+'/pnpm-lock.yaml',"lockfileVersion: '9.0'\nimporters:\n  .: {}\n");
  put(cwd+'/check.sh','echo "$PWD $*" >> "$HOME/draft-runs"\nexec tsc --noEmit --strict src/app.ts "$@"\n');
  put(cwd+'/src/app.ts','export const port: number = 5173;\n');
  // The login shell starts inside the project; no command block has to exist.
  put('/home/tester/.zshrc',"cd -- '"+cwd+"'\nPROMPT='ssh %~ %# '\n");
  remoteExec('chown','-R','tester:tester',cwd);
}

export async function checkRemoteDraft({page,app,pane,editor,remoteExec,tag,cwd,local,remote,shots,port}) {
  const question='这个项目怎么跑类型检查';
  const draft='printf "keep this draft"';
  const command='pnpm run typecheck';
  const getRequests=()=>app.evaluate(()=>globalThis.sshRequests);
  const runs=()=>remoteExec('sh','-c','if test -f /home/tester/draft-runs; then cat /home/tester/draft-runs; fi');
  const entry=pane.getByRole('button',{name:'终端 Agent'});
  const dialog=page.getByRole('dialog',{name:'终端 Agent'});
  const trust=page.getByRole('dialog',{name:'信任此 SSH 目录？'});
  const send=async (source,needsTrust=true)=>{
    await entry.click();
    const rules=dialog.getByRole('group',{name:'全局规则来源'});
    assert.ok(await rules.getByLabel('SSH 主机').isChecked());
    await rules.getByLabel(source === 'mac' ? '我的 Mac' : 'SSH 主机').check();
    await dialog.getByRole('textbox',{name:'描述你想做什么'}).fill(question);
    await dialog.getByRole('button',{name:'发送'}).click();
    if (!needsTrust) return;
    await trust.waitFor();
    assert.ok((await trust.innerText()).includes('tester@fixture:'+port+' · '+cwd));
    assert.equal((await getRequests()).length,0);
  };
  await editor.fill(draft);
  await editor.press('ArrowLeft');
  assert.equal(await pane.getByRole('group').count(),0);
  await send('remote');
  await trust.getByRole('button',{name:'取消'}).click();
  assert.equal(await editor.inputValue(),draft);
  await page.waitForFunction(()=>document.activeElement?.getAttribute('aria-label')==='命令编辑器');
  assert.deepEqual(await editor.evaluate(el=>[el.selectionStart,el.selectionEnd]),[draft.length-1,draft.length-1]);
  const remotePane=await pane.getAttribute('data-session-id');
  await assert.rejects(page.evaluate(({cwd,remotePane,question})=>window.reiPanel.ai.request({
    kind:'draftCommand',requestId:crypto.randomUUID(),cwd,remotePane,question,
  }),{cwd,remotePane,question}),/请先信任此 SSH 主机和目录/);
  await send('mac');
  await trust.locator('summary').click();
  await trust.screenshot({path:path.join(shots,'trust.png')});
  await trust.getByRole('button',{name:'信任并继续'}).click();
  const suggestion=dialog.locator('.ai-command-suggestion').filter({has:page.getByText(command,{exact:true})}).first();
  await dialog.getByRole('textbox',{name:/^(追问|你的回答)$/}).waitFor({timeout:180000});
  assert.ok(await suggestion.count(),await dialog.locator('.block-ai-response').innerText());
  assert.equal(await suggestion.locator('pre').innerText(),command);
  const requests=await getRequests();
  const last=requests.at(-1);
  const calls=last.messages.flatMap(m=>m.tool_calls ?? []).map(c=>({tool:c.function.name,args:JSON.parse(c.function.arguments)}));
  const results=last.messages.filter(m=>m.role==='tool').map(m=>m.content);
  assert.ok(calls.some(c=>c.tool==='read_file' && path.posix.resolve(cwd,c.args.path)===cwd+'/package.json'));
  assert.ok(JSON.stringify(results).includes(remote) && JSON.stringify(results).includes('pnpm-lock.yaml'));
  assert.ok(!JSON.stringify(requests).includes(local) && !JSON.stringify(requests).includes('LOCAL_PROJECT_'+tag));
  for (const request of requests) {
    const system=request.messages.filter(m=>m.role==='system').map(m=>m.content).join(' ');
    assert.ok(system.includes('MAC_PREFERENCES_'+tag) && system.includes('SSH_RULE_'+tag) && !system.includes('SSH_PREFERENCES_'+tag));
  }
  assert.equal(runs(),'');
  await dialog.screenshot({path:path.join(shots,'suggestion.png')});
  await dialog.getByRole('button',{name:'关闭',exact:true}).click();
  assert.equal(await editor.inputValue(),draft);
  assert.deepEqual(await editor.evaluate(el=>[el.selectionStart,el.selectionEnd]),[draft.length-1,draft.length-1]);
  await send('remote',false);
  await dialog.getByRole('textbox',{name:/^(追问|你的回答)$/}).waitFor({timeout:180000});
  assert.ok(await suggestion.count(),await dialog.locator('.block-ai-response').innerText());
  const remoteRequests=(await getRequests()).slice(requests.length);
  assert.ok(remoteRequests.length);
  for (const request of remoteRequests) {
    const system=request.messages.filter(m=>m.role==='system').map(m=>m.content).join(' ');
    assert.ok(system.includes('SSH_PREFERENCES_'+tag) && system.includes('SSH_RULE_'+tag) && !system.includes('MAC_PREFERENCES_'+tag));
  }
  assert.ok(JSON.stringify(remoteRequests.at(-1).messages.filter(m=>m.role==='tool')).includes(remote));
  await suggestion.getByRole('button',{name:'填入草稿'}).click();
  assert.equal(await editor.inputValue(),command);
  await editor.press('End');
  await editor.pressSequentially(' --pretty false');
  const edited=command+' --pretty false';
  assert.equal(await editor.inputValue(),edited);
  assert.equal(await pane.getByRole('group').count(),0);
  assert.equal(runs(),'');
  await pane.locator('.terminal-command-editor').screenshot({path:path.join(shots,'draft.png')});
  await editor.press('Enter');
  await pane.getByRole('group',{name:edited,exact:true}).getByLabel('退出 0').waitFor();
  assert.equal(runs(),cwd+' --pretty false');
  assert.equal(await pane.getByRole('group').count(),1);
  assert.ok(!existsSync(path.join(cwd,'local-check-ran')));
  await editor.press('Meta+ArrowUp');
  const selected=pane.locator('.command-frame[data-selected=true]');
  await selected.getByLabel('退出 0').waitFor();
  await selected.screenshot({path:path.join(shots,'executed.png'),animations:'disabled'});
  await writeFile(path.join(shots,'observations.json'),JSON.stringify({model:last.model,question,host:'tester@fixture:'+port,
    cwd,requestsBeforeTrust:0,requestsWithMacRules:requests.length,requestsWithRemoteRules:remoteRequests.length,calls,results,
    cancelledTrustAndPreview:true,cancelledDraft:draft,
    caret:draft.length-1,suggestion:command,edited,remoteRunsBeforeEnter:0,remoteRunsAfterEnter:1,
    remoteInvocation:runs(),exit:0},null,2)+'\n');
  console.log('Packaged SSH draft passed',last.model);
}
