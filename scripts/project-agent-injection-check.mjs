import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import electron from 'electron';
import { _electron } from 'playwright-core';

/** Run on the project details page with a newly bound, disposable directory. */
export async function verifyAgentFileDialog(page, { directory, projectId, connection, shots, setWindowSize }) {
  const file = path.join(directory, 'AGENTS.md');
  await assert.rejects(access(file), { code: 'ENOENT' });
  const open = async () => {
    await page.getByRole('button', { name: '注入项目 Agent', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '注入项目 Agent', exact: true });
    await dialog.getByRole('region', { name: '代码差异 AGENTS.md' }).waitFor();
    return dialog;
  };
  const cancel = async dialog => {
    await dialog.getByRole('button', { name: '取消', exact: true }).click();
    await dialog.waitFor({ state: 'hidden' });
  };
  let dialog = await open();
  assert.match(await dialog.locator('.git-diff-scroll').innerText(), /search_documents/);
  await cancel(dialog);
  await assert.rejects(access(file), { code: 'ENOENT' });

  dialog = await open();
  await dialog.getByRole('button', { name: '启用项目 MCP' }).click();
  await dialog.getByRole('button', { name: '复制 MCP 配置' }).click();
  await page.getByText('已复制项目 MCP 配置', { exact: true }).waitFor();
  await dialog.getByRole('button', { name: '停用', exact: true }).click();
  await dialog.getByRole('button', { name: '启用项目 MCP' }).waitFor();
  await dialog.getByRole('button', { name: '确认写入' }).click();
  await dialog.waitFor({ state: 'hidden' });
  const created = await readFile(file, 'utf8');
  assert.ok(created.includes('save_document'));
  assert.ok(!created.includes('rei-database'));
  const original = '# 仓库约定\n\n提交前运行项目测试。\n';
  await writeFile(file, original);
  dialog = await open();
  await dialog.getByRole('combobox', { name: '注入内容' }).selectOption('database');
  if (connection) await dialog.getByRole('combobox', { name: '本项目数据库连接' }).selectOption(connection.id);
  await dialog.locator('.git-diff-row.is-add').filter({ hasText: connection ? connection.id : 'list_connections' }).first().waitFor();
  assert.equal(await readFile(file, 'utf8'), original);
  if (shots) {
    await page.waitForFunction(() => !document.querySelector('.toast'));
    await page.screenshot({ path: path.join(shots, 'agent-injection.png') });
    if (connection) {
      const dbLine = dialog.locator('.git-diff-row.is-add').filter({ hasText: connection.id }).first();
      await dbLine.scrollIntoViewIfNeeded();
      await page.screenshot({ path: path.join(shots, 'agent-injection-database.png') });
      await dialog.locator('.git-diff-scroll').evaluate(el => { el.scrollTop = 0; });
    }
    if (setWindowSize) {
      await setWindowSize(960, 600);
      const confirm = dialog.getByRole('button', { name: '确认写入' });
      await dialog.getByRole('button', { name: '取消' }).focus();
      await page.keyboard.press('Tab');
      assert.ok(await confirm.evaluate(el => document.activeElement === el));
      const box = await confirm.boundingBox();
      assert.ok(box && box.y >= 0 && box.y + box.height <= 600);
      await page.screenshot({ path: path.join(shots, 'agent-injection-narrow.png') });
      await setWindowSize(1280, 820);
    }
  }

  const edited = original + '\n## 他人补充\n使用项目内的测试数据。\n';
  await writeFile(file, edited);
  const confirm = dialog.getByRole('button', { name: '确认写入', exact: true });
  await confirm.click();
  await dialog.getByRole('alert').filter({ hasText: '刷新差异' }).waitFor();
  assert.equal(await readFile(file, 'utf8'), edited);
  await dialog.locator('.git-diff-row').filter({ hasText: '使用项目内的测试数据。' }).first().waitFor();
  await confirm.click();
  await dialog.waitFor({ state: 'hidden' });
  const saved = await readFile(file, 'utf8');
  assert.ok(saved.startsWith(edited));
  assert.ok(saved.includes(projectId));
  assert.ok(saved.includes('rei-database'));
  if (connection) assert.ok(saved.includes(connection.id));
  assert.equal(saved.split('reipanel:project-agent:start').length, 2);

  dialog = await open();
  await dialog.getByRole('combobox', { name: '注入内容' }).selectOption('database');
  if (connection) await dialog.getByRole('combobox', { name: '本项目数据库连接' }).selectOption(connection.id);
  await dialog.getByText('当前项目规则已是最新。').waitFor();
  assert.ok(await confirm.isDisabled());
  if (shots) {
    await page.waitForFunction(() => !document.querySelector('.toast'));
    await page.screenshot({ path: path.join(shots, 'agent-injection-written.png') });
  }
  await cancel(dialog);
}

