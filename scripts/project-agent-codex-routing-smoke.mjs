import assert from 'node:assert/strict';
import {execFileSync,spawn} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {_electron} from 'playwright-core';
import {startRoutingFixture} from './project-agent-database-routing.mjs';

// Live acceptance with the signed-in Codex CLI, a packaged macOS app and local PostgreSQL server tools.
// Only synthetic data is sent to the model. Run explicitly with node scripts/project-agent-codex-routing-smoke.mjs.
const root=await mkdtemp(path.join(tmpdir(),'rei-real-client-'));
const repo=path.join(root,'orders'), profile=path.join(root,'profile');
const evidence=path.resolve('docs/plans/assets/project-agent-client-routing');
const modelTools=['list_connections','request_access','access_status','list_tables','describe_table','read_rows','query_sql','release_access'];
const markers={};
let app,fixture,child;
try {
  await Promise.all([repo,profile,evidence].map(dir=>mkdir(dir,{recursive:true})));
  execFileSync('git',['init','-q',repo]);
  fixture=await startRoutingFixture(root);
  // Use opaque flags so guessing a database name cannot pass the business-data assertion.
  const socket=(await readFile(path.join(root,'pg','postmaster.pid'),'utf8')).split('\n')[4];
  for(const name of ['qa','dev']) {
    const db='orders_'+name;
    const tag='route-'+randomUUID().slice(0,13);
    execFileSync('psql',['-Xq','-v','ON_ERROR_STOP=1','-p',String(fixture.port),'-h',socket,'-U','fixture_admin','-d',db],
      {input:"UPDATE public.environment_marker SET label = '"+tag+"';"});
    markers[name]=tag;
  }
  await writeFile(path.join(profile,'navigation.json'),JSON.stringify(['projects','database']));
  const env={...process.env};delete env.ELECTRON_RUN_AS_NODE;
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain'],env});
  const page=await app.firstWindow();
  page.setDefaultTimeout(12000);
  await app.evaluate(({dialog,clipboard},repo)=>{
    let clip='';
    clipboard.writeText=s=>{clip=s;};
    clipboard.readText=()=>clip;
    dialog.showOpenDialog=async()=>({canceled:false,filePaths:[repo]});
  },repo);
  const ids=await page.evaluate(async({port,password})=>{
    const api=window.reiPanel, take=r=>{if(!r.ok)throw Error(r.error.message);return r.value;};
    const p=take(await api.projects.create({id:crypto.randomUUID(),name:'订单系统',category:'software'}));
    const selection=take(await api.projectDirectory.choose({projectId:p.id}));
    take(await api.projectDirectory.set({id:p.id,expectedRevision:p.revision,selectionId:selection.selectionId}));
    const targets={};
    for(const key of ['qa','dev']) {
      const id=targets[key]=crypto.randomUUID();
      await api.database.request({kind:'save',profile:{id,name:'订单 '+key.toUpperCase(),projectId:p.id,host:'127.0.0.1',
        port,database:'orders_'+key,user:'reviewer',aiReadonlyAccount:true,tls:false},password});
    }
    const options={includeDatabase:true,connectionIds:Object.values(targets)};
    const diff=await api.projectAgent.preview(p.id,options);
    await api.projectAgent.apply(p.id,options,diff.hash);
    return targets;
  },{port:fixture.port,password:fixture.password});
  const db=op=>page.evaluate(operation=>window.reiPanel.database.request({kind:'agentAccess',operation}),op);
  await db({action:'start',profiles:Object.values(ids)});
  await db({action:'copyConfig'});
  const config=await app.evaluate(({clipboard})=>JSON.parse(clipboard.readText()).mcpServers['rei-database']);
  await page.getByRole('button',{name:'数据库',exact:true}).click();
  await page.getByRole('button',{name:'AI 访问',exact:true}).click();
  const buttonCard=id=>page.locator('#db-approval-'+id);
  const prompts=[
    '查 QA 库的 public.environment_marker 表，返回 label 的实际值。',
    '换 Dev 再跑一次。',
    '查一下订单系统 public.environment_marker 表里 label 的实际值。',
  ];
  const report={client:execFileSync('codex',['--version'],{encoding:'utf8'}).trim(),scenarios:[]};
  let session;
  for(const [index,question] of prompts.entries()){
    const target=['qa','dev'][index], previous=new Set((await db({action:'state'})).grants.map(g=>g.id));
    const args=['exec','--json','--ignore-user-config','--approve-for-me','-C',repo,
      '--disable','shell_tool','--disable','unified_exec','--disable','plugins',
      '-c','model_reasoning_effort="low"','-c','shell_environment_policy.inherit="none"',
      '-c','mcp_servers.rei-database.url='+JSON.stringify(config.url),
      '-c','mcp_servers.rei-database.bearer_token_env_var="REI_ACCEPTANCE_TOKEN"',
      '-c','mcp_servers.rei-database.enabled_tools='+JSON.stringify(modelTools),
    ];
    if(index===1)args.push('resume',session);
    if(index===2)args.push('--ephemeral');
    args.push(question);
    child=spawn('codex',args,{cwd:repo,env:{...env,REI_ACCEPTANCE_TOKEN:config.headers.Authorization.slice(7)},stdio:['ignore','pipe','pipe']});
    let raw='',done=false;
    child.stdout.on('data',d=>raw+=d);child.stderr.resume();
    const finished=new Promise(resolve=>child.once('close',code=>{done=true;resolve(code);}));
    let approved;
    const deadline=Date.now()+180000;
    try{
      while(!done && Date.now()<deadline) {
        const {grants}=await db({action:'state'});
        for(const grant of grants.filter(g=>!previous.has(g.id) && g.status==='pending' && g.id!==approved)) {
          assert.ok(target,'Ambiguous prompt produced an application');
          assert.equal(grant.profileId,ids[target],'Client applied to the wrong environment');
          assert.equal(approved,undefined,'Duplicate application');
          const card=buttonCard(grant.id);
          await card.getByRole('button',{name:'批准使用账号',exact:true}).waitFor();
          await card.screenshot({path:path.join(evidence,target+'-approval.png')});
          await card.getByRole('button',{name:'批准使用账号',exact:true}).click();
          approved=grant.id;
        }
        await delay(350);
      }
    }finally{ if(!done)child.kill(); }
    const code=await finished;
    const events=raw.split('\n').filter(Boolean).flatMap(line=>{try{return [JSON.parse(line)];}catch{return [];}});
    const errors=events.filter(e=>e.type==='turn.failed'||e.type==='error');
    // Diagnostics contain no prompts, tool arguments, headers, raw events or tokens.
    if(code!==0) {
      const reason=errors.at(-1)?.message??errors.at(-1)?.error?.message??'CLI exited or timed out';
      throw Error('Codex phase '+(index+1)+' failed ('+code+'): '+reason.replaceAll(config.headers.Authorization.slice(7),'[redacted]').replaceAll(fixture.password,'[redacted]').replace(/Bearer\s+\S+|sk-\S+|https?:\/\/\S+/gi,'[redacted]').slice(0,300));
    }
    if(!index){session=events.find(e=>e.type==='thread.started')?.thread_id;assert.ok(session);}
    const answer=events.filter(e=>e.item?.type==='agent_message').at(-1)?.item.text??'';
    const calls=events.filter(e=>e.type==='item.completed'&&e.item?.type==='mcp_tool_call').map(e=>e.item.tool);
    const grants=(await db({action:'state'})).grants.filter(g=>!previous.has(g.id));
    if(target){
      assert.ok(approved,'Expected a database approval, tools: '+calls.join(','));
      assert.ok(answer.includes(markers[target]),'Answer did not contain the database marker');
      assert.equal(grants.length,1);assert.equal(grants[0].status,'released');
      const {entries}=await db({action:'history',id:approved});
      assert.ok(entries.some(entry=>entry.operation==='query'&&entry.outcome==='success'));
    }else{
      assert.equal(grants.length,0);
      assert.ok(!calls.includes('request_access'));
      assert.match(answer,/QA/i);assert.match(answer,/Dev/i);assert.match(answer,/选|哪个|哪一|确认|哪种|哪套|请问|[?？]/);
    }
    assert.ok(!answer.includes(config.headers.Authorization.slice(7)) && !answer.includes(fixture.password));
    report.scenarios.push({question,tools:calls,answer,grant:target?'released':null});
    console.log('PASS phase',index+1,'applications',grants.length,'tools',calls.join(','));
  }
  report.rulesSha256=createHash('sha256').update(await readFile(path.join(repo,'AGENTS.md'))).digest('hex');
  await writeFile(path.join(evidence,'verification.json'),JSON.stringify(report,null,2)+'\n');
}finally{
  if(child&&child.exitCode===null&&child.signalCode===null)child.kill();
  try{await app?.close();}finally{await fixture?.close();await rm(root,{recursive:true,force:true});}
}
