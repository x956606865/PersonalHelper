import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron } from 'playwright-core';

const profile = await mkdtemp(path.join(tmpdir(), 'rei-db-refused-'));
const shots = path.resolve(process.env.REI_TEST_SCREENSHOTS ?? 'docs/plans/assets/database-connection-error');
let app;
try {
  await mkdir(shots, { recursive: true });
  await writeFile(path.join(profile, 'navigation.json'), JSON.stringify(['database']));
  const server = createServer().listen(0, '::');
  await once(server, 'listening');
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));

  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({
    executablePath: path.resolve('out/Rei 工作台-darwin-' + process.arch + '/Rei 工作台.app/Contents/MacOS/reiPanel'),
    env, args: ['--core-user-data=' + profile, '--use-mock-keychain'],
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  const win = await app.browserWindow(page);
  await win.evaluate(w => w.setContentSize(1000, 800));
  const button = name => page.getByRole('button', { name, exact: true });
  await button('新建连接').click();
  const form = page.getByRole('dialog', { name: '新建数据库连接' });
  const url = form.getByLabel('从连接串填入');
  await url.fill('postgresql://postgres@localhost:' + port + '/postgres');
  await url.press('Enter');
  const message = host => host + ':' + port + ' 拒绝了连接';
  for (const host of ['127.0.0.1', 'localhost']) {
    await form.getByLabel('数据库地址', { exact: true }).fill(host);
    await button('测试连接').click();
    const alert = form.getByRole('alert').filter({ hasText: message(host) });
    await alert.waitFor();
    assert.match(await alert.innerText(), /PostgreSQL 已启动/);
    assert.doesNotMatch(await alert.innerText(), /AggregateError|Error invoking remote method/);
  }
  await button('取消').focus();
  await page.keyboard.press('Shift+Tab');
  assert.equal(await button('测试连接').evaluate(el => el.matches(':focus-visible')), true);
  await form.screenshot({ path: path.join(shots, 'refused.png') });
  await button('保存连接').click();
  await form.waitFor({state:'hidden'});
  await page.getByRole('region', { name: '当前数据库连接' }).getByRole('alert')
    .filter({ hasText: message('localhost') }).waitFor();
  console.log('PASS: refused IPv4 and localhost connections in the test dialog and saved connection view.');

} finally {
  await app?.close();
  await rm(profile, { recursive: true, force: true });
}
