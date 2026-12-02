import { seedReference, insertReference, checkReference } from './table-reference-fixture.mjs';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import electron from 'electron';
import { _electron } from 'playwright-core';

const root = await mkdtemp(path.join(tmpdir(), 'rei-rich-notes-'));
const shots = path.resolve('.cache/notes-calendar-editor');
const markdown = '## 评审提纲\n\n先确认 **试用反馈**，再安排下一轮。\n\n| 项目 | 进展 |\n| --- | --- |\n| 交互走查 | 完成 |\n\n- [ ] 汇总意见\n';
await mkdir(shots, { recursive: true });
await writeFile(path.join(root, 'navigation.json'), JSON.stringify(['today', 'calendar', 'todo', 'projects']));
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const packaged = process.argv.includes('--packaged');
const app = await _electron.launch({
  executablePath: packaged ? path.resolve(`out/Rei 工作台-darwin-${process.arch}/Rei 工作台.app/Contents/MacOS/reiPanel`) : electron,
  args: [...(packaged ? [] : ['.']), '--core-user-data=' + root, '--use-mock-keychain'], env,
});
try {
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', e => { errors.push(e.message); console.error(e.stack); });
  page.setDefaultTimeout(10000);
  const win = await app.browserWindow(page);
  await win.evaluate(w => w.setContentSize(1360, 960));
  await page.emulateMedia({ colorScheme: 'light' });
  const button = (label, container = page) => container.getByRole('button', { name: label, exact: true });
  const saveKey = process.platform === 'darwin' ? 'Meta+s' : 'Control+s';
  async function screenshot(name, area) {
    await area.scrollIntoViewIfNeeded();
    await page.mouse.move(8, 12);
    await page.screenshot({ path: path.join(shots, name + '.png'), animations: 'disabled' });
  }
  const eventId = await page.evaluate(async markdown => {
    const api = window.reiPanel;
    const take = r => { if (!r.ok) throw Error(JSON.stringify(r.error)); return r.value; };
    const project = take(await api.projects.create({ id: crypto.randomUUID(), name: '冬季设计评审', category: 'study' }));
    take(await api.projectContent.saveNote({ projectId: project.id, expectedRevision: project.revision, markdown }));
    const task = take(await api.tasks.create({ id: crypto.randomUUID(), title: '整理试用反馈' }));
    take(await api.taskNotes.save({ taskId: task.id, expectedRevision: task.revision, markdown }));
    const date = new Intl.DateTimeFormat('en-CA').format(new Date());
    const event = take(await api.calendarEvents.create({ id: crypto.randomUUID(), title: '每日报告', markdown,
      time: { kind: 'all-day', startDate: date, endDate: date },
      recurrenceRule: { schedule: { unit: 'day', interval: 1 }, end: { kind: 'count', count: 3 } } }));
    return event.id;
  }, markdown);
  // Only the next native file chooser receives the known image fixture.
  async function chooseLogo() {
    await app.evaluate(({ dialog }, file) => {
      const original = dialog.showOpenDialog;
      dialog.showOpenDialog = async () => {
        dialog.showOpenDialog = original;
        return { canceled: false, filePaths: [file] };
      };
    }, path.resolve('src/renderer/logo.png'));
  }
  const source = await seedReference(page);
  async function testNote(label, section, prefix) {
    const reader = section.locator('.rich-md-reader');
    await reader.getByRole('heading', { name: '评审提纲' }).waitFor();
    assert.equal(await reader.getByRole('table').count(), 1);
    await screenshot(prefix + '-reading', section);
    await button('编辑', section).click();
    const editor = section.getByRole('textbox', { name: label });
    await editor.waitFor();
    await screenshot(prefix + '-editing', section);
    const tools = section.locator('.vditor-toolbar').getByRole('button');
    assert.equal(await tools.count(), 10);
    assert.equal((await tools.first().boundingBox()).y, (await tools.last().boundingBox()).y);
    await editor.locator('p').first().click();
    await page.keyboard.insertText('待舍弃');
    await button('取消', section).click();
    assert.doesNotMatch(await reader.innerText(), /待舍弃/);
    await reader.dblclick();
    await editor.locator('p').first().click();
    await page.keyboard.insertText('已复核');
    await chooseLogo();
    await button('添加附件', section).click();
    await button('插入正文：logo.png', section).click();
    await editor.locator('img[src^="reipanel-asset:"]').waitFor();
    await editor.locator('p').first().click();
    await editor.press('End');
    await insertReference(page, section, source);
    await checkReference(section);
    await editor.press(saveKey);
    await reader.getByText(/已复核/).first().waitFor();
    await reader.getByRole('img', { name: 'logo.png' }).waitFor();
    await screenshot(prefix + '-reference', await checkReference(reader));
    assert.ok(await reader.locator('img').evaluate(async el => { await el.decode(); return el.naturalWidth > 0; }));
  }
  await button('待办').click();
  await button('整理试用反馈').click();
  await testNote('任务备注', page.getByRole('region', { name: '备注', exact: true }), 'task');
  await button('项目').click();
  await page.getByRole('button', { name: /冬季设计评审/ }).click();
  await testNote('项目备注', page.getByRole('region', { name: '项目说明' }), 'project');
  await page.locator('.page').getByRole('button', { name: '项目视角', exact: true }).click();
  const workspaceNote = page.getByRole('region', { name: '项目说明' });
  await workspaceNote.getByRole('img', { name: 'logo.png' }).waitFor();
  await button('编辑', workspaceNote).click();
  await workspaceNote.getByRole('textbox', { name: '项目备注' }).waitFor();
  await button('取消', workspaceNote).click();
  await button('功能视角').click();

  await button('日历').click();
  await page.getByRole('button', { name: /全天.*每日报告/ }).click();
  const dialog = page.getByRole('dialog', { name: '编辑日程' });
  const body = dialog.getByRole('region', { name: '日程正文' });
  await body.getByRole('heading', { name: '评审提纲' }).waitFor();
  await screenshot('event-reading', dialog);
  await button('编辑', body).click();
  const input = body.getByRole('textbox', { name: '日程正文' });
  await input.locator('p').first().click();
  await page.keyboard.press('End');
  await page.keyboard.insertText('仅本次补充。');
  await insertReference(page, body, source);
  await checkReference(body);
  await screenshot('event-editing', dialog);
  await button('预览', body).click();
  await body.locator('.rich-md-reader').getByText(/仅本次补充/).waitFor();
  const eventRef = await checkReference(body);
  await screenshot('event-reference', eventRef);
  await eventRef.getByRole('button', { name: '验收清单' }).click();
  const original = page.getByRole('dialog', { name: '关联表格' });
  await original.getByRole('heading', { name: '验收清单' }).waitFor();
  await page.keyboard.press('Escape');
  await original.waitFor({ state: 'hidden' });
  await dialog.waitFor();
  await button('编辑', body).click();
  await button('删除', dialog).click();
  await button('先不删').click();
  assert.match(await input.innerText(), /仅本次补充/);
  assert.equal(await button('仅本次', dialog).getAttribute('aria-pressed'), 'true');
  await input.press(saveKey);
  await dialog.waitFor({ state: 'hidden' });
  const rootBody = await page.evaluate(async id => (await window.reiPanel.calendarEvents.get({ id })).value.markdown, eventId);
  assert.equal(rootBody, markdown);
  await button('今日').click();
  await page.getByRole('button', { name: /每日报告/ }).click();
  await body.getByText(/仅本次补充/).waitFor();
  await button('编辑', body).click();
  await input.locator('p').first().click();
  await page.keyboard.insertText('舍弃日程草稿');
  await button('取消', dialog).click();
  await page.getByRole('button', { name: /每日报告/ }).click();
  assert.doesNotMatch(await body.locator('.rich-md-reader').innerText(), /舍弃日程草稿/);
  await button('取消', dialog).click();

  await button('新建日程').click();
  const create = page.getByRole('dialog', { name: '新建日程' });
  const newBody = create.getByRole('textbox', { name: '日程正文' });
  await newBody.waitFor();
  assert.equal(await create.getByLabel('标题', { exact: true }).evaluate(el => el === document.activeElement), true);
  await create.getByLabel('标题', { exact: true }).fill('走查回顾');
  await newBody.click();
  await page.keyboard.type('## ');
  await page.keyboard.insertText('下次安排');
  await button('预览', create).click();
  await create.getByRole('heading', { name: '下次安排' }).waitFor();
  await button('添加日程', create).click();
  await create.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: /走查回顾/ }).click();
  await body.getByRole('heading', { name: '下次安排' }).waitFor();
  await button('取消', dialog).click();
  await chooseLogo();
  const imageId = await page.evaluate(async () => {
    const api = window.reiPanel.calendarEvents;
    const take = r => { if (!r.ok) throw Error(JSON.stringify(r.error)); return r.value; };
    const entry = take(await api.list()).items.find(e => e.title === '走查回顾');
    const imageId = crypto.randomUUID();
    const selection = take(await api.chooseImages()).files[0];
    const { event } = take(await api.importImage({ eventId: entry.id, imageId, expectedRevision: entry.revision, selectionId: selection.selectionId }));
    take(await api.update({ id: event.id, expectedRevision: event.revision, changes: {
      markdown: event.markdown + '\n![走查截图](attachment:' + imageId + ')',
    } }));
    return imageId;
  });
  await page.getByRole('button', { name: /走查回顾/ }).click();
  const attached = body.getByRole('img', { name: '走查截图' });
  await attached.waitFor();
  assert.ok(await attached.evaluate(async el => { await el.decode(); return el.naturalWidth > 0; }));
  await button('编辑', body).click();
  await input.locator('img[src^="reipanel-asset:"]').waitFor();
  await input.locator('h2').click();
  await page.keyboard.insertText('复核');
  await input.press(saveKey);
  await dialog.waitFor({ state: 'hidden' });
  const stored = await page.evaluate(async () => {
    const api = window.reiPanel.calendarEvents;
    const event = (await api.list()).value.items.find(e => e.title === '走查回顾');
    return (await api.get({ id: event.id })).value.markdown;
  });
  assert.ok(stored.includes('attachment:' + imageId));
  assert.doesNotMatch(stored, /reipanel-asset:|token=/);
  assert.deepEqual(errors, []);
  console.log('PASS • task and project notes, workspace, calendar and today, scoped recurrence, new event • ' + shots);
} finally {
  await app.close();
  await rm(root, { recursive: true, force: true });
}