async function main() {
  const parent = await mkdtemp(path.join(tmpdir(), 'rei-agent-file-'));
  const directory = path.join(parent, '订单服务');
  const profile = path.join(parent, 'profile');
  const shots = path.resolve('docs/plans/assets/project-knowledge-mcp');
  const packaged = process.argv.includes('--packaged');
  let app;
  try {
    await Promise.all([directory, profile, shots].map(folder => mkdir(folder, { recursive: true })));
    await writeFile(path.join(profile, 'navigation.json'), JSON.stringify(['projects']));
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    app = await _electron.launch({
      executablePath: packaged ? path.resolve('out/Rei 工作台-darwin-' + process.arch + '/Rei 工作台.app/Contents/MacOS/reiPanel') : electron,
      args: [...(packaged ? [] : ['.']), '--core-user-data=' + profile, '--use-mock-keychain'], env,
    });
    const page = await app.firstWindow();
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const win = await app.browserWindow(page);
    const setWindowSize = (width, height) => win.evaluate((w, [x, y]) => w.setContentSize(x, y), [width, height]);
    await setWindowSize(1280, 820);
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
    await app.evaluate(({ clipboard, dialog }, directory) => {
      let clipboardText = '';
      clipboard.writeText = value => { clipboardText = value; };
      clipboard.readText = () => clipboardText;
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] });
    }, directory);
    const { projectId, connection } = await page.evaluate(async () => {
      const api = window.reiPanel;
      const take = result => { if (!result.ok) throw Error(JSON.stringify(result.error)); return result.value; };
      const project = take(await api.projects.create({ id: crypto.randomUUID(), name: '订单服务', category: 'study' }));
      const selection = take(await api.projectDirectory.choose({ projectId: project.id }));
      take(await api.projectDirectory.set({ id: project.id, expectedRevision: project.revision, selectionId: selection.selectionId }));
      const connection = { id: crypto.randomUUID(), name: '订单 QA' };
      await api.database.request({ kind: 'save', profile: { ...connection, projectId: project.id, host: 'localhost', port: 5432,
        database: 'orders', user: 'tester', tls: false } });
      return { projectId: project.id, connection };
    });
    await page.locator('.rail').getByRole('button', { name: '项目', exact: true }).click();
    await page.locator('.project-card-head').filter({ hasText: '订单服务' }).click();
    await verifyAgentFileDialog(page, { directory, projectId, connection, shots, setWindowSize });
    const validClientConfig = await app.evaluate(({ clipboard }, projectId) => {
      const server = JSON.parse(clipboard.readText()).mcpServers['rei-project-' + projectId.replaceAll('-', '').slice(0, 12)];
      return server?.type === 'http' && server.url.startsWith('http://127.0.0.1:') && server.headers.Authorization.startsWith('Bearer ');
    }, projectId);
    assert.ok(validClientConfig);
    assert.deepEqual(errors, []);
    console.log('PASS project AGENTS.md injection, MCP controls, scope selection, stale preview and narrow/wide layouts:', shots);
  } finally {
    await app?.close();
    await rm(parent, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
