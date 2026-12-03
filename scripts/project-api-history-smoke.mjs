import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { _electron } from 'playwright-core';

const profile = await mkdtemp(path.join(tmpdir(), 'rei-api-history-'));
const shots = path.resolve(process.env.REI_TEST_SCREENSHOTS ?? 'docs/plans/assets/project-knowledge-history');
const id = randomUUID();
let app, page, projectId, client;

async function launch() {
  app = await _electron.launch({
    executablePath: path.resolve('out/Rei 工作台-darwin-' + process.arch + '/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args: ['--core-user-data=' + profile, '--use-mock-keychain'],
  });
  page = await app.firstWindow();
  await (await app.browserWindow(page)).evaluate(w => w.setContentSize(1280, 840));
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  page.setDefaultTimeout(10000);
}
async function quit() {
  if (!app) return;
  const close = app.waitForEvent('close');
  await app.evaluate(({ app }) => app.quit()).catch(() => {});
  await close;
  app = undefined;
}
async function tool(name, args) {
  const result = await client.callTool({ name, arguments: args });
  assert.ok(!result.isError, result.content[0]?.text);
  return JSON.parse(result.content[0].text);
}
const list = () => page.evaluate(([project, id]) => window.reiPanel.httpForProject(project).listApiVersions(id), [projectId, id]);

try {
  await mkdir(shots, { recursive: true });
  await writeFile(path.join(profile, 'navigation.json'), JSON.stringify(['projects', 'http']));
  await launch();
  await app.evaluate(({ clipboard }) => { clipboard.writeText = text => { globalThis.testProjectConfig = text; }; });
  projectId = await page.evaluate(async id => {
    const project = await window.reiPanel.projects.create({ id: crypto.randomUUID(), name: '订单服务', category: 'software' });
    if (!project.ok) throw Error(project.error.message);
    const projectId = project.value.id;
    await window.reiPanel.httpForProject(projectId).save({
      id, name: '查询订单', request: { method: 'GET', url: 'https://private.invalid/orders?token=privateQuery#privateFragment',
        body: '', headers: [['x-test', 'privateHeader']] },
    });
    await window.reiPanel.projectAgent.enable(projectId);
    await window.reiPanel.projectAgent.copyConfig(projectId);
    return projectId;
  }, id);
  const config = await app.evaluate(() => Object.values(JSON.parse(globalThis.testProjectConfig).mcpServers)[0]);
  client = new Client({ name: 'api-history-acceptance', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(config.url), { requestInit: { headers: config.headers } }));
  const old = await tool('get_project_api', { id });
  const updated = { id, method: 'GET', name: '查询订单', folderPath: ['订单管理'], path: '/v2/orders',
    purpose: '按游标查询订单列表', constraints: ['同一时间创建的订单按编号排序。'] };
  const revision = await tool('save_project_api', { ...updated, expectedRevision: old.revision });
  assert.deepEqual((await list()).items.map(i => i.source), ['mcp', 'desktop']);

  await page.getByRole('button', { name: '接口', exact: true }).click();
  await page.getByRole('combobox', { name: '接口所属项目' }).selectOption(projectId);
  const tree = page.locator('main.http-page:visible');
  await tree.getByLabel('搜索已保存请求').fill('查询订单');
  await tree.getByRole('button', { name: /GET 查询订单/ }).click();
  const knowledge = page.getByRole('dialog', { name: '接口知识' });
  if (!await knowledge.isVisible()) await tree.getByRole('button', { name: '接口知识', exact: true }).click();
  await knowledge.getByRole('button', { name: '版本历史' }).click();
  const history = page.getByRole('dialog', { name: '接口版本历史' });
  const picker = history.getByRole('combobox', { name: '历史版本' });
  await history.getByText('当前 v2 → 选定 v1').waitFor();
  assert.equal(await picker.inputValue(), '1');
  const diff = history.getByRole('table', { name: '行内代码对比' });
  await diff.waitFor();
  assert.match(await diff.innerText(), /\/v2\/orders/);
  assert.doesNotMatch(await history.innerText(), /private/i);
  await picker.focus();
  await page.screenshot({ path: path.join(shots, 'api-history.png'), animations: 'disabled' });
  await (await app.browserWindow(page)).evaluate(w => w.setContentSize(960, 620));
  await page.waitForFunction(() => window.innerWidth === 960);
  const footerVisible = await history.getByRole('button', { name: '恢复此版本' }).evaluate(button => {
    const bounds = button.getBoundingClientRect();
    return bounds.bottom <= window.innerHeight && bounds.right <= window.innerWidth;
  });
  assert.equal(footerVisible, true);
  await page.screenshot({ path: path.join(shots, 'api-history-compact.png'), animations: 'disabled' });

  await tool('save_project_api', { ...updated, purpose: '按游标查询当前账户的订单', expectedRevision: revision.revision });
  const restore = history.getByRole('button', { name: '恢复此版本' });
  await restore.click();
  await history.getByText(/接口已更新/).waitFor();
  assert.equal((await list()).currentVersion, 3);
  await history.getByRole('button', { name: '刷新版本' }).click();
  await history.getByText('当前 v3 → 选定 v2').waitFor();
  await picker.selectOption('1');
  await history.getByText('当前 v3 → 选定 v1').waitFor();
  await restore.click();
  await history.getByText('当前 v4 → 选定 v3').waitFor();
  assert.equal((await tool('get_project_api', { id })).path, '/orders');
  const rows = await list();
  assert.deepEqual(rows.items.map(i => [i.version, i.source, i.restoredFrom]), [
    [4, 'restore', 1], [3, 'mcp', null], [2, 'mcp', null], [1, 'desktop', null],
  ]);
  assert.ok(rows.items.every(i => Number.isFinite(Date.parse(i.createdAt))));
  assert.doesNotMatch(JSON.stringify(rows), /private/i);
  const raw = await page.evaluate(async ([project, id]) => (await window.reiPanel.httpForProject(project).list()).find(e => e.id === id), [projectId, id]);
  assert.equal(raw.request.url, 'https://private.invalid/orders?token=privateQuery#privateFragment');
  assert.deepEqual(raw.request.headers, [['x-test', 'privateHeader']]);

  await client.close();
  client = undefined;
  await quit();
  await launch();
  assert.deepEqual(await list(), rows);
  await page.evaluate(async ([project, id]) => {
    const api = window.reiPanel.httpForProject(project);
    const folder = (await api.listFolders())[0];
    await api.moveRequest(id, folder.id);
    await api.updateFolder(folder.id, { name: '交易管理' });
  }, [projectId, id]);
  const moved = await list();
  assert.equal(moved.currentVersion, 6);
  assert.deepEqual(moved.current.folderPath, ['交易管理']);
  assert.deepEqual(moved.items.slice(0, 2).map(item => item.source), ['desktop', 'desktop']);
  console.log('API history verified in packaged desktop and MCP: saved versions, comparison, stale restore rejection, successful restore, restart and private request preservation.', shots);
} finally {
  await client?.close().catch(() => {});
  await quit();
  await rm(profile, { recursive: true, force: true });
}
