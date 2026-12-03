import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import electron from 'electron';
import { _electron } from 'playwright-core';

const root = await mkdtemp(path.join(tmpdir(), 'rei-document-editor-'));
const shots = path.resolve('.cache/project-document-editor');
await mkdir(shots, { recursive: true });
await writeFile(path.join(root, 'navigation.json'), JSON.stringify(['projects']));
const markdown = [
  '## 第一周的观察', '', '先从每天都会打开的页面开始。把 **最重要的决定** 写在前面，给下一次讨论留一点空间。对照 `Sprint 02` 的试用反馈，再排本周的优先级。', '',
  '> 读完这篇记录，应该能说清楚我们要验证什么。', '',
  '| 主题 | 负责人 |', '| --- | --- |', '| 交互细节 | 设计组 |', '| 实际试用 | 产品组 |', '',
  '### 下次见面前', '', '- [x] 整理访谈笔记', '- [ ] 收集第二轮反馈', '',
].join('\n');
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
  const remoteRequests = [];
  await page.route(/^https?:/, route => {
    remoteRequests.push(route.request().url());
    return route.abort();
  });
  page.on('pageerror', error => { errors.push(error.message); console.error(error); });
  page.setDefaultTimeout(10000);
  const win = await app.browserWindow(page);
  await win.evaluate(w => w.setContentSize(1400, 940));
  await page.emulateMedia({ colorScheme: 'light' });
  const longText = Array.from({ length: 200 }, (_, i) => `第 ${i+1} 段　${'保留这次讨论的背景和下一步。'.repeat(7)}`).join('\n\n');
  const ids = await page.evaluate(async ([markdown, longText]) => {
    const api = window.reiPanel;
    const take = r => { if (!r.ok) throw Error(JSON.stringify(r.error)); return r.value; };
    const project = take(await api.projects.create({ id: crypto.randomUUID(), name: '工作台设计笔记', category: 'study' }));
    async function doc(title, value) {
      return take(await api.projectContent.createDocument({ id: crypto.randomUUID(), projectId: project.id, title, markdown: value })).id;
    }
    return { note: await doc('十二月 · 试用手记', markdown), long: await doc('访谈逐字稿', longText) };
  }, [markdown, longText]);
  const button = name => page.getByRole('button', { name, exact: true });
  await button('项目').click();
  await page.getByRole('button', { name: /工作台设计笔记/ }).click();
  await page.getByRole('tab', { name: '文档' }).click();
  const open = title => page.getByRole('region', { name: /^文档/ }).getByRole('button', { name: new RegExp(title) }).click();
  await open('十二月');
  const reader = page.locator('.rich-md-reader');
  const editor = page.getByRole('textbox', { name: '文档正文' });
  const stored = () => page.evaluate(async id => (await window.reiPanel.projectContent.getDocument({ id })).value.markdown, ids.note);
  async function typography(area) {
    const styles = {};
    for (const selector of ['p', 'strong', 'h2', 'h3', 'code', 'td']) {
      styles[selector] = await area.locator(selector).first().evaluate(el => {
        const { fontFamily, fontSize, fontWeight, lineHeight } = getComputedStyle(el);
        return { fontFamily, fontSize, fontWeight, lineHeight };
      });
    }
    return styles;
  }
  await reader.getByRole('columnheader', { name: '主题' }).waitFor();
  const readingType = await typography(reader);
  const paragraphWidth = await reader.locator('p').first().evaluate(el => el.clientWidth);
  assert.equal(readingType.p.fontSize, '16px');
  assert.equal(readingType.p.lineHeight, '24px');
  assert.ok(parseFloat(readingType.h2.fontSize) > parseFloat(readingType.h3.fontSize));
  assert.match(readingType.p.fontFamily, /sans-serif$/);
  for (const heading of [readingType.h2, readingType.h3]) {
    assert.equal(heading.fontFamily, readingType.p.fontFamily);
    assert.ok(Number(heading.fontWeight) > Number(readingType.p.fontWeight));
  }
  assert.match(readingType.code.fontFamily, /monospace/);
  assert.ok(Number(readingType.strong.fontWeight) > Number(readingType.p.fontWeight));
  assert.equal(await reader.getByRole('checkbox').count(), 2);
  await page.mouse.move(12, 20);
  await page.screenshot({ path: path.join(shots, 'reading.png'), animations: 'disabled' });
  await button('编辑').click();
  await editor.waitFor();
  assert.equal(await editor.evaluate(el => document.activeElement === el), true);
  assert.equal(await editor.locator('p').first().evaluate(el => el.clientWidth), paragraphWidth);
  assert.deepEqual(await typography(editor), readingType, 'editing and reading use the same type scale');
  const toolbar = page.locator('.vditor-toolbar');
  await toolbar.getByRole('button', { name: '插入表格引用' }).waitFor();
  assert.ok(await toolbar.locator('svg').first().evaluate(el => parseFloat(getComputedStyle(el).strokeWidth) > 0));
  assert.equal(await editor.locator('blockquote').evaluate(el => getComputedStyle(el, '::before').content), 'none');
  await page.screenshot({ path: path.join(shots, 'editing.png'), animations: 'disabled' });
  await button('保存').click();
  await reader.waitFor();
  assert.equal(await stored(), markdown, 'no-op save preserves source bytes');
  await reader.dblclick();
  await editor.waitFor();
  await toolbar.getByRole('button', { name: /^标题/ }).click();
  await toolbar.locator('button[data-tag="h3"]').click();
  await editor.locator('h3').first().waitFor();
  await editor.locator('li').last().click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.insertText('暂不保存');
  await button('取消').click();
  assert.equal(await stored(), markdown);
  await button('编辑').click();
  await editor.waitFor();
  const cdp = await page.context().newCDPSession(page);
  await editor.locator('li').last().click();
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await cdp.send('Input.imeSetComposition', { text: 'shouji', selectionStart: 6, selectionEnd: 6 });
  await cdp.send('Input.insertText', { text: '手记已更新' });
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
  await reader.getByText(/手记已更新/).first().waitFor();
  assert.match(await stored(), /手记已更新/);
  assert.doesNotMatch(await stored(), /shouji/);

  const externalUpdate = changes => page.evaluate(async ({ id, changes }) => {
    const client = window.reiPanel.projectContent;
    const current = await client.getDocument({ id });
    const write = await client.updateDocument({ id, expectedRevision: current.value.revision, changes });
    if (!write.ok) throw Error(JSON.stringify(write.error));
  }, { id: ids.note, changes });
  await button('编辑').click();
  await editor.waitFor();
  await editor.locator('p').first().click();
  await page.keyboard.press('End');
  await page.keyboard.insertText('用户草稿用于合并');
  assert.match(await editor.innerText(), /用户草稿用于合并/);
  await externalUpdate({ markdown: '外部保存的新版正文', module: '正文并发' });
  await page.locator('.doc-tree').getByTitle('正文并发', {exact:true}).waitFor();
  await button('保存').click();
  await page.getByText(/正文已在其他位置更新/).waitFor();
  assert.equal(await stored(), '外部保存的新版正文');
  assert.match(await editor.innerText(), /用户草稿用于合并/);
  await page.screenshot({ path: path.join(shots, 'concurrent-draft.png'), animations: 'disabled' });
  await button('取消').click();
  await reader.getByText('外部保存的新版正文').waitFor();

  await button('编辑').click();
  await editor.waitFor();
  await editor.locator('p').first().click();
  await page.keyboard.press('End');
  await page.keyboard.insertText('保留元数据更新');
  assert.match(await editor.innerText(), /保留元数据更新/);
  await externalUpdate({ module: '模块已更新' });
  await page.locator('.doc-tree').getByTitle('模块已更新', {exact:true}).waitFor();
  await button('保存').click();
  await reader.getByText(/保留元数据更新/).first().waitFor();
  assert.match(await stored(), /保留元数据更新/);


  await open('访谈逐字稿');
  await button('编辑').click();
  await editor.waitFor();
  await editor.evaluate(el => {
    window.inputFrames = [];
    el.addEventListener('beforeinput', () => {
      const start = performance.now();
      requestAnimationFrame(() => window.inputFrames.push(performance.now() - start));
    });
  });
  await page.keyboard.type('Continuous typing on a long document.', { delay: 35 });
  await page.waitForFunction(() => window.inputFrames.length >= 32);
  const times = await page.evaluate(() => window.inputFrames.sort((a,b) => a-b));
  const p95 = times[Math.floor(times.length * .95)];
  assert.ok(p95 < 70, 'slow p95 input-to-next-frame: ' + p95);
  const paper=page.locator('.doc-scroll');
  await paper.evaluate(el => { el.scrollTop = el.scrollHeight; });
  assert.ok(await paper.evaluate(el => el.scrollTop > el.clientHeight));
  assert.equal(await editor.evaluate(el=>el.scrollTop),0);
  await button('取消').click();
  await open('十二月');
  await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
  await button('编辑').click();
  await editor.waitFor();
  assert.equal(await editor.evaluate(el => getComputedStyle(el.closest('.vditor')).animationName), 'none');
  await page.mouse.move(12, 20);
  await page.screenshot({ path: path.join(shots, 'dark.png'), animations: 'disabled' });
  await button('取消').click();

  await app.evaluate(({ dialog }, file) => {
    const original = dialog.showOpenDialog;
    dialog.showOpenDialog = async () => {
      dialog.showOpenDialog = original;
      return { canceled: false, filePaths: [file] };
    };
  }, path.resolve('src/renderer/logo.png'));
  await button('添加附件').click();
  await button('编辑').click();
  await editor.waitFor();
  await editor.locator('p').first().click();
  await button('插入正文：logo.png').click();
  const image = editor.locator('img[alt="logo.png"]');
  await image.waitFor();
  await page.waitForFunction(() => document.querySelector('.vditor-ir img')?.naturalWidth > 0);
  await button('保存').click();
  await reader.getByRole('img', { name: 'logo.png' }).waitFor();
  await page.waitForFunction(() => document.querySelector('.rich-md-reader img')?.naturalWidth > 0);
  assert.match(await stored(), /!\[logo\.png\]\(attachment:/);
  assert.doesNotMatch(await stored(), /reipanel-asset:|token=/);
  await button('新建文档').click();
  const dialog = page.getByRole('dialog', { name: '新建文档' });
  await dialog.getByLabel('文档标题').fill('空白文档');
  await dialog.getByRole('button', { name: '创建', exact: true }).click();
  await editor.waitFor();
  await page.keyboard.type('## ');
  await page.keyboard.insertText('新文档标题');
  await button('保存').click();
  await reader.getByRole('heading', { name: '新文档标题', level: 2 }).waitFor();
  assert.deepEqual(remoteRequests, []);
  assert.deepEqual(errors, []);
  console.log(`PASS • ${longText.length} code units • ${times.length} inputs • p95 ${p95.toFixed(1)} ms • ${shots}`);
  if (process.argv.includes('--preview')) {
    await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'no-preference' });
    await page.evaluate(async ({ id, markdown }) => {
      const api = window.reiPanel.projectContent;
      const { value: doc } = await api.getDocument({ id });
      await api.updateDocument({ id, expectedRevision: doc.revision, changes: {
        markdown, removeAttachmentIds: doc.attachments.map(a => a.id),
      } });
    }, { id: ids.note, markdown });
    await open('十二月');
    await button('编辑').click();
    await editor.waitFor();
    await win.evaluate(w => { w.show(); w.focus(); });
    console.log('PREVIEW READY');
    await app.waitForEvent('close', { timeout: 0 });
  }
} finally {
  if (app.process().exitCode === null) await app.close();
  await rm(root, { recursive: true, force: true });
}
