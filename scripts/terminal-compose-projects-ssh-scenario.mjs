import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdir,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {promisify} from 'node:util';
import {installComposeCli,sshEngine} from './terminal-compose-ssh-engine.mjs';
import {openTerminalTool} from './terminal-tool-picker.mjs';

const exec=promisify(execFile);

export async function verify(ctx){
  const {page,editor,run,root,port,container,docker,put,remoteExec,shots,tag}=ctx;
  const logs=ctx.projectLogChat ? await import('./terminal-compose-project-log-chat-scenario.mjs') : ctx.projectLogs ? await import('./terminal-compose-project-logs-scenario.mjs') : undefined;
  const projects=['orders','inventory'];
  const label='rei.acceptance='+tag,ids=new Set();
  const deployment=name=>path.join(root,'deploy',name);
  const engine=sshEngine(ctx,ids,label);
  let forwarded=false;
  function snapshot(){
    return Object.fromEntries(projects.map(name=>{
      const matches=docker('ps','-aq','--no-trunc','--filter','label='+label,'--filter','label=com.docker.compose.project='+name).split('\n');
      assert.equal(matches.length,1);assert.ok(matches[0]);
      const [started,state]=docker('inspect','--format','{{.State.StartedAt}} {{.State.Status}}',matches[0]).split(' ');
      assert.equal(state,'running');
      return [name,{id:matches[0],started}];
    }));
  }
  try{
    installComposeCli(ctx);
    for(const name of projects){
      assert.equal(docker('ps','-aq','--filter','label=com.docker.compose.project='+name),'','测试需要未占用的项目名 '+name);
      const dir=deployment(name),file=path.join(dir,'service.yaml');
      const source=logs ? logs.fixture(name,label,tag) : `name: source-${name}
services:
  api:
    image: debian:bookworm-slim
    network_mode: none
    labels: ["${label}"]
    environment:
      APP_MARKER: ${name.toUpperCase()}_CONFIG
    command: ["sh", "-c", "echo ${name.toUpperCase()}_LOG; exec sleep 600"]
`;
      remoteExec('mkdir','-p',dir);put(file,source);
      await mkdir(dir,{recursive:true});await writeFile(file,source);
      docker('compose','--project-directory',dir,'-p',name,'-f',file,'create','--pull','never');
      for(const id of docker('compose','--project-directory',dir,'-p',name,'-f',file,'ps','--all','-q','--no-trunc').split('\n'))ids.add(id);
      await rm(file); // Only the SSH host retains configuration during the UI scenario.
    }
    assert.equal(ids.size,logs?5:2);
    await engine.start();forwarded=true;
    await engine.startFixtures(async()=>{
      for(const name of projects)await exec('docker',['exec','-u','tester','-w',deployment(name),container,'docker','compose','-p',name,'-f','service.yaml','start']);
    });
    await run('cd ~',0);
    if(logs){await logs.verify({...ctx,ids,engine});return;}
    const draft='printf "%s" ';
    await editor.fill(draft);
    const before=snapshot();
    await openTerminalTool(page,'容器工作区');
    const panel=page.getByRole('dialog',{name:'容器工作区'});
    const button=name=>panel.getByRole('button',{name,exact:true});
    await button('Compose').click();
    const list=panel.getByRole('region',{name:'主机上的 Compose 项目'});
    assert.match(await panel.locator('.docker-environment').innerText(),new RegExp('tester@fixture:'+port));
    for(const name of projects){
      const item=button('打开项目 '+name);
      await item.getByText(deployment(name),{exact:true}).waitFor();
      await item.getByText('运行中 1',{exact:true}).waitFor();
    }
    await panel.screenshot({path:path.join(shots,'projects.png')});
    const results={};
    for(const name of projects){
      await button('打开项目 '+name).click();
      await panel.locator('.compose-head strong').getByText(name,{exact:true}).waitFor();
      await button('查看 api 运行详情').click();
      const env=panel.getByRole('row').filter({has:page.getByRole('rowheader',{name:'APP_MARKER',exact:true})});
      await env.getByText('一致',{exact:true}).waitFor();
      const values=await env.getByRole('cell').allTextContents();
      assert.deepEqual(values,[name.toUpperCase()+'_CONFIG',name.toUpperCase()+'_CONFIG','一致']);
      await env.evaluate(el=>el.scrollIntoView({block:'center'}));
      await panel.screenshot({path:path.join(shots,name+'-config.png')});
      await button('查看日志').click();
      const log=panel.getByLabel('容器日志',{exact:true});
      await log.getByText(name.toUpperCase()+'_LOG',{exact:false}).waitFor();
      const output=await log.innerText();assert.ok(!output.includes(projects.find(n=>n!==name).toUpperCase()+'_LOG'));
      await panel.screenshot({path:path.join(shots,name+'-log.png')});
      results[name]={directory:deployment(name),values,output};
      await button('返回服务画布').click();await button('返回项目列表').click();await list.waitFor();
    }
    await button('关闭').click();assert.equal(await editor.inputValue(),draft);
    // Complete the retained command; record pwd from the actual originating shell.
    await editor.press('End');await editor.pressSequentially('"$PWD" > ~/workspace-result');await editor.press('Enter');
    await page.getByRole('group',{name:draft+'"$PWD" > ~/workspace-result',exact:true}).getByLabel('退出 0').waitFor();
    const cwd=remoteExec('cat','/home/tester/workspace-result');assert.equal(cwd,'/home/tester');
    const after=snapshot();assert.deepEqual(after,before);assert.deepEqual(engine.denied,[]);
    await writeFile(path.join(shots,'verification.json'),JSON.stringify({host:'tester@fixture:'+port,draft,cwd,results,before,after},null,2)+'\n');
    console.log('PASS: SSH project list, separate configuration and logs, retained home draft, identical container IDs and StartedAt.');
  }finally{
    if(forwarded)engine.close();
    const fixtures=docker('ps','-aq','--filter','label='+label).split('\n').filter(Boolean);
    if(fixtures.length)docker('rm','-f',...fixtures);
  }
}
