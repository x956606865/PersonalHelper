import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { _electron } from 'playwright-core';

const profile = await mkdtemp(path.join(tmpdir(), 'rei-db-password-'));
const shots = path.resolve(process.env.REI_TEST_SCREENSHOTS ?? 'docs/plans/assets/database-connection-error');
const password = randomUUID();
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', env: { ...env, POSTGRES_PASSWORD: password } }).trim();
let app, page, container;
async function launch(failure) {
  app = await _electron.launch({
    executablePath: path.resolve('out/Rei 工作台-darwin-' + process.arch + '/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args: ['--core-user-data=' + profile, '--use-mock-keychain'], env,
  });
  await app.evaluate(({safeStorage}, mode) => {
    if (mode !== 'none') safeStorage.encryptStringAsync = async () => { throw Error('Test: async key provider unavailable'); };
    if (mode === 'both') safeStorage.encryptString = () => { throw Error('Test: keychain unavailable'); };
  }, failure);
  page = await app.firstWindow();
  page.setDefaultTimeout(12000);
  await page.emulateMedia({colorScheme:'light', reducedMotion:'reduce'});
  const win = await app.browserWindow(page);
  await win.evaluate(w => w.setContentSize(1150, 750));
}
const button = name => page.getByRole('button', {name, exact:true});
const online = () => page.getByText('已连接',{exact:true}).waitFor();
async function testAndSave(dialog) {
  await button('测试连接').click();
  await dialog.getByText('连接测试成功').waitFor();
  await button('保存连接').click();
  await dialog.waitFor({state:'hidden'});
  await online();
}
try {
  await mkdir(shots, {recursive:true});
  await writeFile(path.join(profile,'navigation.json'), JSON.stringify(['database']));
  container = docker('run','--rm','-d','-p','127.0.0.1::5432','-e','POSTGRES_PASSWORD','postgres:17-alpine');
  const port = docker('port',container,'5432/tcp').split(':').at(-1);
  let ready = false;
  for (let i=0; i<60 && !ready; i++) {
    ready = docker('exec',container,'sh','-c','pg_isready -q -h 127.0.0.1 && echo ok || true') === 'ok';
    if (!ready) await delay(200);
  }
  assert.ok(ready, 'PostgreSQL is ready');
  await launch('async');
  await button('新建连接').click();
  let dialog = page.getByRole('dialog');
  await dialog.getByLabel('连接名',{exact:true}).fill('订单开发库');
  await dialog.getByLabel('端口',{exact:true}).fill(port);
  await dialog.getByLabel('数据库密码').fill(password);
  await testAndSave(dialog);
  const [saved] = await page.evaluate(async () => (await window.reiPanel.database.request({kind:'list'})).profiles);
  const file = path.join(profile, 'database-connections', saved.id + '.json');
  const stored = async (location=file) => {
    const data = await readFile(location,'utf8');
    assert.ok(!data.includes(password));
    return JSON.parse(data);
  };
  const encrypted = (await stored()).secret;
  assert.ok(encrypted);
  await app.close();
  await launch('both');
  await online();
  await button('编辑连接').click();
  dialog = page.getByRole('dialog');
  await dialog.getByLabel('数据库密码').fill(password);
  await testAndSave(dialog);
  assert.equal((await stored()).secret, encrypted);
  await button('新建连接').click();
  dialog = page.getByRole('dialog');
  const sessionName = '订单测试库';
  await dialog.getByLabel('连接名',{exact:true}).fill(sessionName);
  await dialog.getByLabel('端口',{exact:true}).fill(port);
  await dialog.getByLabel('数据库密码').fill(password);
  await testAndSave(dialog);
  const sessionProfile = await page.evaluate(async name => (await window.reiPanel.database.request({kind:'list'})).profiles.find(p=>p.name===name), sessionName);
  const sessionFile = path.join(profile, 'database-connections', sessionProfile.id + '.json');
  await page.getByText(/连接已保存，密码仅在本次运行中记住/).waitFor();
  await page.screenshot({path:path.join(shots,'keychain-save.png')});
  const temporary = await stored(sessionFile);
  assert.ok(temporary.sessionPasswordId && !temporary.secret);
  await button('断开连接').click();
  await button('重新连接').click();
  await online();
  await app.close();

  await launch('none');
  await button(sessionName).click();
  await button('输入密码').click();
  dialog = page.getByRole('dialog');
  await dialog.getByLabel('数据库密码').fill(password);
  await testAndSave(dialog);
  assert.ok((await stored(sessionFile)).secret && !(await stored(sessionFile)).sessionPasswordId);
  await app.close();
  await launch('none');
  await button(sessionName).click();
  await online();
  await page.screenshot({path:path.join(shots,'reopened.png')});
  console.log('PASS: PostgreSQL password auth, test → save with a failed async provider → restart, both providers unavailable → reconnect, password re-entry after restart → encrypted persistence.');
} finally {
  try { await app?.close(); } finally {
    if (container) docker('rm','-f',container);
    await rm(profile,{recursive:true,force:true});
  }
}
