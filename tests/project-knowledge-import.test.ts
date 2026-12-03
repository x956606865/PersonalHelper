import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { type TestContext } from 'node:test';
import { knowledgeSourcePathSchema, type KnowledgeImportRow } from '../src/contracts/project-knowledge-import';
import { taskIdSchema, type Result } from '../src/contracts/result';
import { TaskStore } from '../src/core/task-store';
import { knowledgeDocumentId, ProjectKnowledgeImporter } from '../src/main/project-knowledge-import';

const projectId = 'dca350b2-5d62-4796-bea2-36ce3f6b6491';
function take<T>(result: Result<T>) {
  if (!result.ok) throw new Error(result.error.message);
  return result.value;
}
const select = ({path, token}: KnowledgeImportRow) => ({path, token});
async function fixture(t: TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), 'rei-knowledge-import-'));
  const repo = path.join(root, 'project');
  const store = new TaskStore({ databasePath: path.join(root, 'workspace.sqlite') });
  take(store.createProject({ id: projectId, name: '订单服务' }));
  const content = store.projectContent;
  const importer = new ProjectKnowledgeImporter(path.join(root, 'import.sqlite'), async (operation, input) => {
    switch (operation) {
      case 'projectContent.getDocument': return content.getDocument(input);
      case 'projectContent.createDocument': return content.createDocument(input);
      case 'projectContent.updateDocument': return content.updateDocument(input);
    }
  });
  t.after(async () => { importer.close(); store.close(); await rm(root, { recursive: true, force: true }); });
  const put = async (p: string, value: string | Buffer) => {
    const file = path.join(repo, p);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, value);
  };
  const scan = async () => (await importer.preview(projectId, repo)).rows;
  return { root, repo, content, importer, put, scan };
}

test('Markdown import preserves source, selected paths, metadata, and independent workbench edits across restarts', async t => {
  const { repo, content, importer, put, scan } = await fixture(t);
  const file = 'ai-wiki/fix/orders.md';
  const before = '# 订单结算\r\n\r\n原文  \r\n';
  await put(file, before);
  await put('docs/diagram/orders.md', '# 订单结算\n\n图例');
  await put('tests/ignore.md', '# Ignore');
  await put('doc/data.png', 'ignore');
  await put('aiwiki/invalid.md', Buffer.from([0xff]));
  await symlink(path.join(repo, 'tests'), path.join(repo, 'docs', 'external'));
  const rows = await scan();
  assert.equal(rows.length, 3);
  assert.equal(rows.find(row => row.path === 'aiwiki/invalid.md')?.status, 'unavailable');
  const row = rows.find(row => row.path === file)!;
  assert.equal(row.status, 'new');
  assert.equal(row.category, 'bugfix');
  assert.equal(row.title, '订单结算');
  assert.ok(taskIdSchema.safeParse(row.id).success);
  assert.notEqual(row.id, rows.find(r => r.path === 'docs/diagram/orders.md')?.id);
  const chosen = { ...select(row), module: '订单', category: 'bugfix' };
  assert.deepEqual(await importer.apply(projectId, repo, [chosen]), { created: 1, updated: 0, skipped: 0, errors: [] });
  assert.equal(take(content.getDocument({id: row.id, projectId})).markdown, before);
  assert.equal(await readFile(path.join(repo, file), 'utf8'), before);
  assert.equal((await importer.apply(projectId, repo, [chosen])).skipped, 1);
  importer.close();
  const versionTwo = '# 订单结算（更新）\n\n新说明';
  await put(file, versionTwo);
  const update = (await scan()).find(r => r.path === file)!;
  assert.equal(update.status, 'update');
  assert.equal(update.module, '订单');
  assert.equal((await importer.apply(projectId, repo, [select(update)])).updated, 1);
  const doc = take(content.getDocument({id: row.id, projectId}));
  assert.equal(doc.revision, 2);
  assert.equal(doc.title, '订单结算（更新）');
  take(content.updateDocument({id: doc.id, projectId, expectedRevision: 2, changes: {markdown: '工作台草稿'}}));
  const conflict = (await scan()).find(r => r.path === file)!;
  assert.equal(conflict.status, 'conflict');
  assert.equal((await importer.apply(projectId, repo, [select(conflict)])).errors.length, 1);
  assert.equal(take(content.getDocument({id: row.id, projectId})).markdown, '工作台草稿');
});

test('stale files do not prevent independent selected imports; dual writes converge on the source ID', async t => {
  const { repo, content, importer, put, scan } = await fixture(t);
  await put('Docs/a.MD', 'first');
  await put('doc/b.markdown', 'second');
  const rows = await scan();
  await put('Docs/a.MD', 'changed');
  const result = await importer.apply(projectId, repo, rows.map(select));
  assert.equal(result.created, 1);
  assert.deepEqual(result.errors.map(item => item.path), ['Docs/a.MD']);
  const source = 'Docs/a.MD';
  const id = knowledgeDocumentId(projectId, source);
  take(content.createDocument({projectId, id, title: 'MCP 标题', markdown: 'changed', module: '模块'}));
  assert.equal((await scan()).find(r => r.path === source)?.status, 'unchanged');
  await put(source, 'again');
  const candidate = (await scan()).find(r => r.path === source)!;
  assert.equal(candidate.status, 'update');
  assert.equal(candidate.title, 'MCP 标题');
  assert.equal((await importer.apply(projectId, repo, [select(candidate)])).updated, 1);
  for (const unsafe of ['/docs/a.md', 'docs/../b.md', 'doc/c\\foo.md', 'docs/.hidden/a.md', 'src/doc.md']) {
    assert.equal(knowledgeSourcePathSchema.safeParse(unsafe).success, false);
  }
  const other = 'bda350b2-5d62-4796-bea2-36ce3f6b6492';
  assert.notEqual(id, knowledgeDocumentId(other, source));
});

test('MCP dual-write baselines allow a later repository-only change without an intervening scan', async t => {
  const { repo, content, importer, put, scan } = await fixture(t);
  const source = 'aiwiki/feature/checkout.md';
  const id = knowledgeDocumentId(projectId, source);
  await put(source, '第一版');
  await importer.apply(projectId, repo, (await scan()).map(select));
  await put(source, '# 内容\r\n第二版');
  take(content.updateDocument({projectId, id, expectedRevision: 1, changes: {markdown: '# 内容\n第二版'}}));
  await importer.recordMirror(projectId, repo, source, '# 内容\n第二版');
  await put(source, '第三版');
  const [updated] = await scan();
  assert.equal(updated?.status, 'update');
  take(content.updateDocument({projectId, id, expectedRevision: 2, changes: {markdown: '工作台中的草稿'}}));
  await importer.recordMirror(projectId, repo, source, '工作台中的草稿');
  assert.equal((await scan())[0]?.status, 'conflict');
  await rm(path.join(repo, source));
  await importer.recordMirror(projectId, repo, source, '文件已移除');
});
