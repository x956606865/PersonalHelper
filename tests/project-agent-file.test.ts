import assert from 'node:assert/strict';
import { chmod, lstat, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test, type TestContext } from 'node:test';
import { applyProjectAgentFile, previewProjectAgentFile, type ProjectAgentFileContext } from '../src/main/project-agent-file';

const projectId = '70bf4d17-640e-4d42-b77c-6929810f7610';
async function fixture(t: TestContext): Promise<ProjectAgentFileContext> {
  const directory = await mkdtemp(path.join(tmpdir(), 'reipanel-agent-file-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return { projectId, projectName: '订单服务', directory, includeDatabase: false };
}

test('preview is read-only and repeated confirmation leaves the same managed block', async t => {
  const context = await fixture(t);
  const first = await previewProjectAgentFile(context);
  assert.equal(first.exists, false);
  await assert.rejects(lstat(first.filePath), { code: 'ENOENT' });
  await applyProjectAgentFile(context, first.hash);
  assert.equal(await readFile(first.filePath, 'utf8'), first.after);
  assert.match(first.after, /rei-project-70bf4d17640e/);
  assert.doesNotMatch(first.after, /rei-database/);
  assert.match(first.after, /双写项目资料.*INDEX\.md.*工作台/);
  assert.match(first.after, /sourcePath.*get_document 和 save_document/);
  const second = await previewProjectAgentFile(context);
  assert.equal(second.exists, true);
  assert.equal(second.before, second.after);
  const prior = await stat(first.filePath);
  await applyProjectAgentFile(context, second.hash);
  assert.equal((await stat(first.filePath)).mtimeMs, prior.mtimeMs);
});

test('updates only managed instructions, preserving UTF-8 BOM, CRLF, permissions and surrounding notes', async t => {
  const context = await fixture(t);
  const filename = path.join(context.directory, 'AGENTS.md');
  const prefix = '\uFEFF# 编码规范\r\n\r\n优先复用已有模块。\r\n';
  await writeFile(filename, prefix);
  await chmod(filename, 0o640);
  await applyProjectAgentFile(context, (await previewProjectAgentFile(context)).hash);
  const suffix = '\r\n## 发布约定\r\n跑通测试。';
  await writeFile(filename, await readFile(filename, 'utf8') + suffix);
  const database = { ...context, includeDatabase: true, connections: [{ id: 'orders-dev', name: '开发环境', database: 'dev' }, { id: 'orders-qa', name: '测试环境', database: 'qa' }] };
  const preview = await previewProjectAgentFile(database);
  assert.ok(preview.after.startsWith(prefix));
  assert.ok(preview.after.endsWith(suffix));
  assert.doesNotMatch(preview.after, /(?<!\r)\n/);
  assert.equal(preview.after.split('reipanel:project-agent:start').length, 2);
  assert.ok(preview.after.includes(JSON.stringify({ projectId })));
  for (const { id, name, database: db } of database.connections) assert.ok(preview.after.includes(JSON.stringify({name, database:db, connectionId:id})));
  await applyProjectAgentFile(database, preview.hash);
  assert.equal((await stat(filename)).mode & 0o777, 0o640);
  const withoutDb = await previewProjectAgentFile(context);
  assert.ok(withoutDb.after.endsWith(suffix));
  assert.doesNotMatch(withoutDb.after, /orders-dev|orders-qa|rei-database/);
});

test('changed file, changed target, changed DB policy and overlapping confirmations require a fresh preview', async t => {
  const context = await fixture(t);
  const initial = await previewProjectAgentFile(context);
  await writeFile(initial.filePath, '另一个编辑器写入的规则。');
  await assert.rejects(applyProjectAgentFile(context, initial.hash), /刷新差异/);
  assert.equal(await readFile(initial.filePath, 'utf8'), '另一个编辑器写入的规则。');
  const preview = await previewProjectAgentFile(context);
  await assert.rejects(applyProjectAgentFile({ ...context, includeDatabase: true }, preview.hash), /刷新差异/);
  const other = await fixture(t);
  await writeFile(path.join(other.directory, 'AGENTS.md'), preview.before);
  await assert.rejects(applyProjectAgentFile(other, preview.hash), /刷新差异/);
  const outcomes = await Promise.allSettled([applyProjectAgentFile(context, preview.hash), applyProjectAgentFile(context, preview.hash)]);
  assert.equal(outcomes.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(await readFile(preview.filePath, 'utf8'), preview.after);
});

test('refuses to edit a link, malformed marker pair, or non UTF-8 content', async t => {
  const context = await fixture(t);
  const outside = await fixture(t);
  const filename = path.join(context.directory, 'AGENTS.md'), target = path.join(outside.directory, 'private.md');
  await writeFile(target, '原文');
  await symlink(target, filename);
  await assert.rejects(previewProjectAgentFile(context), /普通文件/);
  assert.equal(await readFile(target, 'utf8'), '原文');
  await rm(filename);
  await writeFile(filename, '<!-- reipanel:project-agent:end -->\n');
  await assert.rejects(previewProjectAgentFile(context), /标记/);
  await writeFile(filename, Buffer.from([0xff, 0xfe]));
  await assert.rejects(previewProjectAgentFile(context), /UTF-8/);
});
