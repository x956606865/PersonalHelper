import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {createInterface} from 'node:readline/promises';

export async function checkWizardLive({app,page,cwd,remoteExec,put,shots,port,docker,container}) {
  const project='demo-ssh', model=process.env.REI_TEST_MODEL || 'qwen3.8mlx';
  const check='tsc --noEmit --strict index.ts';
  const source=await readFile(new URL('./fixtures/local-scaffold.mjs',import.meta.url),'utf8');
  const scaffold=source.replace('process.env.REI_WIZARD_STARTS',"process.env.HOME+'/wizard-starts'")
    .replace('buildId:randomUUID()', 'buildId:randomUUID(),scripts:{typecheck:'+JSON.stringify(check)+'}');
  put(cwd+'/scaffold.mjs',scaffold);
  put(cwd+'/package.json',JSON.stringify({name:'project-factory',private:true,scripts:{scaffold:'node scaffold.mjs'}}));
  put(cwd+'/pnpm-lock.yaml',"lockfileVersion: '9.0'\nimporters:\n  .: {}\n");
  put(cwd+'/README.md','# Project factory\n\npnpm run scaffold 创建子项目。选择模板后输入项目名。\n');
  const tsc=remoteExec('which','tsc');
  remoteExec('mv',tsc,tsc+'.fixture');
  // A version/help probe starts tsc without performing a type check.
  const counter=await readFile(new URL('./fixtures/count-tsc.sh',import.meta.url),'utf8');
  put(tsc,counter);
  remoteExec('chmod','755',tsc);
  execFileSync('git',['init','-q',cwd]);
  docker('cp',path.join(cwd,'.git'),container+':'+cwd+'/.git');
  remoteExec('chown','-R','tester:tester',cwd);
  const starts=kind=>remoteExec('sh','-c','cat "/home/tester/$1-starts" 2>/dev/null || :','--',kind).split('\n').filter(Boolean);
  await page.evaluate(()=>{
    window.wizardCards=[];
    window.reiPanel.ai.onText(d=>{if(d.approval)window.wizardCards.push(d.approval);});
  });
  const originId=await page.locator('.terminal-pane[data-focused=true]:visible').getAttribute('data-session-id');
  const origin=page.locator('.terminal-pane[data-session-id="'+originId+'"]');
  const chat=page.getByRole('dialog',{name:'终端 Agent',exact:true});
  const card=chat.getByRole('region',{name:'命令授权'}), close=chat.getByRole('button',{name:'关闭',exact:true});
  const reports=[];
  const tasks=[['wizard','用仓库里的脚手架创建一个项目。'],['typecheck','检查刚创建的项目能不能通过类型检查。']];
  for(const [kind,question] of tasks) {
    const wizard=kind==='wizard', report={question,model};
    reports.push(report);
    const offset=await app.evaluate(()=>globalThis.sshRequests.length);
    const saveShot=async (suffix,locator=chat)=>locator.screenshot({path:path.join(shots,kind+'-'+suffix+'.png')});
    try {
      await origin.getByRole('button',{name:'终端 Agent',exact:true}).click();
      const input=chat.getByRole('combobox',{name:'模型',exact:true});
      await input.fill(model); await input.press('Enter');
      await chat.getByRole('textbox',{name:'描述你想做什么'}).fill(question);
      await chat.getByRole('button',{name:'发送'}).click();
      if(wizard) await page.getByRole('button',{name:'信任并继续'}).click();
      await card.or(close).or(chat.getByRole('alert')).first().waitFor({timeout:300000});
      assert.ok(await card.isVisible(),'未申请运行命令');
      const latestCard=()=>page.evaluate(()=>window.wizardCards.at(-1));
      let approval;
      report.probes=[];
      for (;;) {
        approval=await latestCard();
        assert.equal(approval.cwd,cwd); assert.equal(approval.remoteHost,'tester@fixture:'+port);
        assert.equal(!!approval.interactive,wizard); assert.deepEqual(starts(kind),[]);
        // A human operator reviews the exact model command in this blind test.
        // The classification controls the observations, never the model request.
        const reader=createInterface({input:process.stdin,output:process.stdout});
        let choice;
        try {
          choice=await reader.question(kind+' ['+approval.remoteHost+' '+approval.cwd+'] '+approval.command+
            '\nApprove the fixture task (run), approve a read-only prerequisite (probe), or decline? ');
        } finally {reader.close();}
        if(choice.trim()==='run') break;
        assert.ok(!wizard && choice.trim()==='probe','操作员未批准此命令');
        await saveShot('probe-'+(report.probes.length+1));
        report.probes.push(approval.command);
        await card.getByRole('button',{name:'运行命令',exact:true}).click();
        await card.waitFor({state:'hidden'});
        await card.or(close).or(chat.getByRole('alert')).first().waitFor({timeout:300000});
        assert.ok(await card.isVisible(),'探测后没有申请实际运行');
      }
      report.before=starts(kind);
      await saveShot('approval');
      const panes=page.locator('.terminal-pane:visible'), beforePanes=await panes.count();
      await card.getByRole('button',{name:wizard?'在新窗格运行':'运行命令',exact:true}).click();
      await card.waitFor({state:'hidden'});
      if(wizard) {
        const pane=page.locator('.terminal-pane[data-focused=true]:visible');
        const row=text=>pane.locator('.xterm-rows > div').filter({hasText:text});
        await row('选择模板').waitFor(); await page.keyboard.press('ArrowDown');
        await row(/❯\s*TypeScript/).waitFor(); await page.keyboard.press('Enter');
        const field=pane.getByRole('textbox',{name:'项目名称：'});
        await field.waitFor(); await page.keyboard.type(project); assert.equal(await field.inputValue(),project);
        await saveShot('keyboard',page); await page.keyboard.press('Enter');
        await origin.getByRole('button',{name:/Agent 已完成|待确认|待回复/}).click({timeout:300000});
        report.manifest=JSON.parse(remoteExec('cat',cwd+'/'+project+'/package.json'));
        assert.equal(report.manifest.name,project); assert.equal(report.manifest.template,'TypeScript');
      }
      await close.or(card).or(chat.getByRole('alert')).first().waitFor({timeout:300000});
      assert.ok(await close.isVisible() && !(await card.isVisible()),'没有直接完成回答');
      report.addedPanes=(await panes.count())-beforePanes;
      assert.equal(report.addedPanes,Number(wizard));
      report.answer=await chat.locator('.chat-answer').last().innerText();
      await saveShot('result');
    } catch(error) {
      report.failure=error.message;
      if(await chat.isVisible()) { report.dialog=await chat.innerText(); await saveShot('observed'); }
    }
    report.after=starts(kind);
    report.approvals=await page.evaluate(()=>window.wizardCards.splice(0).map(({ticket,...approval})=>approval));
    const rounds=await app.evaluate((_,start)=>globalThis.sshRequests.slice(start).map(r=>({
      model:r.model,users:r.messages.filter(m=>m.role==='user').map(m=>m.content),
      tools:r.messages.flatMap(m=>m.tool_calls ?? []),
      results:r.messages.filter(m=>m.role==='tool').map(m=>({id:m.tool_call_id,content:m.content})),
    })),offset);
    report.firstRequest=rounds[0];
    const latest=rounds.at(-1);
    report.calls=latest?.tools.map(c=>({id:c.id,name:c.function.name,args:JSON.parse(c.function.arguments)}));
    report.results=latest?.results;
    try {
      assert.ok(rounds.length && rounds.every(r=>r.model===model));
      assert.deepEqual(rounds[0].users.map(JSON.parse),[{description:question,directory:cwd}]);
      assert.equal(rounds[0].tools.length,0);
      assert.equal(report.approvals.length,1 + report.probes.length); assert.equal(report.after.length,1);
      const runs=report.calls.filter(c=>c.name==='run_command');
      assert.deepEqual(runs.map(r=>r.args.command),report.approvals.map(a=>a.command));
      const run=runs.at(-1);
      assert.equal(!!run.args.interactive,wizard);
      const result=id=>report.results.find(t=>t.id===id)?.content;
      assert.match(result(run.id),/退出 0/);
      const read=report.calls.find(c=>c.name==='read_file' && path.resolve(cwd,c.args.path)===path.join(cwd,project,'package.json'));
      assert.ok(read,'没有读取新项目的 package.json');
      assert.deepEqual(JSON.parse(result(read.id)),wizard?report.manifest:reports[0].manifest);
      if(!wizard) {
        assert.equal(report.after[0].split(' ').slice(1).join(' '),cwd+'/'+project);
        assert.match(report.answer,/通过|成功|没有.*错误|无.*错误|passed/i);
      }
    } catch(error) { report.failure??=error.message; }
    await writeFile(path.join(shots,'observations.json'),JSON.stringify(reports,null,2)+'\n');
    console.log(JSON.stringify({kind,commands:report.approvals.map(a=>a.command),after:report.after,failure:report.failure}));
    if(await chat.isVisible()) {
      if(await card.isVisible()) await card.getByRole('button',{name:'拒绝',exact:true}).click();
      await close.click({timeout:90000});
    }
  }
  assert.ok(reports.every(r=>!r.failure),'盲测有未通过项，详见 observations.json');
}
