import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { _electron } from 'playwright-core';

const profile = await mkdtemp(path.join(tmpdir(), 'rei-doc-history-'));
const shots = path.resolve(process.env.REI_TEST_SCREENSHOTS ?? 'docs/plans/assets/project-document-history');
const executablePath = path.resolve('out/Rei 工作台-darwin-' + process.arch + '/Rei 工作台.app/Contents/MacOS/reiPanel');
let app, page, client;
const failures = [];
const button = name => page.getByRole('button', { name, exact: true });
async function launch() {
  app = await _electron.launch({ executablePath, args: ['--core-user-data=' + profile, '--use-mock-keychain'] });
  page = await app.firstWindow(); page.setDefaultTimeout(10000);
  page.on('pageerror', error => failures.push(error.message));
  await (await app.browserWindow(page)).evaluate(w => w.setContentSize(1300, 850));
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
}
async function quit() {
  if (!app) return;
  const closed = app.waitForEvent('close');
  await app.evaluate(({ app }) => app.quit()).catch(() => {});
  await closed; app = undefined;
}
try {
  await mkdir(shots, { recursive: true });
  await writeFile(path.join(profile, 'navigation.json'), JSON.stringify(['projects']));
  await launch();
  const scope = await page.evaluate(async () => {
    const api = window.reiPanel, projectId = crypto.randomUUID(), id = crypto.randomUUID();
    const project = await api.projects.create({ id: projectId, name: '支付工作台', category: 'software' });
    if (!project.ok) throw Error(project.error.code);
    const doc = await api.projectContent.createDocument({ projectId, id, title: '退款审核设计', category: 'design', module: '支付',
      markdown: '# 退款审核\n\n退款申请提交后进入人工审核。' });
    if (!doc.ok) throw Error(doc.error.code);
    return { projectId, id };
  });
  await app.evaluate(({ clipboard }) => { clipboard.writeText = text => { globalThis.fixtureProjectConfig = text; }; });
  await page.evaluate(async id => {
    await window.reiPanel.projectAgent.enable(id); await window.reiPanel.projectAgent.copyConfig(id);
  }, scope.projectId);
  const config = await app.evaluate(() => Object.values(JSON.parse(globalThis.fixtureProjectConfig).mcpServers)[0]);
  client = new Client({ name: 'document-history-acceptance', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL(config.url), { requestInit: { headers: config.headers } }));
  const aiText = '# 退款审核\n\n小额退款自动通过，大额退款由财务复核。\n\n审核结果写入订单时间线。';
  const save = async (revision, markdown) => {
    const r = await client.callTool({ name: 'save_document', arguments: { id: scope.id, expectedRevision: revision, title: '退款审核设计', category: 'design', module: '支付', markdown } });
    assert.equal(Boolean(r.isError), false, r.content[0].text);
    return JSON.parse(r.content[0].text).revision;
  };
  assert.equal(await save(1, aiText), 2);
  await button('项目').click();
  await page.getByRole('button', { name: /支付工作台/ }).click();
  await page.getByRole('tab', { name: '文档' }).click();
  await page.getByRole('region', { name: /^文档/ }).getByRole('button', { name: /退款审核设计/ }).click();
  await button('文档属性').click();
  const properties=page.getByRole('dialog',{name:'文档属性'});
  const module = properties.getByLabel('所属模块', { exact: true });
  await module.fill('账务'); await module.press('Enter');
  await properties.waitFor({state:'hidden'});
  await button('版本历史').click();
  const dialog = page.getByRole('dialog', { name: '文档版本历史' }), selected = dialog.getByRole('combobox', { name: '历史版本' });
  await dialog.getByText('当前 v3 → 所选 v2').waitFor();
  assert.match(await selected.inputValue(), /^2$/);
  assert.deepEqual((await selected.locator('option').allTextContents()).map(s => s.split(' · ').slice(0, 2).join(' ')),
    ['v3 工作台', 'v2 项目 MCP', 'v1 工作台']);
  await save(3, '# 退款审核\n\n退款申请统一进入财务审核。');
  await button('恢复为新版本').click();
  await button('刷新版本').waitFor();
  assert.equal(await button('恢复为新版本').isEnabled(), false);
  await button('刷新版本').click();
  await dialog.getByText('当前 v4 → 所选 v3').waitFor();
  await selected.selectOption('2');
  await dialog.getByText('当前 v4 → 所选 v2').waitFor();
  await dialog.locator('.git-diff-scroll').getByText(/小额退款/).first().waitFor();
  await selected.focus(); await page.keyboard.press('Tab'); await page.keyboard.press('Shift+Tab');
  assert.equal(await selected.evaluate(el => el === document.activeElement && parseFloat(getComputedStyle(el).outlineWidth) >= 2), true);
  await page.screenshot({ path: path.join(shots, 'version-history.png'), animations: 'disabled' });
  const original = await dialog.boundingBox();
  await (await app.browserWindow(page)).evaluate(w => w.setContentSize(960, 660));
  await page.waitForFunction(width => document.querySelector('[role=dialog]').getBoundingClientRect().width < width, original.width);
  await page.screenshot({ path: path.join(shots, 'version-history-narrow.png'), animations: 'disabled' });
  const bounds = await dialog.boundingBox(), viewport = await page.evaluate(() => [innerWidth, innerHeight]);
  assert.ok(bounds.x >= 0 && bounds.y >= 0 && bounds.x + bounds.width <= viewport[0] + 1 && bounds.y + bounds.height <= viewport[1] + 1);
  const footer = await button('恢复为新版本').boundingBox();
  assert.ok(footer.y >= bounds.y && footer.y + footer.height <= bounds.y + bounds.height, 'restore is visible without scrolling');
  await button('恢复为新版本').click();
  await dialog.waitFor({state:'hidden'});
  await button('文档属性').click();
  await properties.getByText(/更新于.*v5/).waitFor();
  await client.close(); client = undefined;
  await quit(); await launch();
  const result = await page.evaluate(async scope => {
    const api = window.reiPanel.projectContent;
    return [await api.getDocument(scope), await api.listDocumentVersions(scope), await api.getDocumentVersion({ ...scope, revision: 4 })];
  }, scope);
  assert.equal(result[0].value.markdown, aiText); assert.equal(result[0].value.module, '支付');
  assert.deepEqual(result[1].value.items.map(v => [v.revision, v.source, v.restoredFrom]),
    [[5,'workbench',2],[4,'mcp',null],[3,'workbench',null],[2,'mcp',null],[1,'workbench',null]]);
  assert.match(result[2].value.markdown, /统一进入/);
  assert.deepEqual(failures, []);
  console.log('Packaged document history passed: UI and MCP attribution, stale preview rejection, immutable restore and restart.');
} finally {
  await client?.close().catch(() => {});
  await quit();
  await rm(profile, { recursive: true, force: true });
}
