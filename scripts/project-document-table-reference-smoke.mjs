import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import electron from 'electron';
import { _electron } from 'playwright-core';

const profile = await mkdtemp(path.join(tmpdir(), 'rei-document-table-'));
const shots = path.resolve('.cache/project-document-table-reference');
await mkdir(shots, { recursive: true });
await writeFile(path.join(profile, 'navigation.json'), JSON.stringify(['projects', 'tables']));
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const packaged = process.argv.includes('--packaged');
const app = await _electron.launch({
  executablePath: packaged ? path.resolve(`out/Rei 工作台-darwin-${process.arch}/Rei 工作台.app/Contents/MacOS/reiPanel`) : electron,
  args: [...(packaged ? [] : ['.']), '--core-user-data=' + profile, '--use-mock-keychain'], env,
});
const page = await app.firstWindow();
try {
  const errors = [];
  page.on('pageerror', e => { errors.push(e.message); console.error(e.message); });
  page.setDefaultTimeout(9000);
  const win = await app.browserWindow(page);
  await win.evaluate(w => w.setContentSize(1440, 960));
  await page.emulateMedia({ colorScheme: 'light' });
  const before = '本周交付按验收顺序列在下表。';
  const after = '下次例会将复核剩余事项。';
  const ids = await page.evaluate(async ([before, after]) => {
    const api = window.reiPanel;
    const take = r => { if (!r.ok) throw Error(JSON.stringify(r.error)); return r.value; };
    const project = take(await api.projects.create({ id: crypto.randomUUID(), name: '产品设计', category: 'study' }));
    const doc = take(await api.projectContent.createDocument({ id: crypto.randomUUID(), projectId: project.id, title: '十二月交付周报',
      markdown: '## 交付进度\n\n' + before + after + '\n\n### 后续安排\n\n汇总试用反馈，确认下周排期。' }));
    const table = take(await api.tables.create({ name: '交付清单', projectId: project.id,
      csvImport: { hasHeader: true, csvText: ['标题,负责人,阶段', '01 导航草图,林青,已交付', '02 字段映射,苏夏,评审中',
        '03 表格布局,林青,已交付', '04 阅读样式,方圆,已交付', '05 快捷操作,苏夏,评审中', '06 搜索结果,苏夏,已交付',
        '07 试用访谈,方圆,已交付', '08 首轮复核,林青,已交付', '09 下期规划,林青,待排期'].join('\n') } }));
    const viewId = crypto.randomUUID();
    take(await api.tables.apply(table.id, { kind: 'view.add', id: viewId, viewKind: 'table', name: '本周验收' }));
    const stage = table.columns.find(c => c.name === '阶段');
    take(await api.tables.apply(table.id, { kind: 'view.update', viewId,
      filters: [{ id: crypto.randomUUID(), columnId: stage.id, operator: 'notContains', value: '待排期' }],
      sorts: [{ id: crypto.randomUUID(), columnId: 'title', direction: 'asc' }] }));
    return { doc: doc.id, table: table.id, view: viewId, row: table.rows.find(r => r.title.startsWith('08')).id };
  }, [before, after]);
  const button = name => page.getByRole('button', { name, exact: true });
  const editor = page.getByRole('textbox', { name: '文档正文' });
  const cards = page.getByRole('region', { name: '分页表格引用' });
  const card = cards.first();
  const stored = () => page.evaluate(async id => (await window.reiPanel.projectContent.getDocument({ id })).value, ids.doc);
  const shot = name => page.screenshot({ path: path.join(shots, name + '.png'), animations: 'disabled' });
  await button('项目').click();
  await page.getByRole('button', { name: /产品设计/ }).click();
  await page.getByRole('tab', { name: '文档' }).click();
  await page.getByRole('button', { name: /十二月交付周报/ }).click();
  await button('编辑').click();
  const insert = async (pageSize, capture = false) => {
    await button('插入表格引用').click();
    const dialog = page.getByRole('dialog', { name: '插入表格引用' });
    await dialog.getByRole('combobox', { name:'表格', exact: true }).selectOption(ids.table);
    await dialog.getByRole('combobox', { name: '视图' }).selectOption(ids.view);
    await dialog.getByLabel('每页行数').fill(String(pageSize));
    if (capture) await shot('picker');
    await dialog.getByRole('button', { name: '插入', exact: true }).click();
  };
  const caret = (text, offset) => editor.getByText(text, { exact: true }).evaluate((p, i) => {
    p.closest('[contenteditable=true]').focus();
    window.getSelection().setBaseAndExtent(p.firstChild, i, p.firstChild, i);
  }, offset);
  await caret(before + after, before.length);
  await insert(3, true);
  await card.getByText('01 导航草图').waitFor();
  const assertStable = async () => {
    const tail = page.getByText(after, { exact: true });
    await page.evaluate(async () => {
      await Promise.all(document.getAnimations().filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {})));
    });
    const y = (await tail.boundingBox()).y;
    const height = (await card.boundingBox()).height;
    await card.getByRole('button', { name: '下一页' }).click();
    await card.getByText('04 阅读样式').waitFor();
    await card.getByRole('button', { name: '下一页' }).click();
    await card.getByText('08 首轮复核').waitFor();
    assert.equal(await card.getByRole('button', { name: '下一页' }).isDisabled(), true);
    assert.equal(await card.getByText('09 下期规划').count(), 0);
    assert.equal((await tail.boundingBox()).y, y, '正文位置稳定');
    assert.equal((await card.boundingBox()).height, height, '末页高度稳定');
  };
  await assertStable();
  await page.mouse.move(12, 18);
  await shot('editing');
  await page.keyboard.insertText('补充');
  await editor.getByText('补充' + after, { exact: true }).waitFor();
  await page.keyboard.press('Backspace');
  await page.keyboard.press('Backspace');
  await button('保存').click();
  const saved = await stored();
  assert.ok(saved.markdown.includes(before + '\n\n```rei-table\n' + [ids.table, ids.view, 3].join('/') + '\n```\n\n' + after), saved.markdown);
  assert.ok(!saved.markdown.includes('导航草图'));
  await card.getByText('01 导航草图').waitFor();
  await assertStable();
  await page.mouse.move(12, 18);
  await shot('reading');
  assert.equal((await stored()).revision, saved.revision);
  await card.getByRole('button', { name: '交付清单' }).click();
  await page.getByRole('dialog', { name: '关联表格' }).getByRole('button', { name: '关闭表格' }).click();
  await page.evaluate(async ids => {
    const result = await window.reiPanel.tables.apply(ids.table, { kind: 'row.updateCell', rowId: ids.row, columnId: 'title', value: '08 已复核交付' });
    if (!result.ok) throw Error(JSON.stringify(result.error));
  }, ids);
  await card.getByText('08 已复核交付').waitFor();
  await button('编辑').click();
  await caret(after, after.length);
  await insert(2);
  await cards.nth(1).getByText('1 / 4').waitFor();
  await card.getByRole('button', { name: '下一页' }).click();
  await cards.nth(1).getByText('1 / 4').waitFor();
  await cards.nth(1).getByRole('button', { name: '移除引用' }).click();
  await page.waitForFunction(() => document.querySelectorAll('.ref-host').length === 1);
  await editor.press('Meta+z');
  await cards.nth(1).getByText('1 / 4').waitFor();
  await button('取消').click();
  assert.equal((await stored()).markdown, saved.markdown);
  assert.deepEqual(errors, []);
  console.log('Passed cursor insertion, live view, independent pagination, stable layout, persistence and removal.', shots);
} catch (error) {
  console.error((await page.locator('body').ariaSnapshot()).slice(-6500));
  await page.screenshot({ path: path.join(shots, 'failure.png') });
  throw error;
} finally {
  await app.close();
  await rm(profile, { recursive: true, force: true });
}
