import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {_electron} from 'playwright-core';

const root=await mkdtemp('/private/tmp/rei-project-git-');
const shots=path.resolve('docs/plans/assets/project-git-local-changes');
const repo=root+'/orders',other=root+'/other',remote=root+'/origin.git';
const env={...process.env,HOME:root,ZDOTDIR:root,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:root+'/.gitconfig'};
const git=(cwd,...args)=>execFileSync('git',['-C',cwd,...args],{env,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
async function commit(cwd,file,contents,title){
  await writeFile(cwd+'/'+file,contents);git(cwd,'add',file);git(cwd,'commit','-qm',title);
}
let app;
try{
  await mkdir(shots,{recursive:true});
  await writeFile(env.GIT_CONFIG_GLOBAL,'[user]\n name = Test\n email = test@example.invalid\n[init]\n defaultBranch = main\n');
  git(root,'init','--bare',remote);git(root,'clone',remote,repo);
  git(repo,'config','user.name','Test');git(repo,'config','user.email','test@example.invalid');
  await commit(repo,'order.txt','base','initial');git(repo,'push','-u','origin','main');
  git(root,'clone',remote,other);await commit(other,'deploy.txt','v2','更新部署配置');git(other,'push');
  git(other,'switch','-c','release');await commit(other,'report.txt','report','添加订单报表');git(other,'push','origin','release');
  git(other,'switch','-c','overlap');await commit(other,'order.txt','incoming','修改同一订单');git(other,'push','origin','overlap');
  git(repo,'fetch');await writeFile(repo+'/order.txt','local draft');await writeFile(repo+'/notes.txt','untracked');
  app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data='+root+'/profile','--use-mock-keychain'],env});
  const page=await app.firstWindow();page.setDefaultTimeout(15000);await page.emulateMedia({reducedMotion:'reduce'});
  await page.evaluate(()=>window.reiPanel.navigation.set('projects',true));
  const created=await page.evaluate(()=>window.reiPanel.projects.create({id:crypto.randomUUID(),name:'订单服务',category:'software'}));assert.ok(created.ok);
  const button=name=>page.getByRole('button',{name,exact:true});
  await button('项目').click();await page.getByRole('button',{name:/订单服务/}).click();
  await page.getByRole('tab',{name:'Git',exact:true}).click();
  await app.evaluate(({dialog},repo)=>{const orig=dialog.showOpenDialog;
    dialog.showOpenDialog=async()=>{dialog.showOpenDialog=orig;return {canceled:false,filePaths:[repo]};};},repo);
  await button('登记仓库').first().click();
  const branch=page.getByLabel('切换分支'),branchBadge=page.locator('.git-props .badge-accent');
  await page.getByText('有未提交改动',{exact:true}).waitFor();
  await branch.selectOption('origin/release');await branchBadge.filter({hasText:/^release$/}).waitFor();
  await branch.selectOption('main');await branchBadge.filter({hasText:/^main$/}).waitFor();
  await button('pull').click();await page.getByText('已同步（以本地记录的远端为准）',{exact:true}).waitFor();
  assert.equal(git(repo,'show','HEAD:deploy.txt'),'v2');
  await page.getByRole('combobox',{name:'来源分支'}).selectOption('release');
  await page.getByRole('checkbox',{name:/添加订单报表/}).check();await button('应用 1 个提交').click();
  await page.getByTitle('领先 1 个提交').waitFor();await button('push').click();await page.getByTitle('领先 0 个提交').waitFor();
  assert.equal(git(remote,'show','main:report.txt'),'report');assert.equal(git(remote,'show','main:order.txt'),'base');
  const head=git(repo,'rev-parse','HEAD');
  await branch.selectOption('origin/overlap');const output=page.locator('.git-log').filter({hasText:'would be overwritten'});
  await output.waitFor();assert.match(await output.innerText(),/order\.txt/);
  assert.equal(git(repo,'branch','--show-current'),'main');assert.equal(git(repo,'rev-parse','HEAD'),head);
  assert.equal(await readFile(repo+'/order.txt','utf8'),'local draft');assert.equal(await readFile(repo+'/notes.txt','utf8'),'untracked');
  await page.locator('.toast').first().waitFor({state:'hidden'});
  await output.locator('..').screenshot({path:shots+'/protected-file.png'});
  console.log('PASS: packaged Git panel switch, pull, cherry-pick, push, overlapping file and untracked draft.');
}finally{await app?.close();await rm(root,{recursive:true,force:true});}
