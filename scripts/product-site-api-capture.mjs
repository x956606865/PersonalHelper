import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { _electron } from 'playwright-core';

const output = path.resolve('.cache/product-site-capture');
const profile = await mkdtemp(path.join(tmpdir(), 'rei-site-orders-'));
const server = createServer((_req, res) => {
  res.writeHead(200, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ orders: [
    { id: 'ORD-1042', status: 'ready', total: 128 },
    { id: 'ORD-1041', status: 'ready', total: 96 },
  ], nextCursor: 'ORD-1041' }));
});
const client = new Client({ name: 'rei-site-demo', version: '1' });
let app;
try {
  await mkdir(output, { recursive: true });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  await writeFile(path.join(profile, 'navigation.json'), JSON.stringify(['projects', 'http']));
  app = await _electron.launch({
    executablePath: path.resolve('out/Rei 工作台-darwin-' + process.arch + '/Rei 工作台.app/Contents/MacOS/reiPanel'),
    args: ['--core-user-data=' + profile, '--use-mock-keychain'],
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  await (await app.browserWindow(page)).evaluate(w => w.setContentSize(1280, 815));
  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  await app.evaluate(({ clipboard }) => { clipboard.writeText = text => { globalThis.siteDemoConfig = text; }; });
  const projectId = await page.evaluate(async () => {
    const project = await window.reiPanel.projects.create({ id: crypto.randomUUID(), name: '订单中心', category: 'software' });
    if (!project.ok) throw Error(project.error.message);
    await window.reiPanel.projectAgent.enable(project.value.id);
    await window.reiPanel.projectAgent.copyConfig(project.value.id);
    return project.value.id;
  });
  const config = await app.evaluate(() => Object.values(JSON.parse(globalThis.siteDemoConfig).mcpServers)[0]);
  await client.connect(new StreamableHTTPClientTransport(new URL(config.url), { requestInit: { headers: config.headers } }));
  const tools = (await client.listTools()).tools;
  async function save(name, args) {
    const shared = tools.find(tool => tool.name === name).inputSchema.properties.projectId;
    const result = await client.callTool({ name, arguments: shared ? { projectId, ...args } : args });
    assert.ok(!result.isError, result.content[0].text);
  }
  const docs = [
    ['api_change', '订单列表改用游标分页', '客户端从 nextCursor 获取下一页，返回空值时结束。'],
    ['bugfix', '修复同秒订单跨页重复', '使用创建时间和订单编号共同排序，保证翻页顺序稳定。'],
  ].map(([category, title, markdown]) => ({ id: randomUUID(), category, title, markdown, module: '订单', expectedRevision: 0 }));
  for (const doc of docs) await save('save_document', doc);
  for (const [name, method, route] of [
    ['查询订单列表', 'GET', '/v2/orders'], ['创建订单', 'POST', '/v2/orders'], ['查看订单详情', 'GET', '/v2/orders/{id}'],
  ]) {
    await save('save_project_api', { id: randomUUID(), name, method, path: route, purpose: name, folderPath: ['交易', '订单'],
      ...(name === '查询订单列表' ? { purpose: '按游标分页查询订单，可按履约状态筛选。',
        constraints: ['默认每页 20 条。', '同一秒创建的订单按编号倒序排列。'],
        examples: ['GET /v2/orders?status=ready&limit=20'], documentIds: docs.map(doc => doc.id) } : {}) });
  }
  await page.getByRole('button', { name: '接口', exact: true }).click();
  await page.getByRole('combobox', { name: '接口所属项目' }).selectOption(projectId);
  const main = page.locator('main.http-page:visible');
  for (const name of ['交易', '订单']) {
    const folder = main.getByRole('button', { name, exact: true });
    await folder.waitFor();
    if (await folder.getAttribute('aria-expanded') === 'false') await folder.click();
  }
  await main.getByTitle('查询订单列表', { exact: true }).click();
  const knowledge = page.getByRole('dialog', { name: '接口知识' });
  if (!await knowledge.isVisible()) await main.getByRole('button', { name: '接口知识', exact: true }).click();
  await knowledge.getByText(docs[1].title, { exact: true }).waitFor();
  await page.mouse.move(4, 5);
  await knowledge.screenshot({ path: path.join(output, 'api-notes.png'), animations: 'disabled' });
  await knowledge.getByRole('button', { name: '关闭', exact: true }).click();
  await main.getByLabel('请求 URL').fill('http://127.0.0.1:' + server.address().port + '/v2/orders?status=ready&limit=20');
  await main.getByRole('button', { name: '发送', exact: true }).click();
  await main.getByText('200 OK', { exact: true }).waitFor();
  await main.getByLabel('格式化 JSON', { exact: true }).getByText(/ORD-1042/).waitFor();
  await page.mouse.move(4, 5);
  await main.screenshot({ path: path.join(output, 'api-workspace.png'), animations: 'disabled' });
  console.log(output);
} finally {
  await client.close();
  await app?.close();
  server.closeAllConnections();
  server.close();
  await rm(profile, { recursive: true, force: true });
}
