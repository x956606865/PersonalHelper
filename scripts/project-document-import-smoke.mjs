import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron } from 'playwright-core';

const root = await mkdtemp(path.join(tmpdir(), 'rei-import-'));
const profile = path.join(root, 'profile'), repo = path.join(root, 'workspace');
const shots = path.resolve(process.env.REI_TEST_SCREENSHOTS ?? 'docs/plans/assets/project-document-import');
const sourceFiles = {
  'ai-wiki/INDEX.md': '# 支付知识目录\n\n- [结算逻辑](../docs/design/settlement.md)\n',
  'aiwiki/fix/refund.md': '# 重复退款复盘\n\n退款请求重复到达时，按交易号进行幂等检查。\n',
  'doc/requirements/invoice.markdown': '# 发票抬头校验\n\n提交电子发票前校验统一社会信用代码。\n',
  'docs/design/settlement.md': '# 分账结算设计\n\n私有正文标记 E2E_PRIVATE_SETTLEMENT_MARKER\n',
};
const changes = Object.entries(sourceFiles);
const prompts = [];
let resumeBatch;
const heldBatch = new Promise(resolve => { resumeBatch = resolve; });
let notifyBatchStarted;
const batchStarted = new Promise(resolve => { notifyBatchStarted = resolve; });
const server = createServer(async (req, res) => {
  if (req.url === '/v1/models') {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ data: [{ id: 'local-chat', object: 'model' }] })); return;
  }
  if (req.url !== '/v1/chat/completions') { res.writeHead(404).end(); return; }
  let raw = ''; for await (const part of req) raw += part;
  const request = JSON.parse(raw);
  prompts.push(request);
  const rows = JSON.parse(request.messages.findLast(message => message.role === 'user').content);
  if (prompts.length === 3) { notifyBatchStarted(); await heldBatch; }
  const content = JSON.stringify(rows.map(({ index }) => ({ index, category: 'design', module: '结算引擎' })));
  if (!request.stream) {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }] })); return;
  }
  res.setHeader('Content-Type', 'text/event-stream');
  const event = (delta, reason) => 'data: ' + JSON.stringify({ id: 'chatcmpl-fixture', model: 'local-chat', object: 'chat.completion.chunk',
    created: 1, choices: [{ index: 0, delta, finish_reason: reason }] }) + '\n\n';
  res.end(event({ role: 'assistant', content }, null) + event({}, 'stop') + 'data: [DONE]\n\n');
});
let app;
try {
  await Promise.all([mkdir(profile), mkdir(shots, { recursive: true }), ...changes.map(async ([file, value]) => {
    const location = path.join(repo, file);
    await mkdir(path.dirname(location), { recursive: true }); await writeFile(location, value);
  })]);
  await writeFile(path.join(root, 'workspace', 'README.md'), '# 仓库说明');
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  await writeFile(path.join(profile, 'navigation.json'), JSON.stringify(['projects']));
  const packaged = !process.argv.includes('--dev');
  const executablePath = packaged ? path.resolve('out/Rei 工作台-darwin-' + process.arch + '/Rei 工作台.app/Contents/MacOS/reiPanel') : undefined;
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  if (!packaged) env.PLAYWRIGHT_BROWSERS_PATH ??= '0';
  app = await _electron.launch({ ...(executablePath && { executablePath }), args: [
    ...(!packaged ? ['.'] : []), '--core-user-data=' + profile, '--use-mock-keychain'], env });
  const page = await app.firstWindow();
  const failures = [];
  page.on('pageerror', e => failures.push(e.message));
  page.setDefaultTimeout(12000);
  const win = await app.browserWindow(page);
  await win.evaluate(w => w.setContentSize(1280, 820));
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await app.evaluate(({ dialog }, loc) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [loc] }); }, repo);
  const projectId = await page.evaluate(async baseUrl => {
    const api = window.reiPanel;
    const take = r => { if (!r.ok) throw Error(r.error.message); return r.value; };
    const project = take(await api.projects.create({ id: crypto.randomUUID(), name: '支付中台', category: 'software' }));
    const selection = take(await api.projectDirectory.choose({ projectId: project.id }));
    take(await api.projectDirectory.set({ id: project.id, expectedRevision: project.revision, selectionId: selection.selectionId }));
    await api.ai.request({ kind: 'saveProvider', baseUrl, key: 'test-import-local' });
    return project.id;
  }, 'http://127.0.0.1:' + server.address().port + '/v1');
  const button = name => page.getByRole('button', { name, exact: true });
  await button('项目').click();
  await page.getByRole('button', { name: /支付中台/ }).click();
  await page.getByRole('tab', { name: '文档' }).click();
  const open = () => button('导入仓库文档').click();
  const dialog = page.getByRole('dialog', { name: '导入仓库文档' });
  const input = name => dialog.getByRole('checkbox', { name, exact: true });
  await open(); await dialog.getByText('已选 4 / 4').waitFor();
  await input('全选可导入文档').uncheck();
  await input('docs/design/settlement.md').check();
  await button('AI 整理分类').click();
  await dialog.getByText('设计 · 结算引擎', { exact: true }).waitFor();
  assert.equal(prompts.length, 1);
  const prompt = JSON.stringify(prompts[0]);
  assert.ok(prompt.includes('docs/design/settlement.md') && prompt.includes('分账结算设计'));
  assert.ok(!prompt.includes('E2E_PRIVATE_SETTLEMENT_MARKER') && !prompt.includes('refund.md') && !prompt.includes(repo));
  await button('导入所选（1）').click();
  await dialog.getByText('新增 1 篇 · 更新 0 篇 · 跳过 0 篇').waitFor();
  await button('重新扫描').click();
  await dialog.getByText('已选 3 / 4').waitFor();
  assert.equal(await input('docs/design/settlement.md').isDisabled(), true);
  await button('导入所选（3）').click(); await button('完成').click();
  await open(); await dialog.getByText('已选 0 / 4').waitFor();
  assert.equal(await button('导入所选').isDisabled(), true);
  await button('关闭').click();

  const listDocs = () => page.evaluate(async projectId => (await window.reiPanel.projectContent.listDocuments({ projectId })).value.items, projectId);
  const imported = await listDocs();
  assert.equal(imported.length, 4);
  assert.equal(imported.find(d => d.title === '分账结算设计').module, '结算引擎');
  for (const [file, value] of changes) assert.equal(await readFile(path.join(repo, file), 'utf8'), value);
  const conflict = imported.find(d => d.title === '重复退款复盘');
  await page.evaluate(async doc => {
    const result = await window.reiPanel.projectContent.updateDocument({ id: doc.id, expectedRevision: doc.revision, changes: { markdown: '# 工作台编辑\n\n人工补充' } });
    if (!result.ok) throw Error(result.error.message);
  }, conflict);
  const modified = ['aiwiki/fix/refund.md', 'doc/requirements/invoice.markdown'];
  for (const file of modified) await writeFile(path.join(repo, file), sourceFiles[file] + '\n新增仓库修订。\n');
  await open(); await dialog.getByText('已选 1 / 4').waitFor();
  const conflictRow = input('aiwiki/fix/refund.md');
  assert.equal(await conflictRow.isDisabled(), true);
  assert.match(await conflictRow.locator('..').innerText(), /有冲突/);
  await dialog.getByLabel('筛选仓库文档').fill('invoice');
  assert.equal(await dialog.getByRole('listitem').count(), 1);
  await dialog.getByLabel('筛选仓库文档').fill('');
  const eligible = input('doc/requirements/invoice.markdown');
  await eligible.focus(); await page.keyboard.press('Tab'); await page.keyboard.press('Shift+Tab');
  assert.equal(await eligible.evaluate(el => el === document.activeElement && parseFloat(getComputedStyle(el).outlineWidth) >= 2), true);
  await page.screenshot({ path: path.join(shots, 'import-preview.png'), animations: 'disabled' });
  await win.evaluate(w => w.setContentSize(960, 620));
  await page.waitForFunction(() => innerWidth <= 960);
  await page.screenshot({ path: path.join(shots, 'import-preview-compact.png'), animations: 'disabled' });
  const rect = await button('导入所选（1）').boundingBox();
  assert.ok(rect && rect.y + rect.height < await page.evaluate(() => innerHeight));
  await button('导入所选（1）').click(); await dialog.getByText('新增 0 篇 · 更新 1 篇 · 跳过 0 篇').waitFor();
  await button('完成').click();
  const data = await page.evaluate(async id => (await window.reiPanel.projectContent.getDocument({ id })).value, conflict.id);
  assert.equal(data.markdown, '# 工作台编辑\n\n人工补充');
  for (const file of modified) assert.equal(await readFile(path.join(repo, file), 'utf8'), sourceFiles[file] + '\n新增仓库修订。\n');
  assert.equal((await listDocs()).length, 4);
  for (let n = 0; n < 17; n++) await writeFile(path.join(repo, 'doc', 'batch-' + n + '.md'), '# 批量资料 ' + n);
  await open(); await dialog.getByText('已选 17 / 21').waitFor();
  await button('AI 整理分类').click();
  await dialog.getByText('AI 已整理 8 / 17 篇，关闭后停止后续批次。').waitFor();
  await batchStarted;
  await button('关闭').click(); resumeBatch();
  // Wait for the in-flight request to finish, then reopen and confirm no following batch ran.
  await page.waitForFunction(async () => {
    try { return (await window.reiPanel.ai.request({ kind: 'testProvider' })).models.includes('local-chat'); }
    catch (error) { if (String(error).includes('正在处理另一项')) return false; throw error; }
  });
  await open(); await dialog.getByText('已选 17 / 21').waitFor(); await button('关闭').click();
  assert.equal(prompts.length, 3); assert.equal((await listDocs()).length, 4);
  assert.deepEqual(failures, []);
  console.log('Passed project Markdown import, metadata-only AI classification, repeat import, changed and conflicting sources. Screenshots:', shots);
} finally {
  resumeBatch();
  if (app) await app.close();
  server.closeAllConnections(); server.close();
  await rm(root, { recursive: true, force: true });
}
