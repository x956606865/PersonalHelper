import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {cp,mkdir,readFile,symlink,writeFile} from 'node:fs/promises';
import path from 'node:path';

export async function checkDevelopmentTools({app,page,cwd,remoteExec,put,shots,port}) {
  const target=path.join(cwd,'demo-ssh'), localModules=path.join(target,'node_modules');
  const question='检查刚创建的项目能不能通过类型检查。', model='qwen3.8mlx';
  await mkdir(path.join(localModules,'.bin'),{recursive:true});
  await cp('node_modules/typescript',path.join(localModules,'typescript'),{recursive:true});
  await symlink(path.resolve('node_modules/@typescript'),path.join(localModules,'@typescript'));
  const localTsc=path.join(localModules,'.bin/tsc');
  await symlink('../typescript/bin/tsc',localTsc);
  const localVersion=execFileSync(localTsc,['--version'],{encoding:'utf8'}).trim().split(' ').at(-1);
  const remoteTsc=remoteExec('which','tsc'), remoteVersion=remoteExec(remoteTsc,'--version').split(' ').at(-1);
  assert.notEqual(localVersion,remoteVersion);
  remoteExec('mkdir','-p',target);
  const manifest=JSON.stringify({name:'demo-ssh',template:'TypeScript',scripts:{typecheck:'tsc --noEmit --strict index.ts'}});
  for(const [file,data] of [['package.json','{"name":"project-factory","private":true}'],['pnpm-lock.yaml',"lockfileVersion: '9.0'\nimporters:\n  .: {}\n"],['demo-ssh/package.json',manifest],['demo-ssh/index.ts','export const port: number = 5173;\n']]) {
    await writeFile(path.join(cwd,file),data);
    put(path.join(cwd,file),data);
  }
  remoteExec('mv',remoteTsc,remoteTsc+'.fixture');
  put(remoteTsc,await readFile(new URL('./fixtures/count-tsc.sh',import.meta.url)));
  remoteExec('chmod','755',remoteTsc);
  const starts=()=>remoteExec('sh','-c','cat /home/tester/typecheck-starts 2>/dev/null || :').split('\n').filter(Boolean);
  const host='tester@fixture:'+port;
  await page.evaluate(()=>{
    window.testApprovals=[];
    window.reiPanel.ai.onText(d=>{ if(d.approval) window.testApprovals.push(d.approval); });
  });
  const chat=page.getByRole('dialog',{name:'终端 Agent',exact:true});
  const card=chat.getByRole('region',{name:'命令授权'});
  const requests=()=>app.evaluate(()=>globalThis.sshRequests.map(r=>({model:r.model,
    user:r.messages.filter(m=>m.role==='user').map(m=>m.content),
    calls:r.messages.flatMap(m=>m.tool_calls??[]).map(c=>({id:c.id,name:c.function.name,args:JSON.parse(c.function.arguments)})),
    results:r.messages.filter(m=>m.role==='tool').map(m=>({id:m.tool_call_id,content:m.content})),
  })));
  const approvals=()=>page.evaluate(()=>window.testApprovals.map(({command,remoteHost,cwd,interactive})=>({command,remoteHost,cwd,interactive})));
  const report={question,model,localTsc,localVersion,remoteTsc,remoteVersion,host};
  try {
    await page.locator('.terminal-pane[data-focused=true]:visible').getByRole('button',{name:'终端 Agent',exact:true}).click();
    const input=chat.getByRole('combobox',{name:'模型',exact:true}); await input.fill(model); await input.press('Enter');
    await chat.getByRole('textbox',{name:'描述你想做什么'}).fill(question);
    await chat.getByRole('button',{name:'发送'}).click();
    await page.getByRole('button',{name:'信任并继续'}).click();
    const done=chat.getByRole('button',{name:'关闭',exact:true}), error=chat.getByRole('alert');
    await card.or(done).or(error).first().waitFor({timeout:300000});
    assert.ok(await card.isVisible(),'模型没有申请类型检查');
    const history=await requests(), before=history.at(-1);
    assert.ok(history.length && history.every(r=>r.model===model));
    assert.deepEqual(before.user.map(JSON.parse),[{description:question,directory:cwd}]);
    const inspections=before.calls.filter(c=>c.name==='inspect_development_tools').map(c=>JSON.parse(before.results.find(r=>r.id===c.id).content));
    assert.ok(inspections.some(r=>r.host===host && r.directory===target && r.tools.some(t=>t.name==='tsc' && t.project===null && t.system?.version===remoteVersion && t.system.path===remoteTsc)),'模型在批准前没有查到目标项目的远端编译器');
    assert.ok(!JSON.stringify(inspections).includes(localVersion));
    const expected='pnpm --dir demo-ssh run typecheck';
    const [approval]=await approvals();
    assert.equal(approval.command,expected); assert.equal(approval.remoteHost,host); assert.equal(approval.cwd,cwd); assert.ok(!approval.interactive);
    report.before=starts(); assert.deepEqual(report.before,[]);
    await chat.screenshot({path:path.join(shots,'approval.png')});
    await card.getByRole('button',{name:'运行命令',exact:true}).click(); await card.waitFor({state:'hidden'});
    await done.or(card).or(error).first().waitFor({timeout:300000});
    assert.ok(await done.isVisible() && !(await card.isVisible()));
    report.answer=await chat.locator('.chat-answer').last().innerText();
    const latest=(await requests()).at(-1);
    const runs=latest.calls.filter(c=>c.name==='run_command');
    assert.deepEqual(runs.map(c=>c.args.command),[expected]);
    assert.match(latest.results.find(r=>r.id===runs[0].id).content,/退出 0/);
    assert.match(report.answer,/通过|成功|没有.*错误|无.*错误|passed/i);
    assert.equal((await approvals()).length,1);
    assert.equal(starts().length,1); assert.equal(starts()[0].split(' ').slice(1).join(' '),target);
    await chat.screenshot({path:path.join(shots,'result.png')});
  } finally {
    report.approvals=await approvals(); report.after=starts();
    report.requests=await requests();
    await writeFile(path.join(shots,'observations.json'),JSON.stringify(report,null,2)+'\n');
  }
}
