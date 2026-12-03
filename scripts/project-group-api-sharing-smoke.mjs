import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron } from 'playwright-core';

const profile = await mkdtemp(path.join(tmpdir(), 'rei-group-sharing-'));
const shots = path.resolve(process.env.REI_TEST_SCREENSHOTS ?? 'docs/plans/assets/project-group-sharing');
let app;
try {
  await mkdir(shots,{recursive:true});
  await writeFile(path.join(profile,'navigation.json'),JSON.stringify(['projects','http']));
  app = await _electron.launch({
    executablePath:path.resolve('out/Rei 工作台-darwin-' + process.arch + '/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args:['--core-user-data=' + profile, '--use-mock-keychain'],
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(12000);
  await page.emulateMedia({colorScheme:'light',reducedMotion:'reduce'});
  const win = await app.browserWindow(page);
  await win.evaluate(w => w.setContentSize(1180,780));
  const [be,fe,orders] = await page.evaluate(async () => {
    const api = window.reiPanel;
    const ids = [];
    for (const name of ['商城后端','商城前端']) {
      const project = await api.projects.create({id:crypto.randomUUID(),name,category:'software'});
      if (!project.ok) throw Error(project.error.message);
      ids.push(project.value.id);
    }
    const http = api.httpForProject(ids[0]);
    const trade = await http.createFolder(null,'交易');
    const orders = await http.createFolder(trade.id,'订单');
    await http.createFolder(null,'内部工具');
    return [...ids,orders.id];
  });
  const button = (value, parent=page) => parent.getByRole('button',{name:value, exact:true});
  await button('项目').click(); await button('新建项目组').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('项目组名称').fill('商城联调');
  await dialog.locator('.ws-member-option').filter({hasText:'商城后端'}).click();
  await dialog.locator('.ws-member-option').filter({hasText:'商城前端'}).click();
  await button('接口共享',dialog).click();
  await button('添加共享',dialog).click();
  await dialog.getByLabel('来源项目').selectOption(be);
  assert.equal(await dialog.getByLabel('只读使用方').inputValue(),fe);
  await dialog.getByLabel('可读范围').selectOption('folders');
  await button('创建项目组',dialog).click();
  await dialog.getByText('请为每项共享选择至少一个目录，或选择全部接口。').waitFor();
  const target = dialog.getByLabel('交易 / 订单',{exact:true});
  await target.check(); await target.press('Shift+Tab'); await page.keyboard.press('Tab');
  assert.equal(await target.evaluate(el => el.matches(':focus-visible')),true);
  await page.screenshot({path:path.join(shots,'group-sharing.png'),animations:'disabled'});
  await win.evaluate(w => w.setContentSize(960,610));
  const save = button('创建项目组',dialog);
  await button('取消',dialog).focus(); await page.keyboard.press('Tab');
  assert.equal(await save.evaluate(el => el.matches(':focus-visible')),true);
  const bounds = await save.boundingBox();
  assert.ok(bounds && bounds.y + bounds.height <= 610);
  await page.screenshot({path:path.join(shots,'group-sharing-compact.png'),animations:'disabled'});
  await save.click(); await dialog.waitFor({state:'hidden'});
  const shares = () => page.evaluate(async () => (await window.reiPanel.projectGroups.list()).value[0].apiShares);
  assert.deepEqual(await shares(),[{sourceProjectId:be,consumerProjectId:fe,folderIds:[orders]}]);
  const edit = async () => {
    await page.getByRole('button',{name:/切换工作空间/}).click();
    await button('编辑项目组 商城联调').click();
    await button('接口共享',dialog).click();
  };
  await edit();
  assert.equal(await target.isChecked(),true);
  await button('移除共享',dialog).click(); await button('保存修改',dialog).click();
  await dialog.waitFor({state:'hidden'}); assert.deepEqual(await shares(),[]);
  await edit(); await button('添加共享',dialog).click();
  await button('保存修改',dialog).click(); await dialog.waitFor({state:'hidden'});
  assert.equal((await shares())[0].folderIds,null);
  await edit(); await button('成员与模块',dialog).click();
  const feMember = dialog.locator('.ws-member-option').filter({hasText:'商城前端'});
  await feMember.click(); await feMember.click();
  await button('保存修改',dialog).click(); await dialog.waitFor({state:'hidden'});
  assert.deepEqual(await shares(),[]);
  console.log('PASS project group one-way sharing, folder scope, explicit revoke, member removal, desktop + compact UI');
} finally {
  await app?.close().catch(()=>{});
  await rm(profile,{recursive:true,force:true});
}
