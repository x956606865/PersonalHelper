import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { _electron } from 'playwright-core';

const root = await mkdtemp('/private/tmp/rei-workspace-entry-');
const profile = path.join(root, 'profile');
const shots = path.resolve(process.env.REI_TEST_SCREENSHOTS ?? 'docs/plans/assets/workspace-agent-entry');
const frontend = '商城前端', backend = '商城后端', group = '商城联调';
let app;
try {
  await mkdir(shots, { recursive: true });
  await mkdir(profile);
  await writeFile(path.join(profile, 'navigation.json'), JSON.stringify(['projects', 'http', 'terminal', 'database']));
  const fixtures = [[frontend, 'checkout-web', '结算页交互'], [backend, 'order-api', '订单状态设计']];
  for (const [, repo, title] of fixtures) {
    const folder = path.join(root, repo, 'docs', 'design');
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, 'checkout.md'), '# ' + title + '\n');
  }
  const env = { ...process.env, HOME: root, CODEX_HOME: path.join(root, '.codex') };
  delete env.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({
    executablePath: path.resolve('out/Rei 工作台-darwin-' + process.arch + '/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args: ['--core-user-data=' + profile, '--use-mock-keychain'], env,
  });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(12000);
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  const win = await app.browserWindow(page);
  await win.evaluate(w => w.setContentSize(1200, 800));
  const ids = await page.evaluate(async ({ frontend, backend, group }) => {
    const api = window.reiPanel;
    const take = r => { if (!r.ok) throw Error(r.error.message); return r.value; };
    const create = async name => take(await api.projects.create({ id: crypto.randomUUID(), name, category: 'software' })).id;
    const fe = await create(frontend), be = await create(backend);
    const g = take(await api.projectGroups.create({ id: crypto.randomUUID(), name: group,
      projectIds: [be, fe], primaryProjectId: be, hiddenTabs: [] }));
    return { fe, be, group: g.id };
  }, { frontend, backend, group });
  const button = (name, parent = page) => parent.getByRole('button', { name, exact: true });
  const dlg = name => page.getByRole('dialog', { name, exact: true });
  const card = name => page.locator('.ws-dir-card').filter({ has: page.getByText(name, { exact: true }) });
  const shot = name => page.screenshot({ path: path.join(shots, name + '.png'), animations: 'disabled' });
  async function switchTo(name, grouped) {
    const switcher = dlg('选择项目工作空间');
    await switcher.getByRole('region', { name: grouped ? '项目组列表' : '单个项目列表' })
      .locator('.ws-switcher-main').filter({ hasText: name }).click();
    await page.getByRole('navigation', { name: '项目导航：' + name }).waitFor();
  }
  async function bind(name, repo) {
    await app.evaluate(({ dialog }, location) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [location] });
    }, path.join(root, repo));
    await button('设置目录', card(name)).click();
    await button('Finder', card(name)).waitFor();
  }
  await button('项目视角', page.getByRole('navigation', { name: '主导航' })).click();
  await switchTo(frontend, false);
  await bind(frontend, 'checkout-web');
  await button('接口共享').click();
  const sharing = dlg('编辑项目组');
  await button('添加共享', sharing).click();
  assert.equal(await sharing.getByLabel('来源项目').inputValue(), ids.be);
  assert.equal(await sharing.getByLabel('只读使用方').inputValue(), ids.fe);
  await button('保存修改', sharing).click();
  await sharing.waitFor({ state: 'hidden' });
  await page.getByRole('heading', { name: frontend, exact: true }).waitFor();
  await button('项目 Agent 与 MCP', card(frontend)).click();
  const agent = dlg('注入项目 Agent');
  await agent.getByText(backend + ' · 全部接口', { exact: true }).waitFor();
  await agent.getByRole('checkbox',{name:'接口',exact:true}).uncheck();
  await agent.getByText(path.join(root, 'checkout-web', 'AGENTS.md'), { exact: true }).waitFor();
  await button('确认写入', agent).click();
  await agent.waitFor({ state:'hidden' });
  await button('项目 Agent 与 MCP', card(frontend)).click();
  await button('连接 AI 客户端', agent).click();
  const setup = dlg('连接 AI 客户端');
  await setup.getByLabel('AI 客户端').selectOption('cursor');
  await setup.getByText(path.join(root, '.cursor', 'mcp.json'), { exact: true }).waitFor();
  await button('返回', setup).click();
  await button('取消', agent).click();
  await agent.waitFor({ state: 'hidden' });
  assert.match(await readFile(path.join(root, 'checkout-web', 'AGENTS.md'), 'utf8'), /商城后端/);
  await button('文档').click();
  await button('导入仓库文档').click();
  const feImport = dlg('导入仓库文档 · ' + frontend);
  await feImport.getByText('结算页交互', { exact: true }).waitFor();
  await button('导入所选（1）', feImport).click();
  await feImport.getByText(/新增 1 篇/).waitFor();
  await button('完成', feImport).click();
  await page.locator('.ws-split-side').getByText('结算页交互', { exact: true }).waitFor();
  await page.getByRole('button', { name: /切换工作空间/ }).click();
  await switchTo(group, true);
  await button('概览').click();
  await bind(backend, 'order-api');
  await button('接口共享').click();
  assert.equal(await sharing.getByLabel('只读使用方').inputValue(), ids.fe);
  await button('取消', sharing).click();
  await button('项目 Agent 与 MCP', card(backend)).click();
  await agent.getByText(path.join(root, 'order-api', 'AGENTS.md'), { exact: true }).waitFor();
  await button('取消', agent).click();
  await page.evaluate(() => document.querySelectorAll('.toast-dismiss').forEach(el => el.click()));
  await shot('group-overview');
  await win.evaluate(w => w.setContentSize(960, 610));
  await button('文档').click();
  await button('导入仓库文档').click();
  await button(backend, dlg('选择导入项目')).click();
  const beImport = dlg('导入仓库文档 · ' + backend);
  await beImport.getByText('订单状态设计', { exact: true }).waitFor();
  assert.equal(await beImport.getByText('结算页交互', { exact: true }).count(), 0);
  const apply = button('导入所选（1）', beImport);
  await button('关闭', beImport).last().focus();
  await page.keyboard.press('Tab');
  assert.equal(await apply.evaluate(el => el.matches(':focus-visible')), true);
  await shot('group-import-compact');
  await apply.click();
  await button('完成', beImport).click();
  await page.locator('.ws-split-side').getByText('订单状态设计', { exact: true }).waitFor();
  await shot('group-documents-compact');
  await button(frontend, page.getByRole('group', { name: '按子项目筛选' })).click();
  await button('导入仓库文档').click();
  await feImport.getByText('已同步', { exact: true }).waitFor();
  await button('关闭', feImport).last().click();
  const memberships = await page.evaluate(async ([fe, be]) => Promise.all([fe, be].map(async projectId =>
    (await window.reiPanel.projectContent.listDocuments({ projectId, limit: 20 })).value.items.map(d => d.title))), [ids.fe, ids.be]);
  assert.deepEqual(memberships, [['结算页交互'], ['订单状态设计']]);
  await page.getByRole('button', { name: /切换工作空间/ }).click();
  await switchTo(frontend, false);
  await button('概览').click();
  await shot('project-overview-compact');
  const secondGroup = await page.evaluate(async ids => {
    const res = await window.reiPanel.projectGroups.create({ id: crypto.randomUUID(), name: '前端工具组',
      projectIds: [ids.fe], primaryProjectId: ids.fe, hiddenTabs: [] });
    if (!res.ok) throw Error(res.error.message);
    return res.value.id;
  }, ids);
  const chooseGroup = page.getByLabel('选择接口共享项目组');
  await chooseGroup.selectOption(secondGroup);
  await sharing.getByText(/前端工具组 · 使用方/).waitFor();
  await button('取消', sharing).click();
  await chooseGroup.selectOption(ids.group);
  assert.equal(await sharing.getByLabel('只读使用方').inputValue(), ids.fe);
  await button('取消', sharing).click();
  assert.deepEqual(errors, []);
  console.log('Passed single and group Agent/MCP, sharing and scoped document import.');
} finally {
  await app?.close();
  await rm(root, { recursive: true, force: true });
}
