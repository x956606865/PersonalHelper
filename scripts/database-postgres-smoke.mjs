import {permitFixtureSshFiles} from './ssh-fixture-files.mjs';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdir,mkdtemp,readFile,rm,writeFile,readdir,rename,stat} from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {_electron} from 'playwright-core';

const root=await mkdtemp('/private/tmp/rei-db-'),profile=path.join(root,'profile');
const reviewTls=process.argv.includes('--review-tls')?await import('./database-review-tls.mjs'):undefined;
let tlsFixture;
const connectionImport=process.argv.includes('--connection-import');
const filterSort=process.argv.includes('--filter-sort');
const sqlQueries=process.argv.includes('--sql');
const savedSql=process.argv.includes('--saved-sql');
const activity=process.argv.includes('--activity');
const statementStats=process.argv.includes('--statement-stats');
const explain=process.argv.includes('--explain');
const metadata=process.argv.includes('--metadata');
const completion=process.argv.includes('--completion');
const foreignKeys=process.argv.includes('--foreign-keys');
const compare=process.argv.includes('--table-compare');
const observation=process.argv.includes('--observation');
const rankedPlan=process.argv.includes('--ranked-plan');
const layout=process.argv.includes('--layout');
const space=process.argv.includes('--space');
const history=process.argv.includes('--history');
const lockChain=process.argv.includes('--lock-chain');
const sqlTabs=process.argv.includes('--sql-tabs');
const csvExport=process.argv.includes('--csv-export');
const restoreTabs=process.argv.includes('--restore-tabs');
const fullCsv=process.argv.includes('--full-csv');
const statementScope=process.argv.includes('--statement-scope');
const agentAccess=process.argv.includes('--agent-access');
const agentQuery=process.argv.includes('--agent-query');
const agentUpdate=process.argv.includes('--agent-update');
const agentReminder=process.argv.includes('--agent-reminder');
const agentUpdateBlind=process.argv.includes('--agent-update-blind');
const taskPermissions=process.argv.includes('--agent-task-permissions');
const scopeBlind=process.argv.includes('--agent-scope-blind');
const extensionBlind=process.argv.includes('--agent-extension-blind');
const scopeUpgrade=process.argv.includes('--agent-scope-upgrade');
const upgradeBlind=process.argv.includes('--agent-upgrade-blind');
const transactions=process.argv.includes('--external-pg-transactions');
const cancel=process.argv.includes('--external-pg-cancel');
const readCompatibility=process.argv.includes('--read-compatibility');
const mcpUpdateConnection=process.argv.includes('--mcp-update-connection');
const savedQaUpdate=process.argv.includes('--saved-qa-update');
const reviewedUpdate=process.argv.includes('--external-reviewed-update');
const accountPreview=process.argv.includes('--account-scope-preview');
const manualAccount=process.argv.includes('--manual-saved-account');
const savedAccount=process.argv.includes('--saved-readonly-account');
const psycopg=process.argv.includes('--psycopg');
const streamResults=process.argv.includes('--stream-results');
const sessionArchive=process.argv.includes('--session-archive');
const panelCancel=process.argv.includes('--panel-cancel');
const clientSessions=panelCancel || process.argv.includes('--client-sessions');
const grantOverview=process.argv.includes('--grant-overview');
const renewalMinutes=process.argv.includes('--manual-renewal-hour')?60:process.argv.includes('--manual-renewal')?15:0;
const manualExpiry=process.argv.includes('--manual-expiry');
const sshCleanup=process.argv.includes('--manual-role-cleanup');
const manualReadonly=renewalMinutes || sshCleanup || manualExpiry || process.argv.includes('--manual-readonly');
const externalClients=transactions || cancel || process.argv.includes('--external-pg-clients');
const readonlyWire=process.argv.includes('--agent-readonly-uri');
const queryFreshness=process.argv.includes('--agent-query-freshness');
const queryEvidence=queryFreshness || process.argv.includes('--agent-query-evidence');
const shippingDueDateBlind=process.argv.includes('--agent-shipping-due-date-blind');
const shippingBlind=shippingDueDateBlind || process.argv.includes('--agent-shipping-blind');
const columnScope=process.argv.includes('--agent-column-scope');
const scriptReview=process.argv.includes('--agent-script-review');
const scriptEvidence=process.argv.includes('--agent-script-evidence');
const scriptStop=process.argv.includes('--agent-script-stop');
const scriptHistory=process.argv.includes('--agent-script-history');
const managedScript=process.argv.includes('--agent-managed-script');
const scriptBlind=process.argv.includes('--agent-script-blind');
const projectBinding=process.argv.includes('--project-binding')?await import('./database-project-binding.mjs'):undefined;
const projectRouting=process.argv.includes('--project-routing')?await import('./database-project-routing.mjs'):undefined;
const restoreMcp=process.argv.includes('--restore-mcp')?await import('./database-restore-mcp.mjs'):undefined;
const waitApproval=process.argv.includes('--wait-approval');
const clientCredentials=process.argv.includes('--client-credentials')?await import('./database-client-credentials.mjs'):undefined;
const clientScope=process.argv.includes('--client-database-scope')?await import('./database-client-scope.mjs'):undefined;
const recoverGrants=process.argv.includes('--recover-grants');
const releaseAccess=process.argv.includes('--release-access')?await import('./database-release-access.mjs'):undefined;
const resumeApproval=process.argv.includes('--resume-approval');
const projectFixtures=projectRouting || restoreMcp || waitApproval || clientCredentials || clientScope || recoverGrants || releaseAccess || resumeApproval;
const localProject=clientScope?'订单':'库存';
const multiMcp=process.argv.includes('--multi-mcp');
const localName=clientScope?'生产':projectFixtures||multiMcp?'QA':'本机开发库',remoteName=projectFixtures?'QA':multiMcp?'生产（测试库）':'远端预发布库';
const shots=reviewTls || projectFixtures || projectBinding || multiMcp || mcpUpdateConnection || savedQaUpdate || reviewedUpdate || accountPreview || manualAccount || savedAccount || psycopg || readCompatibility || streamResults || sessionArchive || clientSessions || grantOverview || manualReadonly || externalClients || queryEvidence || shippingBlind || columnScope || scriptReview || scriptEvidence || scriptStop || scriptHistory || managedScript || scriptBlind || readonlyWire || upgradeBlind || scopeUpgrade || extensionBlind || scopeBlind || taskPermissions || agentUpdateBlind || agentReminder || agentUpdate || agentQuery || agentAccess || connectionImport || statementScope || fullCsv || restoreTabs || csvExport || sqlTabs || lockChain || history || space || layout || rankedPlan || observation || compare || foreignKeys || completion || metadata || explain || statementStats || filterSort || sqlQueries || savedSql || activity ? path.join(root,'baseline-screenshots') : path.resolve('docs/plans/assets/database-postgres');
const tag='rei-db-'+randomUUID().slice(0,8),network=tag+'-net',password=randomUUID()+(connectionImport?'@:/中文':''),database='inventory';
const docker=(...args)=>execFileSync('docker',args,{encoding:'utf8'}).trim();
const fixtures=[];
function container(name,args){const id=docker('run','--rm','-d','--name',tag+'-'+name,...args);fixtures.push(id);return id;}
const port=(id,target)=>docker('port',id,target).split(':').at(-1);
async function initialize(id,marker) {
  for(let n=0;;n++){
    try{docker('exec',id,'pg_isready','-h','127.0.0.1','-d',database);break;}catch(e){if(n===50)throw e;await delay(250);}
  }
  const sql=`create schema ops; create table ops."Service checks" (id integer primary key, origin text not null, note text);
    insert into ops."Service checks" select i,'${marker}',case when i=1 then null else 'check '||i end from generate_series(1,53) i;
    create role browser login password '${password}'; grant usage on schema ops to browser;
    grant select on ops."Service checks" to browser;`;
  docker('exec',id,'psql','-U','postgres','-d',database,'-v','ON_ERROR_STOP=1','-c',sql);
}
let app,page;
async function launch(openDatabase=true){
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+profile,'--use-mock-keychain'],env:{...process.env,HOME:root,ZDOTDIR:root,...(tlsFixture?{NODE_EXTRA_CA_CERTS:tlsFixture.pem}:{})}});
  await permitFixtureSshFiles(app,[path.join(root,'ssh_config'),path.join(root,'key')]);
  page=await app.firstWindow();page.setDefaultTimeout(18000);await page.emulateMedia({reducedMotion:'reduce'});
  if(openDatabase)await page.getByRole('button',{name:'数据库',exact:true}).click();
}
async function save(name,host,p,ssh){
  await page.getByRole('button',{name:'新建连接'}).click();
  const dialog=page.getByRole('dialog',{name:'新建数据库连接'});
  await dialog.getByLabel('连接名',{exact:true}).fill(name);
  if(projectFixtures)await dialog.getByLabel('所属项目').selectOption({label:ssh?'订单':localProject});
  if(projectBinding)await projectBinding.selectOnCreate(dialog,ssh);
  if(ssh)await dialog.getByLabel('连接方式').selectOption('ssh');
  if(connectionImport){
    const input=dialog.getByLabel('从连接串填入');
    const paste=text=>input.evaluate((el,text)=>{
      const data=new DataTransfer();data.setData('text/plain',text);
      el.dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:data}));
    },text);
    await paste('prisma://accelerate.prisma-data.net/?api_key=fixture-only');
    await dialog.getByRole('alert').filter({hasText:'代理地址'}).waitFor();
    const uri=(ssh?'postgresql':'postgres')+'://browser:'+encodeURIComponent(password)+'@'+host+':'+p+'/'+database;
    await paste(ssh?'DATABASE_URL="'+uri+'?schema=ops&sslmode=disable"':uri);
    assert.equal(await input.inputValue(),'');
    assert.equal(await dialog.getByLabel('数据库密码').inputValue(),password);
    assert.equal(await dialog.getByLabel('连接名',{exact:true}).inputValue(),name);
    assert.equal(await dialog.getByLabel(/^数据库地址/).inputValue(),host);
    assert.equal(await dialog.getByLabel('端口').inputValue(),p);
    assert.equal(await dialog.getByLabel('默认 Schema').inputValue(),ssh?'ops':'');
  }else{
    await dialog.getByLabel(/^数据库地址/).fill(host);await dialog.getByLabel('端口').fill(p);
    await dialog.getByLabel('库名',{exact:true}).fill(database);await dialog.getByLabel('用户名').fill('browser');
    if(!ssh){
      await dialog.getByLabel('数据库密码').fill('invalid-fixture-password');
      await dialog.getByRole('button',{name:'测试连接'}).click();
      await dialog.getByRole('alert').filter({hasText:/password authentication failed/i}).waitFor();
    }
    await dialog.getByLabel('数据库密码').fill(password);
  }
  await dialog.getByRole('button',{name:'测试连接'}).click();
  await dialog.getByText('连接测试成功').waitFor();
  if(projectFixtures || multiMcp || (accountPreview || manualAccount) && ssh)await dialog.getByLabel('允许 AI 按账号范围读取（项目 MCP 免审批）').check();
  if(savedAccount && !ssh){
    const opt=dialog.getByLabel('允许 AI 按账号范围读取（项目 MCP 免审批）');
    assert.equal(await opt.isChecked(),false);await opt.check();
    const dir=path.resolve(process.env.REI_ACCOUNT_SHOTS??'docs/plans/assets/database-saved-account');await mkdir(dir,{recursive:true});
    await dialog.screenshot({path:path.join(dir,'setting.png')});
  }
  if(connectionImport && ssh){
    const dir=path.resolve('docs/plans/assets/connection-import');await mkdir(dir,{recursive:true});
    await dialog.screenshot({path:path.join(dir,'database.png')});
  }else if(ssh)await dialog.screenshot({path:path.join(shots,'connection.png')});
  await dialog.getByRole('button',{name:'保存连接'}).click();
}
async function preview(label,marker){
  const area=page.getByRole('region',{name:'当前数据库连接'});
  await area.getByRole('heading',{name:label,exact:true}).waitFor();await area.getByText(database,{exact:true}).waitFor();
  await area.getByRole('button',{name:'表浏览',exact:true}).click();
  await area.getByRole('button',{name:'Service checks',exact:true}).dblclick();
  const rows=area.getByRole('table',{name:'数据预览'}).locator('tbody tr');
  await rows.first().getByText(marker,{exact:true}).waitFor();assert.equal(await rows.count(),10);
  assert.ok((await rows.locator('td:nth-child(2)').allTextContents()).every(v=>v===marker));
  assert.equal(await rows.first().locator('td').nth(2).innerText(),'NULL');
}
try{
  await mkdir(shots,{recursive:true});docker('network','create',network);
  const pgArgs=['-e','POSTGRES_PASSWORD='+randomUUID(),'-e','POSTGRES_DB='+database,'postgres:17-alpine'];
  if(waitApproval || projectRouting || accountPreview || streamResults || sessionArchive || queryEvidence || statementScope || fullCsv || restoreTabs || csvExport || sqlTabs || history || savedSql || statementStats || explain || completion || compare || observation || rankedPlan)pgArgs.push('-c','shared_preload_libraries=pg_stat_statements','-c','pg_stat_statements.track_utility=off');
  const local=container('local',['-p','127.0.0.1::5432',...pgArgs]);
  const remote=container('remote',['--network',network,'--network-alias','db-internal',...pgArgs]);
  await Promise.all([initialize(local,'LOCAL'),initialize(remote,'REMOTE')]);
  if(filterSort){
    docker('exec',remote,'psql','-U','postgres','-d',database,'-v','ON_ERROR_STOP=1','-c',`create table ops.job_runs (
      id integer primary key,status text not null,checked_at timestamp not null,note text);
      insert into ops.job_runs select i, case when i in (79,164) then 'failed' else 'passed' end,
      timestamp '2026-11-24 09:00' + ((i-1)/10)*interval '1 minute',
      case when i=121 then null when i=122 then '' when i<=100 then 'worker_%' else 'worker' end
      from generate_series(1,200) i; grant select on ops.job_runs to browser;`);
  }
  const psql=(id,statement)=>docker('exec',id,'psql','-XAt','-U','postgres','-d',database,'-v','ON_ERROR_STOP=1','-c',statement);
  if(compare){
    const {seedComparison}=await import('./database-table-compare-smoke.mjs');
    for(const id of [local,remote])seedComparison(psql,id);
  }
  if(foreignKeys){
    const {seedReferences}=await import('./database-related-record-smoke.mjs');
    seedReferences(psql,local,'LOCAL');seedReferences(psql,remote,'REMOTE');
  }
  if(sqlQueries || savedSql){
    const {seed}=await import('./database-readonly-sql.mjs');
    seed(psql,local,'payments');seed(psql,remote,'worker');
  }
  if(waitApproval || projectRouting || streamResults || sessionArchive || statementScope || fullCsv || restoreTabs || csvExport || sqlTabs || history || savedSql || explain || completion || compare || rankedPlan)for(const id of [local,remote])psql(id,'CREATE EXTENSION pg_stat_statements');
  if(completion)for(const [id,column] of [[local,'local_note'],[remote,'region']]){
    psql(id,`CREATE TABLE ops.deployments (id integer primary key, ${column} text);
      INSERT INTO ops.deployments VALUES (42,'east'); GRANT SELECT ON ops.deployments TO browser`);
  }
  assert.equal(docker('port',remote),'');
  if(reviewTls)tlsFixture=reviewTls.start(root,network,container,docker);
  const jump=container('jump',['--network',network,'-p','127.0.0.1::22','reipanel-ssh-smoke:local','sh','-ec',
    'ssh-keygen -A && exec /usr/sbin/sshd -D -e -o AllowTcpForwarding=local -o '+(reviewTls?'"PermitOpen=db-internal:5432 tls-db:5432 wrong-db:5432 auth-db:5432"':'PermitOpen=db-internal:5432')]);
  execFileSync('ssh-keygen',['-q','-t','ed25519','-N','','-f',path.join(root,'key')]);
  execFileSync('docker',['exec','-i',jump,'sh','-c','cat >/home/tester/.ssh/authorized_keys'],{input:await readFile(path.join(root,'key.pub'))});
  const sshPort=port(jump,'22/tcp');
  const pub=docker('exec',jump,'sh','-ec','while [ ! -s /etc/ssh/ssh_host_ed25519_key.pub ]; do sleep 0.1; done; cat /etc/ssh/ssh_host_ed25519_key.pub');
  await writeFile(path.join(root,'known_hosts'),'[127.0.0.1]:'+sshPort+' '+pub+'\n');
  const config=path.join(root,'ssh_config');
  await writeFile(config,'Host staging-db\n HostName 127.0.0.1\n '+(connectionImport?'':'IdentityFile '+root+'/key\n')+' IdentitiesOnly yes\n UserKnownHostsFile '+root+'/known_hosts\n');
  const legacyCredential=await clientCredentials?.seedLegacy(profile);
  await launch();await page.evaluate(host=>localStorage.setItem('reipanel.ssh.hosts',JSON.stringify([host])),
    {name:'运维跳板',target:'tester@staging-db',port:Number(sshPort),config,...(connectionImport?{auth:{method:'key',identity:path.join(root,'key')}}:{})});
  if(projectFixtures)await (await import('./database-project-routing.mjs')).seed(page);
  if(projectBinding)await projectBinding.seed(page);
  await save(localName,'127.0.0.1',port(local,'5432/tcp'),false);await preview(localName,'LOCAL');
  await page.getByLabel('Schema',{exact:true}).selectOption('public');await page.getByText('当前 Schema 没有可读表。').waitFor();
  await page.getByLabel('Schema',{exact:true}).selectOption('ops');await preview(localName,'LOCAL');
  await save(remoteName,'db-internal','5432',true);await preview(remoteName,'REMOTE');
  await page.getByRole('button',{name:'下一页'}).click();
  const rows=()=>page.getByRole('table',{name:'数据预览'}).locator('tbody tr');
  await rows().first().getByText('11',{exact:true}).waitFor();assert.equal(await rows().count(),10);
  if(projectBinding)await projectBinding.rebind(page,()=>psql(remote,"SELECT pid FROM pg_stat_activity WHERE application_name='reiPanel database browser' ORDER BY pid"));
  await page.locator('.db-page').screenshot({path:path.join(shots,'remote.png')});
  await page.getByRole('button',{name:'列结构',exact:true}).click();
  const columns=page.getByRole('table',{name:'列结构'});assert.deepEqual(await columns.locator('tbody tr').first().locator('td:nth-child(-n+4)').allTextContents(),['id','integer','否','是']);
  await page.locator('.db-page').screenshot({path:path.join(shots,'columns.png')});
  if(resumeApproval)await (await import('./database-resume-approval.mjs')).exercise(app,page);
  const releasedGrant=await releaseAccess?.exercise(app,page);
  if(recoverGrants)await (await import('./database-recover-grants.mjs')).exercise(app,page);
  const scopedClients=await clientScope?.exercise(app,page);
  const credentialRun=await clientCredentials?.exercise(app,page,legacyCredential);
  if(waitApproval)await (await import('./database-wait-approval.mjs')).exercise(app,page,psql,local,remote);
  if(projectRouting)await projectRouting.exercise(app,page,psql,local,remote);
  if(queryEvidence)await (await import('./database-query-evidence.mjs')).exercise(app,page,psql,remote,{freshness:queryFreshness});
  if(shippingBlind)await (await import('./database-shipping-blind.mjs')).exercise(app,page,psql,local,remote,{dueDate:shippingDueDateBlind});
  if(columnScope)await (await import('./database-column-scope.mjs')).exercise(app,page,psql,remote,profile);
  if(scriptReview)await (await import('./database-script-review.mjs')).exercise(app,page,psql,local,remote,root);
  if(scriptEvidence)await (await import('./database-script-evidence.mjs')).exercise(app,page,psql,local,remote,root);
  const stoppedScripts=scriptStop?await (await import('./database-script-stop.mjs')).beforeRestart(app,page,psql,local,remote,root):undefined;
  const scriptAudit=scriptHistory?await (await import('./database-script-history.mjs')).beforeRestart(app,page,psql,local,remote,root):undefined;
  if(scriptBlind||managedScript){
    const test=managedScript?await import('./database-managed-script.mjs'):await import('./database-script-blind.mjs');
    try{await test.exercise(app,page,psql,local,remote,root);}
    finally{
      for(const pane of await page.locator('.terminal-pane[data-session-id]').all())
        await page.evaluate(id=>window.reiPanel.terminal.close(id),await pane.getAttribute('data-session-id'));
    }
  }
  if(readCompatibility)await (await import('./database-read-compatibility.mjs')).exercise(app,page,psql,remote);
  const sharedMcp=multiMcp?await import('./database-multi-mcp.mjs'):undefined;
  const savedMcp=await sharedMcp?.exercise(app,page,psql,local,remote,localName,remoteName);
  if(reviewTls)await reviewTls.exercise(page,tlsFixture.proxy,docker,password);
  if(mcpUpdateConnection)await (await import('./database-mcp-update-connection.mjs')).exercise(app,page,psql,remote,password);
  if(savedQaUpdate)await (await import('./database-saved-qa-update.mjs')).exercise(app,page,psql,remote,password);
  if(reviewedUpdate)await (await import('./database-external-reviewed-update.mjs')).exercise(app,page,psql,local,remote);
  if(accountPreview)await (await import('./database-account-scope-preview.mjs')).exercise(app,page,psql,remote);
  if(manualAccount)await (await import('./database-manual-saved-account.mjs')).exercise(app,page,psql,remote,password);
  if(savedAccount)await (await import('./database-saved-account.mjs')).exercise(app,page,psql,local,port(local,'5432/tcp'),password);
  if(psycopg)await (await import('./database-psycopg-smoke.mjs')).exercise(app,page,psql,local,remote,
    'postgresql://browser:'+encodeURIComponent(password)+'@127.0.0.1:'+port(local,'5432/tcp')+'/inventory');
  const streaming=streamResults?await import('./database-stream-results.mjs'):undefined;
  const streamed=streaming && await streaming.record(app,page,psql,remote);
  const archive=sessionArchive?await import('./database-session-archive.mjs'):undefined;
  const archived=archive&&await archive.record(app,page,psql,remote);
  if(clientSessions)await (await import('./database-client-sessions.mjs')).exercise(app,page,psql,remote,panelCancel);
  if(grantOverview)await (await import('./database-grant-overview.mjs')).exercise(app,page,psql,local,remote);
  if(manualReadonly){
    // Disconnect existing sessions on the disposable jump host; keep its listener and published port.
    const interruptSsh=sshCleanup?()=>docker('exec',jump,'sh','-ec',`
      for file in /proc/[0-9]*/comm; do
        read -r name < "$file" || continue
        case "$name" in sshd|sshd-session|sshd-auth)
          pid=\${file#/proc/}; pid=\${pid%/comm}
          [ "$pid" = 1 ] || kill -KILL "$pid" 2>/dev/null || true
        esac
      done`):undefined;
    await (await import('./database-manual-readonly.mjs')).exercise(app,page,psql,remote,{expiry:manualExpiry,renewal:renewalMinutes,interruptSsh});
  }
  if(externalClients)await (await import('./database-external-clients.mjs')).exercise(app,page,psql,remote,{transactions,cancel});
  if(readonlyWire)await (await import('./database-readonly-uri.mjs')).exercise(app,page,psql,remote);
  if(upgradeBlind)await (await import('./database-upgrade-blind.mjs')).exercise(app,page,psql,remote);
  if(scopeUpgrade)await (await import('./database-scope-upgrade.mjs')).exercise(app,page,psql,remote);
  if(extensionBlind)await (await import('./database-extension-blind.mjs')).exercise(app,page,psql,remote);
  if(scopeBlind)await (await import('./database-scope-blind.mjs')).exercise(app,page,psql,remote);
  if(taskPermissions)await (await import('./database-task-permissions.mjs')).exercise(app,page,psql,remote);
  if(agentUpdateBlind)await (await import('./database-update-blind.mjs')).exercise(app,page,psql,local,remote);
  if(agentReminder)await (await import('./database-agent-reminder.mjs')).exercise(app,page,psql,remote);
  if(agentUpdate)await (await import('./database-agent-update.mjs')).exercise(app,page,psql,local,remote);
  if(agentQuery)await (await import('./database-agent-query.mjs')).exercise(app,page,psql,remote);
  const quitRole=agentAccess?await (await import('./database-agent-access.mjs')).exercise(app,page,psql,remote):undefined;
  if(statementScope)await (await import('./database-statement-scope.mjs')).verifyStatementScope(app,page,psql,local,remote,root);
  if(fullCsv)await (await import('./database-full-csv.mjs')).verifyFullCsv(app,page,psql,local,remote,root);
  if(csvExport)await (await import('./database-csv-export.mjs')).verifyCsvExport(app,page,psql,local,remote,root);
  if(sqlTabs)await (await import('./database-sql-tabs.mjs')).verifySqlTabs(page,psql,local,remote);
  if(history)await (await import('./database-history.mjs')).recordHistory(page,psql,remote);
  if(space)await (await import('./database-space.mjs')).verifySpace(page,psql,local,remote);
  if(layout)await (await import('./database-layout.mjs')).verifyLayout(page);
  if(rankedPlan)await (await import('./database-ranked-plan.mjs')).verifyRankedPlan(page,psql,local,remote);
  if(observation)await (await import('./database-statement-observation.mjs')).verifyObservation(page,psql,local,remote);
  if(compare)await (await import('./database-table-compare-smoke.mjs')).verifyComparison(page,psql,local,remote);
  if(foreignKeys)await (await import('./database-related-record-smoke.mjs')).verifyRelatedRecord(app,page);
  if(completion)await (await import('./database-completion-smoke.mjs')).verifyCompletion(page,psql,local,remote);
  if(metadata)await (await import('./database-schema-smoke.mjs')).verifyLive(page,psql,local,remote);
  if(explain)await (await import('./database-explain.mjs')).verifyExplain(page,psql,local,remote);
  if(statementStats)await (await import('./database-statement-stats.mjs')).verifyStatementStats(page,psql,local,remote);
  if(lockChain)await (await import('./database-activity.mjs')).verifyLockChain(page,psql,local,remote);
  if(activity)await (await import('./database-activity.mjs')).verifyActivity(page,psql,local,remote);
  if(filterSort)await (await import('./database-table-filters.mjs')).verifyTableFilters(page);
  if(sqlQueries)await (await import('./database-readonly-sql.mjs')).verifySql(page,psql,local,remote);
  if(savedSql)await (await import('./database-saved-sql.mjs')).saveRanking(page);
  if(restoreTabs)await (await import('./database-restore-tabs.mjs')).prepareTabs(page,psql,local,remote);
  const restoreFixture=await restoreMcp?.prepare(app,page);
  const files=await readdir(path.join(profile,'database-connections'));assert.equal(files.length,2);
  for(const file of files)assert.ok(!(await readFile(path.join(profile,'database-connections',file),'utf8')).includes(password));
  if(connectionImport){
    const profiles=await Promise.all(files.map(async name=>JSON.parse(await readFile(path.join(profile,'database-connections',name),'utf8'))));
    const tunnel=profiles.find(p=>p.ssh),copy=tunnel.ssh.auth.identity;
    assert.equal(path.dirname(copy),path.join(profile,'ssh-key-files'));
    assert.equal((await stat(copy)).mode & 0o777,0o600);
    await rename(path.join(root,'key'),path.join(root,'removed.pem'));
  }
  await app.close();app=undefined;
  if(quitRole)assert.equal(psql(remote,"SELECT count(*) FROM pg_roles WHERE rolname='"+quitRole+"'"),'1');
  if(restoreMcp){
    const sessions=()=>[local,remote].map(host=>Number(docker('exec',host,'psql','-XAt','-U','postgres','-d','postgres','-c',
      "SELECT sessions FROM pg_stat_database WHERE datname='inventory'")));
    const before=sessions();
    await launch(false);
    await restoreMcp.verifyRestored(page,restoreFixture,before,sessions);
    await app.close();app=undefined;
    await launch(false);
    await restoreMcp.verifyStopped(page,restoreFixture);
    await page.getByRole('button',{name:'数据库',exact:true}).click();
  }else await launch();
  if(releaseAccess)await releaseAccess.afterRestart(page,releasedGrant);
  if(clientScope)await clientScope.afterRestart(app,page,scopedClients);
  if(clientCredentials)await clientCredentials.afterRestart(app,page,credentialRun);
  if(projectBinding)await projectBinding.verifyRestart(page,localName,remoteName);
  if(sharedMcp)await sharedMcp.afterRestart(page,savedMcp,localName,remoteName);
  if(savedAccount){
    const {profiles}=await page.evaluate(()=>window.reiPanel.database.request({kind:'list'}));
    assert.equal(profiles.find(p=>p.name===localName).aiReadonlyAccount,true);
    assert.ok(!profiles.find(p=>p.name===remoteName).aiReadonlyAccount);
  }
  if(renewalMinutes)await (await import('./database-manual-renewal.mjs')).afterRestart(page,renewalMinutes);
  if(streamed)await streaming.verify(page,psql,remote,streamed);
  if(archived)await archive.verify(page,psql,remote,archived);
  if(stoppedScripts)await (await import('./database-script-stop.mjs')).afterRestart(page,stoppedScripts);
  if(scriptAudit)await (await import('./database-script-history.mjs')).afterRestart(page,scriptAudit);
  if(agentUpdate)await (await import('./database-agent-update.mjs')).afterRestart(page);
  if(agentAccess){
    await (await import('./database-agent-access.mjs')).afterRestart(page);
    assert.equal((await stat(path.join(profile,'database-agent-access.sqlite'))).mode & 0o777,0o600);
  }
  if(restoreTabs)await (await import('./database-restore-tabs.mjs')).verifyRestoredTabs(page,psql,local,remote);
  if(history)await (await import('./database-history.mjs')).verifyHistory(page,psql,local,remote);
  if(savedSql)await (await import('./database-saved-sql.mjs')).verifyRanking(page,psql,local,remote);
  const switchTo=(name,project)=>page.getByRole('navigation',{name:'数据库连接'}).getByRole('button',{name:localName===remoteName?name+' '+project:name,exact:true}).click();
  await switchTo(localName,localProject);await preview(localName,'LOCAL');
  await switchTo(remoteName,'订单');await preview(remoteName,'REMOTE');
  await page.getByRole('button',{name:'断开连接'}).click();await page.getByText('已断开此 SSH 隧道。').waitFor();
  await page.getByRole('button',{name:'重新连接'}).click();await preview(remoteName,'REMOTE');
  if(connectionImport){
    await page.getByRole('button',{name:'SQL 查询',exact:true}).click();
    const editor=page.getByRole('textbox',{name:'SQL 草稿'});
    await editor.fill('SELECT current_schema(),origin FROM "Service checks" LIMIT 1');await editor.press('Meta+Enter');
    const result=page.getByRole('table',{name:'SQL 查询结果'});
    await result.getByRole('cell',{name:'REMOTE',exact:true}).waitFor();
    await result.getByRole('cell',{name:'ops',exact:true}).waitFor();
    await page.getByRole('button',{name:'表浏览',exact:true}).click();
  }
  if(metadata)await (await import('./database-schema-smoke.mjs')).verifyRestart(page);
  docker('stop','-t','0',jump);fixtures.splice(fixtures.indexOf(jump),1);
  await page.getByText('已断连',{exact:true}).waitFor();assert.equal(await page.getByRole('table',{name:'数据预览'}).count(),0);
  if(metadata)await (await import('./database-schema-smoke.mjs')).verifyOffline(page);
  await page.locator('.db-page').screenshot({path:path.join(shots,'disconnect.png')});
  await switchTo(localName,localProject);await preview(localName,'LOCAL');
  await page.getByRole('button',{name:'下一页'}).click();await rows().first().getByText('11',{exact:true}).waitFor();
  await page.locator('.db-page').screenshot({path:path.join(shots,'local.png')});
  if(statementStats){
    const unloaded=container('unloaded',['-p','127.0.0.1::5432','-e','POSTGRES_PASSWORD='+randomUUID(),'-e','POSTGRES_DB='+database,'postgres:17-alpine']);
    await initialize(unloaded,'NO_PRELOAD');
    psql(unloaded,'CREATE EXTENSION pg_stat_statements');
    await save('未预加载测试库','127.0.0.1',port(unloaded,'5432/tcp'),false);
    await page.getByRole('button',{name:'SQL 耗时排行',exact:true}).click();
    await page.getByText('扩展已安装，服务端尚未预加载 pg_stat_statements。').waitFor();
    console.log('PASS: installed extension without preload shows a distinct reason');
  }
  console.log('PASS: packaged app, persisted profiles, read-only catalogs, primary key, NULL, two pages, LOCAL/REMOTE isolation, lost SSH and local query after disconnect');
} catch(e){if(page && !page.isClosed())console.error((await page.locator('body').innerText()).slice(-2500));throw e;}
finally{if(app)await app.close().catch(()=>{});for(const id of fixtures.reverse())docker('rm','-f',id);docker('network','rm',network);await rm(root,{recursive:true,force:true});}
