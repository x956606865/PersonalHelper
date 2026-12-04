import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron } from 'playwright-core';
import electron from 'electron';

const root = await mkdtemp(path.join(os.tmpdir(), 'rei-service-recovery-'));
const shots = path.resolve('docs/plans/assets/background-service-recovery');
const profile = path.join(root, 'profile');
let app;
try {
  await mkdir(profile);
  await mkdir(shots, {recursive: true});
  await writeFile(path.join(profile, 'navigation.json'), JSON.stringify(['projects','services','today']));
  const packaged = process.argv.includes('--packaged');
  const args = ['--core-user-data=' + profile, '--use-mock-keychain'];
  app = await _electron.launch({
    executablePath: packaged ? path.resolve('out/Rei 工作台-darwin-' + process.arch + '/Rei 工作台.app/Contents/MacOS/reiPanel') : electron,
    args: packaged ? args : ['.', ...args],
  });
  const page = await app.firstWindow();
  const win = await app.browserWindow(page);
  await win.evaluate(w => { w.setContentSize(1180, 820); w.focus(); });
  page.setDefaultTimeout(15000);
  await page.emulateMedia({colorScheme:'light', reducedMotion:'reduce'});
  await app.evaluate(({dialog, Notification}, dir) => {
    dialog.showOpenDialog = async () => ({canceled:false,filePaths:[dir]});
    globalThis.recoveryNotifications = [];
    Notification.prototype.show = function () { globalThis.recoveryNotifications.push([this.title, this.body]); };
  }, root);
  const ids = await page.evaluate(async () => {
    const api = window.reiPanel;
    const take = r => { if (!r.ok) throw Error(JSON.stringify(r.error)); return r.value; };
    const project = async name => take(await api.projects.create({id:crypto.randomUUID(),name,category:'software'})).id;
    const backend = await project('订单后台'), frontend = await project('订单前端');
    take(await api.projectGroups.create({id:crypto.randomUUID(),name:'订单研发组',projectIds:[backend,frontend],primaryProjectId:backend,hiddenTabs:[]}));
    async function add(name, linkedProjectId, config = {}) {
      const selection = take(await api.services.chooseDirectory({}));
      return take(await api.services.create({id:crypto.randomUUID(), projectId:null, linkedProjectId, name,
        directorySelectionId:selection.selectionId, startCommand:'exec sleep 600', stopCommand:null, ports:[], actions:[], ...config})).id;
    }
    const owned = await add('订单事件监听', backend, {startCommand:'echo 订单事件监听已就绪 && exec sleep 600'});
    const daemon = await add('订单索引守护', backend, {kind:'background', startCommand:'echo start >> starts && touch alive',
      statusCommand:'test -f alive',stopCommand:'rm -f alive'});
    const failing = await add('重试上限验证', null, {startCommand:'echo failed >> failures && exit 7'});
    const cancel = await add('取消重试验证', null, {startCommand:'echo once >> canceled && exit 7'});
    await add('项目开发进程', null, {projectId:backend});
    await add('前端预览代理', frontend);
    return {backend, owned, daemon, failing, cancel};
  });
  const btn = (name, parent = page) => parent.getByRole('button', {name,exact:true});
  const choose = (name, group) => page.getByRole('region',{name:group?'项目组列表':'单个项目列表'}).locator('.ws-switcher-main').filter({hasText:name}).click();
  const list = page.locator('.ws-split-side');
  const shot = name => page.screenshot({path:path.join(shots,name+'.png'),animations:'disabled'});
  const runtime = id => page.evaluate(async id => (await window.reiPanel.services.getRuntime({projectId:null})).value.find(r=>r.serviceId === id), id);
  async function until(check, ms = 35000) {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (await check()) return; await delay(200); }
    throw Error('Condition timed out: ' + check);
  }
  const start = id => page.evaluate(async id => { const r = await window.reiPanel.services.start({serviceId:id}); if(!r.ok) throw Error(r.error.message); }, id);

  await btn('项目视角', page.getByRole('navigation',{name:'主导航'})).click();
  await choose('订单研发组', true);
  await btn('后台服务').click();
  await list.getByText('前端预览代理').waitFor();
  await list.getByText('订单事件监听').waitFor();
  assert.doesNotMatch(await list.innerText(), /项目开发进程|重试上限验证/);
  await btn('订单前端').click();
  assert.doesNotMatch(await list.innerText(), /订单事件监听|订单索引守护/);
  await btn('全部（2）').click();
  await shot('group');
  await page.getByRole('button',{name:'切换工作空间，当前：订单研发组',exact:true}).click();
  await choose('订单后台', false);
  await btn('后台服务').click();
  await list.getByText('订单事件监听').click();
  assert.doesNotMatch(await list.innerText(), /前端预览代理|项目开发进程|重试上限验证/);
  await btn('新建服务').first().click();
  const form = page.getByRole('dialog',{name:'新建服务'});
  assert.equal(await form.getByLabel('关联项目').inputValue(), ids.backend);
  await btn('取消',form).click();
  await btn('启动').click();
  await until(async () => (await runtime(ids.owned)).run.state === 'running');
  const original = (await runtime(ids.owned)).run.pid;
  await btn('概览').click();
  await win.evaluate(w => w.focus());
  process.kill(original,'SIGTERM');
  await page.locator('.toast').filter({hasText:'订单事件监听 · 服务已中断'}).waitFor();
  await until(async () => { const r = await runtime(ids.owned); return r.run.state === 'running' && r.run.pid !== original && r.recoveryMessage?.includes('已恢复'); });
  await btn('后台服务').click();
  await list.getByText('订单事件监听').click();
  await page.getByText('服务已恢复运行。',{exact:true}).waitFor();
  await page.locator('.log-view').getByText('订单事件监听已就绪', {exact:true}).waitFor();
  await shot('project');
  await btn('停止').click();
  await start(ids.daemon);
  await start(ids.failing);
  await start(ids.cancel);
  await btn('概览').click();
  await win.evaluate(w => w.hide());
  await unlink(path.join(root,'alive'));
  await until(async () => (await runtime(ids.cancel)).retryPending);
  await page.evaluate(async id => {
    const stopped = await window.reiPanel.services.stop({serviceId:id});
    if (!stopped.ok) throw Error(stopped.error.message);
  }, ids.cancel);
  await until(async () => (await readFile(path.join(root,'starts'),'utf8')).trim().split('\n').length === 2, 55000);
  await until(async () => (await runtime(ids.daemon)).recoveryMessage?.includes('已恢复'));
  const notices = await app.evaluate(() => globalThis.recoveryNotifications);
  assert.ok(notices.some(([title]) => title.includes('订单索引守护')));
  assert.equal((await runtime(ids.owned)).run.state,'stopped');
  await until(async () => (await runtime(ids.failing)).recoveryMessage?.includes('已暂停'),100000);
  assert.equal(await readFile(path.join(root,'canceled'),'utf8'),'once\n');
  assert.equal((await readFile(path.join(root,'failures'),'utf8')).trim().split('\n').length,4);
  assert.equal((await readFile(path.join(root,'starts'),'utf8')).trim().split('\n').length,2);
  console.log('Verified scoped navigation, default association, real process recovery, focused toast, hidden-window native notice, daemon health check, manual stop and retry limit.');
} finally {
  if (app) {
    await app.evaluate(({dialog}) => { dialog.showMessageBox = async () => ({response:0}); }).catch(()=>{});
    await app.close();
  }
  await rm(root,{recursive:true,force:true});
}
