import { seedReference, insertReference, checkReference } from './table-reference-fixture.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron } from 'playwright-core';

const profile = await mkdtemp(path.join(tmpdir(), 'rei-tables-e2e-'));
const repoRoot = await mkdtemp(path.join(tmpdir(), 'rei-git-review-'));
const textFieldOnly = process.argv.includes('--text-field-only');
const shots = process.env.REI_TEST_SCREENSHOTS ?? path.resolve(textFieldOnly ? '.cache/table-text-field' : '.cache/tables-screenshots');
const executablePath = path.resolve(
  `out/Rei 工作台-darwin-${process.arch}/Rei 工作台.app/Contents/MacOS/reiPanel`,
);

let app;
let page;
const cspViolations = [];

async function setWindowSize(width, height) {
  const win = await app.browserWindow(page);
  await win.evaluate((w, [bw, bh]) => w.setContentSize(bw, bh), [width, height]);
}

async function launchApp(colorScheme = 'light') {
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({
    executablePath,
    env,
    args: [`--core-user-data=${profile}`, '--use-mock-keychain'],
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(10000);
  await setWindowSize(1280, 820);
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme });
  await page.evaluate(() => {
    window.__cspViolations = [];
    document.addEventListener('securitypolicyviolation', (e) => {
      if (e.violatedDirective.startsWith('style-src') || e.violatedDirective.startsWith('img-src')) {
        window.__cspViolations.push(`${e.violatedDirective}:${e.blockedURI}`);
      }
    });
  });
  await page.getByRole('button', { name: '表格', exact: true }).click();
}

async function checkNoCspViolations() {
  const found = await page.evaluate(() => window.__cspViolations ?? []);
  cspViolations.push(...found);
  assert.deepEqual(cspViolations, [], `Expected zero CSP violations, got: ${cspViolations.join(', ')}`);
}

async function createProject(name) {
  await page.getByRole('button', { name: '项目', exact: true }).click();
  await page.getByRole('button', { name: '新建项目', exact: true }).click();
  const projDlg = page.getByRole('dialog', { name: '新建项目' });
  await projDlg.getByLabel('名称', { exact: true }).fill(name);
  await projDlg.getByRole('button', { name: '创建项目', exact: true }).click();
  await projDlg.waitFor({ state: 'hidden' });
}

async function verifyLinkedTableDialog() {
  const card = page.getByRole('region', { name: '关联表格' });
  const tableName = '版本发布验收核对表';
  await card.getByRole('button', { name: '新建表格' }).click();
  const create = page.getByRole('dialog', { name: '新建项目关联表格' });
  await create.getByLabel('表格名称').fill(tableName);
  await create.getByRole('button', { name: '创建并打开' }).click();

  const editor = page.getByRole('dialog', { name: '关联表格', exact: true });
  const close = editor.getByRole('button', { name: '关闭表格' });
  await editor.getByRole('heading', { name: tableName }).waitFor();
  assert.equal(await editor.evaluate(el => el.matches(':modal')), true);
  const title = editor.getByLabel('编辑行标题');
  await editor.getByText('第一条记录', { exact: true }).dblclick();
  await title.fill('整理发布说明');
  await title.press('Enter');
  await editor.getByRole('button', { name: '新建行', exact: true }).click();
  await title.fill('桌面端回归');
  await title.press('Enter');
  const cell = editor.getByText('桌面端回归', { exact: true }).first();
  await cell.dblclick();
  await title.fill('取消这次修改');
  await title.press('Escape');
  await cell.waitFor();

  await cell.click({ button: 'right' });
  const menu = editor.getByRole('menu');
  await menu.waitFor();
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });
  await editor.getByRole('button', { name: '导出', exact: true }).click();
  await editor.getByRole('menu', { name: '导出当前视图' }).waitFor();
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'hidden' });

  await editor.getByRole('button', { name: '表格设置' }).click();
  const settings = editor.getByRole('dialog', { name: '表格设置' });
  await settings.waitFor();
  await page.keyboard.press('Escape');
  await settings.waitFor({ state: 'hidden' });

  await editor.getByRole('button', { name: '展开 桌面端回归 详情' }).click();
  const drawer = editor.getByRole('complementary', { name: '行详情' });
  await drawer.getByLabel('新增子项标题').fill('核对升级后的数据');
  await drawer.getByLabel('新增子项标题').press('Enter');
  await drawer.getByText('核对升级后的数据', { exact: true }).waitFor();
  await drawer.getByRole('button', { name: '收起详情抽屉' }).click();
  await editor.getByRole('button', { name: '撤销上一步' }).click();
  await editor.getByText('核对升级后的数据', { exact: true }).waitFor({ state: 'hidden' });
  await editor.getByRole('button', { name: '重做下一步' }).click();
  await editor.getByText('核对升级后的数据', { exact: true }).waitFor();
  await editor.getByRole('tab', { name: '状态看板' }).click();
  await editor.getByText('桌面端回归', { exact: true }).waitFor();
  await editor.getByRole('tab', { name: '多层级主表' }).click();
  await close.click();

  const open = card.getByRole('button', { name: new RegExp(tableName) });
  await open.getByText('3 行').waitFor();
  await open.click();
  await editor.getByText('核对升级后的数据', { exact: true }).waitFor();
  await editor.getByRole('button', { name: '展开 桌面端回归 详情' }).click();
  await drawer.waitFor();
  await drawer.getByLabel('新增子项标题').focus();
  await page.screenshot({ path: path.join(shots, 'project-table-dialog.png') });
  await drawer.getByRole('button', { name: '收起详情抽屉' }).click();
  await editor.getByRole('button', { name: '新建行', exact: true }).focus();
  await page.keyboard.press('Tab');
  assert.equal(await editor.getByRole('tab', { name: '多层级主表' }).evaluate(el => el.matches(':focus-visible')), true);
  await page.screenshot({ path: path.join(shots, 'project-table-grid.png') });
  await close.focus();
  await page.keyboard.press('Escape');
  await editor.waitFor({ state: 'hidden' });
  assert.equal(await open.evaluate(el => document.activeElement === el), true);
  await checkNoCspViolations();
}

async function verifyTextFieldDrawer() {
  const row = page.locator('tr.tbl-row').filter({ hasText: 'iCloud+ 2TB 家庭共享' });
  const colId = await page.locator('th[data-col-id]').filter({ hasText: '简注' }).getAttribute('data-col-id');
  const cell = row.locator(`td[data-cell-col="${colId}"]`);
  const drawer = page.getByRole('complementary', { name: '行详情' });
  const field = drawer.getByRole('group', { name: '简注', exact: true });
  const editor = field.getByRole('textbox', { name: '编辑 简注' });
  const source = await seedReference(page);
  const height = (await row.boundingBox()).height;
  const markdown = [
    '## 家庭相册归档', '',
    '保留 **原始照片**，按年份整理家庭成员共享的相册。', '',
    '- [x] 检查设备备份', '- [ ] 核对共享空间', '',
    '| 项目 | 周期 |', '| --- | --- |', '| 备份抽查 | 每月 |', '',
  ].join('\n');

  await cell.dblclick();
  await editor.waitFor();
  assert.equal(await editor.evaluate(el => document.activeElement === el), true);
  const toolbar = field.locator('.vditor-toolbar').getByRole('button');
  assert.equal(await toolbar.count(), 10);
  assert.equal((await toolbar.first().boundingBox()).y, (await toolbar.last().boundingBox()).y);
  await editor.press('Meta+a');
  await editor.evaluate((el, text) => {
    const data = new DataTransfer();
    data.setData('text/plain', text);
    el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: data }));
  }, markdown);
  await editor.locator('h2').getByText('家庭相册归档', { exact: false }).first().waitFor();
  await editor.locator('p').filter({ hasText: '按年份整理' }).evaluate(p => {
    p.closest('[contenteditable=true]').focus();
    window.getSelection().collapse(p, p.childNodes.length);
  });
  await insertReference(page, field, source);
  await checkReference(field);
  await editor.press('Meta+Enter');
  const reader = field.locator('.rich-md-reader');
  await reader.getByRole('heading', { name: '家庭相册归档' }).waitFor();
  assert.equal(await reader.locator('strong').textContent(), '原始照片');
  assert.equal(await reader.getByRole('checkbox').count(), 2);
  await reader.getByRole('cell', { name: '每月' }).waitFor();
  await (await checkReference(reader)).scrollIntoViewIfNeeded();
  await page.mouse.move(12, 20);
  await page.screenshot({ path: path.join(shots, 'text-field-reading.png'), animations: 'disabled' });

  await field.getByRole('button', { name: '编辑' }).click();
  await editor.waitFor();
  await field.getByRole('button', { name: '保存' }).scrollIntoViewIfNeeded();
  await page.mouse.move(12, 20);
  await page.screenshot({ path: path.join(shots, 'text-field-editing.png'), animations: 'disabled' });
  await editor.press('Meta+a');
  await page.keyboard.insertText('临时草稿');
  await field.getByRole('button', { name: '取消' }).click();
  await reader.getByRole('heading', { name: '家庭相册归档' }).waitFor();
  await drawer.getByRole('button', { name: '收起详情抽屉' }).click();
  const summary = cell.locator('.tbl-cell-text');
  await summary.scrollIntoViewIfNeeded();
  assert.match(await summary.innerText(), /^家庭相册归档 保留 原始照片/);
  assert.match(await summary.innerText(), /表格引用/);
  assert.ok(!(await summary.innerText()).includes(source.table));
  assert.equal(await summary.evaluate(el => getComputedStyle(el).whiteSpace === 'nowrap'
    && getComputedStyle(el).textOverflow === 'ellipsis' && el.scrollWidth > el.clientWidth), true);
  assert.equal((await row.boundingBox()).height, height);
  assert.equal(await cell.locator('input, textarea, [contenteditable], h2, table').count(), 0);
  await page.screenshot({ path: path.join(shots, 'text-field-grid.png'), animations: 'disabled' });

  await page.locator('.tbl-grid-surface').focus();
  await page.keyboard.press('Enter');
  await editor.waitFor();
  await editor.press('Meta+a');
  await page.keyboard.insertText('文'.repeat(4010));
  await field.getByRole('button', { name: '保存' }).click();
  await field.getByRole('alert').waitFor();
  assert.ok((await editor.innerText()).includes('文'.repeat(4010)));
  await field.getByRole('button', { name: '取消' }).click();
  await drawer.getByRole('button', { name: '收起详情抽屉' }).click();
  const rowId = await row.getAttribute('data-row-id');
  await page.waitForFunction(async ([rowId, colId]) => {
    const tables = window.reiPanel.tables;
    const list = await tables.list();
    for (const summary of list.value) {
      const doc = await tables.get(summary.id);
      const saved = doc.value.rows.find(row => row.id === rowId)?.cells[colId];
      if (typeof saved === 'string' && saved.includes('## 家庭相册归档') && saved.includes('**原始照片**')) return true;
    }
    return false;
  }, [rowId, colId]);
  await checkNoCspViolations();
  console.log(`Text field drawer verified. Grid row height ${height}px before and after saving.`);
}

async function verifyTextFieldLimits() {
  const row = page.locator('tr.tbl-row').filter({ hasText: '1Password 个人版' });
  const colId = await page.locator('th[data-col-id]').filter({ hasText: '简注' }).getAttribute('data-col-id');
  const cell = row.locator(`td[data-cell-col="${colId}"]`);
  const field = page.getByRole('group', { name: '简注', exact: true });
  const editor = field.getByRole('textbox', { name: '编辑 简注' });
  await cell.dblclick();
  await editor.press('Meta+a');
  await page.keyboard.insertText('文'.repeat(4000));
  await editor.press('Meta+s');
  await field.locator('.rich-md-reader').waitFor();
  assert.equal((await field.locator('.rich-md-reader').innerText()).trim(), '文'.repeat(4000));
  await field.getByRole('button', { name: '编辑' }).click();
  await editor.press('Meta+a');
  await editor.press('Backspace');
  await field.getByRole('button', { name: '保存' }).click();
  await field.getByText('暂无内容').waitFor();
  assert.equal((await cell.innerText()).trim(), '—');
  await field.getByRole('button', { name: '编辑' }).click();
  await editor.waitFor();
  assert.equal((await editor.innerText()).trim(), '');
}

async function runTablesSmoke() {

  // 1. Starter multi-level table & parent automatic rollups
  await page.getByRole('heading', { name: '日常整理示例' }).waitFor();
  await page.getByText('数字订阅与云服务总览').waitFor();
  await page.getByText('¥1,272').first().waitFor();

  const icloudRow = page.locator('tr.tbl-row').filter({ hasText: 'iCloud+ 2TB 家庭共享' });
  const onepassRow = page.locator('tr.tbl-row').filter({ hasText: '1Password 个人版' });
  const rootSubsRow = page.locator('tr.tbl-row').filter({ hasText: '数字订阅与云服务总览' });

  // Review #14: Enter to edit title -> press Tab -> commits and advances activeCell to next column ('分类')!
  await icloudRow.locator('td.tbl-td').first().click();
  await page.keyboard.press('Enter');
  await page.getByLabel('编辑行标题').waitFor();
  await page.keyboard.press('Tab');
  await page.waitForFunction(() => {
    const focused = document.querySelector('td.tbl-td.is-focused');
    return focused && focused.getAttribute('data-cell-col') !== 'title';
  });

  // Review #15: ArrowRight across all columns scrolls horizontal viewport past sticky title column!
  for (let step = 0; step < 6; step++) {
    await page.keyboard.press('ArrowRight');
  }
  const scrollCheck = await page.evaluate(() => {
    const scroller = document.querySelector('.tbl-scroll-area');
    const sticky = document.querySelector('th.tbl-sticky-col');
    const focused = document.querySelector('td.tbl-td.is-focused');
    const sRect = scroller.getBoundingClientRect();
    const stRect = sticky.getBoundingClientRect();
    const fRect = focused.getBoundingClientRect();
    return {
      scrollLeft: scroller.scrollLeft,
      visibleLeft: Math.round(sRect.left + stRect.width),
      visibleRight: Math.round(sRect.right),
      cellLeft: Math.round(fRect.left),
      cellRight: Math.round(fRect.right),
    };
  });
  assert.ok(scrollCheck.scrollLeft > 0, `#15: expected scrollLeft > 0, got ${scrollCheck.scrollLeft}`);
  assert.ok(
    scrollCheck.cellLeft >= scrollCheck.visibleLeft - 2 && scrollCheck.cellRight <= scrollCheck.visibleRight + 2,
    `#15: focused cell [${scrollCheck.cellLeft}, ${scrollCheck.cellRight}] must lie within [${scrollCheck.visibleLeft}, ${scrollCheck.visibleRight}]`,
  );
  // Scroll back left
  for (let step = 0; step < 7; step++) {
    await page.keyboard.press('ArrowLeft');
  }

  // Review #16: Focus iCloud checkbox, then click 1Password checkbox and press Space -> iCloud stays checked!
  await icloudRow.locator('td.tbl-td').nth(3).click();
  await onepassRow.getByRole('checkbox', { name: '核对完成' }).click(); // unchecks 1Password (true -> false) and moves activeCell to 1Password
  await page.keyboard.press(' '); // toggles 1Password back (false -> true), NOT iCloud!
  assert.equal(await icloudRow.getByRole('checkbox', { name: '核对完成' }).getAttribute('aria-checked'), 'true', '#16: iCloud must remain checked');
  assert.equal(await onepassRow.getByRole('checkbox', { name: '核对完成' }).getAttribute('aria-checked'), 'true', '#16: 1Password toggled back on');

  // Review #17 & #6: Click inside number editor preserves focus; invalid input "816元" keeps original ¥816!
  await icloudRow.locator('td.tbl-td').nth(4).dblclick();
  const costInput = page.getByLabel('编辑 年度开销');
  await costInput.waitFor();
  const inputBox = await costInput.boundingBox();
  await page.mouse.click(inputBox.x + 16, inputBox.y + inputBox.height / 2);
  await page.keyboard.type('元');
  assert.equal(await costInput.evaluate((el) => document.activeElement === el), true, '#17: clicking inside input must not lose focus');
  await page.keyboard.press('Enter');
  await page.getByText(/需输入有效数字/).waitFor();
  await icloudRow.getByText('¥816').waitFor();
  await rootSubsRow.getByText('¥1,272').waitFor();

  // Review #13: Exact option label match ("居家") wins over longer substring ("居家与订阅") on Enter
  const streamRow = page.locator('tr.tbl-row').filter({ hasText: '流媒体会员续订复盘' });
  await streamRow.locator('td.tbl-td').nth(1).click();
  await page.getByPlaceholder('搜索或输入新选项回车创建…').fill('居家');
  await page.getByPlaceholder('搜索或输入新选项回车创建…').press('Enter'); // creates '居家'
  await icloudRow.locator('td.tbl-td').nth(1).click();
  await page.getByPlaceholder('搜索或输入新选项回车创建…').fill('居家');
  await page.getByPlaceholder('搜索或输入新选项回车创建…').press('Enter'); // selects exact '居家', not '居家与订阅'
  assert.equal((await icloudRow.locator('td.tbl-td').nth(1).innerText()).trim(), '居家', '#13: must select exact option 居家');
  // Restore iCloud & stream back to '居家与订阅' for clean grouping checks
  for (const r of [icloudRow, streamRow]) {
    await r.locator('td.tbl-td').nth(1).click();
    await page.getByPlaceholder('搜索或输入新选项回车创建…').fill('居家与订阅');
    await page.getByPlaceholder('搜索或输入新选项回车创建…').press('Enter');
  }

  // Review #12: Filling parent row's own date still displays descendant rollup ("子项 2026-12-15")
  await rootSubsRow.locator('td.tbl-td').nth(6).dblclick();
  await page.getByLabel('编辑 下次续费 / 节点').fill('2027-10-20');
  await page.getByLabel('编辑 下次续费 / 节点').press('Enter');
  await rootSubsRow.getByText('2027-10-20').waitFor();
  await rootSubsRow.getByText('子项 2026-12-15').waitFor();

  await icloudRow.locator('td.tbl-td').first().click();
  await checkNoCspViolations();
  await page.screenshot({ path: path.join(shots, '01-tree-grid-light.png') });

  // 2. Side Peek Drawer
  await page.getByRole('button', { name: '展开 数字订阅与云服务总览 详情' }).click();
  const drawer = page.getByRole('complementary', { name: '行详情' });
  await drawer.waitFor();
  await drawer.getByText('年度订阅整理说明').waitFor();
  await drawer.getByLabel('新增子项标题').fill('Raycast Pro 个人订阅');
  await drawer.getByLabel('新增子项标题').press('Enter');
  await drawer.getByText('子层级条目（4）').waitFor();
  await page.screenshot({ path: path.join(shots, '02-side-peek-drawer-light.png') });
  await drawer.getByRole('button', { name: '收起详情抽屉' }).click();

  // 3. Multi-level (2-level) grouping + Review #8 & #18 (secondary summaries + collapsing parent keeps ¥1,272!)
  await page.getByRole('button', { name: /多级分组/ }).click();
  await page.getByLabel('一级分组列').selectOption({ label: '分类' });
  await page.getByLabel('二级分组列').waitFor();
  await page.getByLabel('二级分组列').selectOption({ label: '状态' });
  const firstSubgroup = page.locator('.tbl-group-bar.is-sub').first();
  await firstSubgroup.waitFor();
  await firstSubgroup.getByText('年度开销：¥1,272').waitFor();

  // Collapse parent row inside group -> group & subgroup summaries MUST keep ¥1,272 (#8)!
  await rootSubsRow.getByRole('button', { name: '折叠子行' }).click();
  await page.locator('.tbl-group-bar').first().getByText('年度开销：¥1,272').waitFor();
  await firstSubgroup.getByText('年度开销：¥1,272').waitFor();
  await page.screenshot({ path: path.join(shots, '03-multi-level-grouping-light.png') });
  await page.locator('.tbl-scroll-area').evaluate((el) => { el.scrollLeft = 0; });
  await page.locator('.toast').first().waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: '导出' }).click();
  await page.getByRole('menuitem', { name: '复制 CSV 文本' }).click();
  await page.getByText('已复制 CSV 文本到剪贴板').waitFor();
  const collapsedCsv = await app.evaluate(({ clipboard }) => clipboard.readText());
  const collapsedParent = collapsedCsv.split('\n').find((line) => line.startsWith('数字订阅与云服务总览,1,'));
  assert.ok(collapsedParent?.includes('"¥1,272"'), 'CSV includes the collapsed parent’s visible annual cost');
  assert.ok(!collapsedCsv.includes('iCloud+ 2TB 家庭共享'), 'Hidden children are absent from this export');
  await page.screenshot({ path: path.join(shots, '33-collapsed-parent-csv.png') });
  await rootSubsRow.getByRole('button', { name: '展开子行' }).click();

  // 4. Kanban Board View + Review #9 (board export only includes the 3 visible cards) + TABLE-R12 unified 导出 dropdown
  await page.getByRole('tab', { name: '状态看板' }).click();
  await page.getByRole('region', { name: '日常整理示例 看板视图' }).waitFor();
  assert.equal(await page.getByRole('button', { name: '复制 MD' }).count(), 0, 'TABLE-R12: standalone 复制 MD button removed');
  await page.getByRole('button', { name: '导出' }).click();
  const exportMenu = page.getByRole('menu', { name: '导出当前视图' });
  await exportMenu.waitFor();
  await exportMenu.getByRole('menuitem', { name: /导出 CSV 文件/ }).waitFor();
  await exportMenu.getByRole('menuitem', { name: /复制 CSV 文本/ }).waitFor();
  await page.screenshot({ path: path.join(shots, '18-m1-export-dropdown-menu.png') });
  await exportMenu.getByRole('menuitem', { name: /复制 Markdown 表格/ }).click();
  await page.getByText('已复制 Markdown 表格到剪贴板').waitFor();
  const copiedBoardMd = await app.evaluate(({ clipboard }) => clipboard.readText());
  assert.ok(copiedBoardMd.includes('数字订阅与云服务总览'), '#9: board markdown contains root card');
  assert.ok(!copiedBoardMd.includes('1Password 个人版'), '#9: board markdown excludes unshown child rows');
  await page.screenshot({ path: path.join(shots, '04-board-view-light.png') });

  // Review #2: Convert '状态' from select -> text, verify human-readable labels ("长期保留"), survive restart, and convert back to select!
  await page.getByRole('tab', { name: '全部层级' }).click();
  await page.getByRole('button', { name: '字段与汇总' }).click();
  const colDlg = page.getByRole('dialog');
  await colDlg.locator('.tbl-col-rail-select').filter({ hasText: '状态' }).click();
  await colDlg.getByLabel('状态 类型').selectOption('text');
  await colDlg.getByRole('button', { name: '完成', exact: true }).click();
  await icloudRow.getByText('长期保留').waitFor();
  const statusTextCell = await icloudRow.locator('td.tbl-td').nth(2).innerText();
  assert.equal(statusTextCell.trim(), '长期保留', '#2: select->text displays label, never UUID');
  await page.screenshot({ path: path.join(shots, '07-review-type-change-preserved.png') });

  // 5. Create custom table, build hierarchy, inline tag creation & dark mode
  await page.getByRole('button', { name: '新建多层级表格' }).click();
  const createDlg = page.getByRole('dialog');
  await createDlg.getByLabel('表格名称').fill('数码采购与比价');
  await createDlg.getByLabel('目录分组（可选）').fill('装备升级');
  await createDlg.getByRole('button', { name: '创建表格' }).click();
  await page.getByRole('heading', { name: '数码采购与比价' }).waitFor();

  await page.getByText('第一条记录').dblclick();
  await page.getByLabel('编辑行标题').fill('Mac Studio 工作站升级');
  await page.getByLabel('编辑行标题').press('Enter');

  await page.locator('.tbl-add-row-btn').click();
  await page.getByLabel('编辑行标题').fill('27寸 5K 镜面显示器');
  await page.getByLabel('编辑行标题').press('Enter');

  const secondRow = page.locator('tr.tbl-row').filter({ hasText: '27寸 5K 镜面显示器' });
  await secondRow.locator('td.tbl-td').first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: /缩进为上一行子项/ }).click();
  await page.locator('.tbl-depth-1').filter({ hasText: '27寸 5K 镜面显示器' }).waitFor();

  const childCells = secondRow.locator('td.tbl-td');
  await childCells.nth(2).click();
  await page.getByPlaceholder('搜索或输入新选项回车创建…').fill('雷电5');
  await page.getByPlaceholder('搜索或输入新选项回车创建…').press('Enter');
  await page.keyboard.press('Escape');

  await childCells.nth(3).dblclick();
  await page.getByLabel('编辑 数值 / 预算').fill('7499');
  await page.getByLabel('编辑 数值 / 预算').press('Enter');

  const parentRow = page.locator('tr.tbl-row').filter({ hasText: 'Mac Studio 工作站升级' });
  await parentRow.getByText('¥7,499').waitFor();

  await page.getByRole('button', { name: '字段与汇总' }).click();
  await page.getByRole('dialog').waitFor();
  await page.screenshot({ path: path.join(shots, '05-columns-rollup-dialog-light.png') });
  await page.getByRole('button', { name: '完成', exact: true }).click();

  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'dark' });
  await page.evaluate(() => {
    document.documentElement.classList.add('no-transitions');
    document.documentElement.dataset.theme = 'dark';
    return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => {
      document.documentElement.classList.remove('no-transitions');
      r();
    })));
  });
  await parentRow.locator('td.tbl-td').first().click();
  await checkNoCspViolations();
  await page.screenshot({ path: path.join(shots, '06-custom-table-dark.png') });

  // 6. Restart app: verify #2 plain-text label survives restart AND round-trips back to select pill!
  await app.close();
  app = undefined;

  await launchApp('light');
  await page.locator('button.tbl-side-item').filter({ hasText: '日常整理示例' }).click();
  await page.locator('tr.tbl-row').filter({ hasText: 'iCloud+ 2TB 家庭共享' }).getByText('长期保留').waitFor();
  await page.getByRole('button', { name: '字段与汇总' }).click();
  await page.getByRole('dialog').locator('.tbl-col-rail-select').filter({ hasText: '状态' }).click();
  await page.getByRole('dialog').getByLabel('状态 类型').selectOption('select');
  await page.getByRole('dialog').getByRole('button', { name: '完成', exact: true }).click();
  await page.locator('tr.tbl-row').filter({ hasText: 'iCloud+ 2TB 家庭共享' }).locator('.tbl-tag').filter({ hasText: '长期保留' }).waitFor();

  // 6b. Tables V2 M1 (TABLE-R15..R17): Option manager, row/column/board drag-and-drop, cascade delete guard & ⌘Z / ⇧⌘Z undo-redo!
  // Clear earlier 2-level grouping on '全部层级' so free-rank row drag handles are enabled
  await page.getByRole('button', { name: /多级分组/ }).click();
  await page.getByRole('button', { name: '取消分组', exact: true }).click();
  await page.getByRole('button', { name: '收起', exact: true }).click();

  // TABLE-R17: Fine-grained option management (rename, recolor, add option)
  await page.getByRole('button', { name: '字段与汇总' }).click();
  const m1ColDlg = page.getByRole('dialog');
  await m1ColDlg.locator('.tbl-col-rail-select').filter({ hasText: '状态' }).click();
  const optNameInput = m1ColDlg.getByLabel('选项 长期保留 名称');
  await optNameInput.fill('主力保留');
  await optNameInput.press('Enter');
  await m1ColDlg.getByRole('group', { name: '选项 主力保留 配色' }).getByRole('button', { name: '设为青碧' }).click();
  await m1ColDlg.getByLabel('新增 状态 选项').fill('待观察');
  await m1ColDlg.getByRole('button', { name: '添加选项' }).click();
  await m1ColDlg.getByLabel('选项 待观察 名称').waitFor();
  await page.screenshot({ path: path.join(shots, '10-m1-options-manager.png') });
  await m1ColDlg.getByRole('button', { name: '完成', exact: true }).click();
  await page.locator('tr.tbl-row').filter({ hasText: 'iCloud+ 2TB 家庭共享' }).locator('.tbl-tag.tone-teal').filter({ hasText: '主力保留' }).waitFor();

  // TABLE-R16 & R15: Verify mid-drag visual indicators ('before' bold seam line & 'inside' child landing preview slot) + real dragTo!
  const readBookRow = page.locator('tr.tbl-row').filter({ hasText: 'Designing Data-Intensive' });
  const deskParentRow = page.locator('tr.tbl-row').filter({ hasText: '书桌人体工学升级清单' });
  const readDragHandle = readBookRow.getByRole('button', { name: '拖拽调整行顺序或层级' });

  // 1) Mid-drag 'before' preview: top 12% of deskParentRow -> bold horizontal line + leading dot above deskParentRow
  await readDragHandle.evaluate((el) => {
    const dt = new DataTransfer();
    el.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
  });
  await deskParentRow.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const dt = new DataTransfer();
    el.dispatchEvent(
      new DragEvent('dragover', {
        bubbles: true,
        cancelable: true,
        clientX: rect.left + 80,
        clientY: rect.top + 4,
        dataTransfer: dt,
      }),
    );
  });
  await deskParentRow.locator('.tbl-drop-seam.is-top').waitFor();
  await page.screenshot({ path: path.join(shots, '14-m1-drag-before-line.png') });

  // 2) Mid-drag 'inside' preview: middle 50% of deskParentRow -> dedicated child landing preview slot at end of deskParentRow's subtree!
  await deskParentRow.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const dt = new DataTransfer();
    el.dispatchEvent(
      new DragEvent('dragover', {
        bubbles: true,
        cancelable: true,
        clientX: rect.left + 80,
        clientY: rect.top + rect.height * 0.5,
        dataTransfer: dt,
      }),
    );
  });
  await page.locator('tr.tbl-drop-child-slot').waitFor();
  await page.screenshot({ path: path.join(shots, '15-m1-drag-child-preview.png') });
  await readDragHandle.evaluate((el) => {
    el.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true }));
  });

  // 3) Complete actual end-to-end dragTo drop -> verify item lands in the exact previewed child slot!
  await readBookRow.hover();
  await readDragHandle.dragTo(deskParentRow);
  await page.locator('.tbl-depth-1').filter({ hasText: 'Designing Data-Intensive' }).waitFor();
  await deskParentRow.locator('.tbl-subcount-badge').filter({ hasText: '3' }).waitFor();

  // Focus grid and press ⌘Z -> undoes row nesting; ⇧⌘Z -> redoes; toolbar Undo button -> undoes again
  await deskParentRow.locator('td.tbl-td').first().click();
  await page.keyboard.press('Meta+z');
  await page.locator('.tbl-depth-0').filter({ hasText: 'Designing Data-Intensive' }).waitFor();
  await page.keyboard.press('Meta+Shift+z');
  await page.locator('.tbl-depth-1').filter({ hasText: 'Designing Data-Intensive' }).waitFor();
  await page.getByRole('button', { name: '撤销上一步' }).click();
  await page.locator('.tbl-depth-0').filter({ hasText: 'Designing Data-Intensive' }).waitFor();

  // TABLE-R16: Verify full-height vertical drop seam + top dot during column drag AND real FLIP glide animation!
  const costHeader = page.locator('th.tbl-th').filter({ hasText: '年度开销' });
  const catHeader = page.locator('th.tbl-th').filter({ hasText: '分类' });

  await costHeader.evaluate((el) => {
    const dt = new DataTransfer();
    el.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
  });
  await catHeader.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const dt = new DataTransfer();
    el.dispatchEvent(
      new DragEvent('dragover', {
        bubbles: true,
        cancelable: true,
        clientX: rect.left + 12,
        clientY: rect.top + 16,
        dataTransfer: dt,
      }),
    );
  });
  await catHeader.locator('.tbl-col-drop-seam.is-left').waitFor();
  await page.screenshot({ path: path.join(shots, '16-m1-col-drag-vertical-line.png') });
  await costHeader.evaluate((el) => {
    el.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true }));
  });

  // Enable normal motion to verify WAAPI FLIP glide + settle pulse run cleanly with zero CSP violations!
  await page.emulateMedia({ reducedMotion: 'no-preference', colorScheme: 'light' });
  await costHeader.dragTo(catHeader, { targetPosition: { x: 14, y: 18 } });
  await page.locator('thead th.tbl-th').nth(1).filter({ hasText: '年度开销' }).waitFor();
  const animCount = await page.evaluate(() => document.getAnimations().length);
  assert.ok(animCount > 0, 'M1: triggers smooth FLIP / settle animations when reducedMotion is off');
  await checkNoCspViolations();
  await page.evaluate(() => new Promise((r) => setTimeout(r, 280)));
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });
  await page.screenshot({ path: path.join(shots, '11-m1-grid-drag-and-undo.png') });
  await page.getByRole('button', { name: '撤销上一步' }).click();
  await page.locator('thead th.tbl-th').nth(1).filter({ hasText: '分类' }).waitFor();

  // TABLE-R16: Kanban card drag across lanes + single-step atomic undo
  await page.getByRole('tab', { name: '状态看板' }).click();
  const deskCard = page.locator('.tbl-board-card').filter({ hasText: '书桌人体工学升级清单' });
  const keepLane = page.getByRole('region', { name: '主力保留', exact: true });
  const planLane = page.getByRole('region', { name: '待评估', exact: true });
  await deskCard.dragTo(keepLane, { sourcePosition: { x: 48, y: 18 }, targetPosition: { x: 120, y: 24 } });
  await keepLane.locator('.tbl-board-card').filter({ hasText: '书桌人体工学升级清单' }).waitFor();
  await page.screenshot({ path: path.join(shots, '12-m1-board-card-drag.png') });
  await page.getByRole('button', { name: '撤销上一步' }).click();
  await planLane.locator('.tbl-board-card').filter({ hasText: '书桌人体工学升级清单' }).waitFor();
  assert.equal(await keepLane.locator('.tbl-board-card').filter({ hasText: '书桌人体工学升级清单' }).count(), 0, 'M1: single undo reverts board card lane move');

  // TABLE-R18 & R15: Verify inline quick bar ONLY keeps '详情', and right-clicking ANY cell opens cell+row context menu!
  await page.getByRole('tab', { name: '全部层级' }).click();
  const subsParentRow = page.locator('tr.tbl-row').filter({ hasText: '数字订阅与云服务总览' });
  assert.equal(
    await subsParentRow.locator('.tbl-row-quick button').count(),
    1,
    'TABLE-R18: inline quick bar only retains the single 详情 button',
  );

  // Right-click on a non-title data cell ('状态' column, nth(2)) of subsParentRow
  await subsParentRow.locator('td.tbl-td').nth(2).click({ button: 'right' });
  const ctxMenu = page.getByRole('menu', { name: '数字订阅与云服务总览 右键菜单' });
  await ctxMenu.waitFor();
  await ctxMenu.getByRole('menuitem', { name: /选择「状态」标签/ }).waitFor();
  await ctxMenu.getByRole('menuitem', { name: /展开详情与备注/ }).waitFor();
  await ctxMenu.getByRole('menuitem', { name: /删除此行及子项/ }).waitFor();
  await page.screenshot({ path: path.join(shots, '17-m1-cell-row-context-menu.png') });

  // Verify cell-specific action ('复制单元格内容') works from the context menu
  await ctxMenu.getByRole('menuitem', { name: /复制单元格内容/ }).click();
  assert.equal(await app.evaluate(({ clipboard }) => clipboard.readText()), '主力保留');

  // Right-click on another cell ('年度开销', nth(4)) and trigger row delete -> cascade delete confirmation dialog!
  await subsParentRow.locator('td.tbl-td').nth(4).click({ button: 'right' });
  await page.getByRole('menuitem', { name: /删除此行及子项/ }).click();
  const cascadeDlg = page.getByRole('dialog');
  await cascadeDlg.getByText(/包含 4 个后代子条目/).waitFor();
  await page.screenshot({ path: path.join(shots, '13-m1-cascade-delete-guard.png') });
  await cascadeDlg.getByRole('button', { name: '确认级联删除（共 5 项）' }).click();
  await subsParentRow.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: '撤销上一步' }).click();
  await page.locator('tr.tbl-row').filter({ hasText: '数字订阅与云服务总览' }).getByText('¥1,272').waitFor();

  // TABLE-R19: Right-click column headers to configure rollup, open expanded option editor, and hide/unhide columns!
  const costTh = page.locator('th.tbl-th').filter({ hasText: '年度开销' });
  await costTh.click({ button: 'right' });
  const costHdrMenu = page.getByRole('menu', { name: '年度开销 列标题菜单' });
  await costHdrMenu.waitFor();
  await costHdrMenu.getByLabel('重命名列').waitFor();
  await costHdrMenu.getByRole('menuitem', { name: /汇总方式/ }).click();
  await costHdrMenu.getByRole('menuitemradio', { name: '均值' }).waitFor();
  await page.screenshot({ path: path.join(shots, '19-m1-header-context-menu.png') });
  await costHdrMenu.getByRole('menuitemradio', { name: '均值' }).click();
  await page.locator('tfoot').getByText('均值').waitFor();
  await page.getByRole('button', { name: '撤销上一步' }).click();
  await page.locator('tr.tbl-row').filter({ hasText: '数字订阅与云服务总览' }).getByText('¥1,272').waitFor();

  // Right-click select column ('状态') -> '管理选项与配色' opens ColumnsManagerDialog with '状态 选项管理' already expanded!
  await page.locator('th.tbl-th').filter({ hasText: '状态' }).click({ button: 'right' });
  await page.getByRole('menu', { name: '状态 列标题菜单' }).getByRole('menuitem', { name: /管理选项与配色/ }).click();
  const autoExpandedDlg = page.getByRole('dialog');
  await autoExpandedDlg.getByRole('region', { name: '状态 选项管理' }).waitFor();
  await autoExpandedDlg.getByRole('button', { name: '完成', exact: true }).click();

  // Right-click '简注' header to hide it, then right-click '标题 / 层级' header to unhide it!
  await page.locator('th.tbl-th').filter({ hasText: '简注' }).click({ button: 'right' });
  await page.getByRole('menu', { name: '简注 列标题菜单' }).getByRole('menuitem', { name: '在当前视图隐藏此列' }).click();
  assert.equal(await page.locator('th.tbl-th').filter({ hasText: '简注' }).count(), 0, 'TABLE-R19: hides column from header menu');
  await page.locator('th.tbl-th').filter({ hasText: '标题 / 层级' }).click({ button: 'right' });
  const titleHdrMenu = page.getByRole('menu', { name: '标题 / 层级 列标题菜单' });
  await titleHdrMenu.getByRole('menuitem', { name: /恢复已隐藏列/ }).click();
  await titleHdrMenu.getByRole('menuitem', { name: '显示「简注」' }).click();
  await page.locator('th.tbl-th').filter({ hasText: '简注' }).waitFor();

  // 6c. Tables V2 M2 (TABLE-R20..R22): Multi-row Shift selection + batch bar, ⌘V 2D TSV paste, CSV import, custom & scenario templates!
  await page.locator('.tbl-scroll-area').evaluate((el) => {
    el.scrollLeft = 0;
  });

  // 1) Multi-row Shift range selection (3 rows: iCloud+, 1Password, 流媒体) + Floating Batch Action Bar
  await page.getByLabel('选择 iCloud+ 2TB 家庭共享').click();
  await page.getByLabel('选择 流媒体会员续订复盘').click({ modifiers: ['Shift'] });
  const batchBar = page.getByRole('toolbar', { name: '批量行操作' });
  await batchBar.getByText('已选 3 行').waitFor();
  await batchBar.getByLabel('批量修改字段').selectOption({ label: '状态' });
  await batchBar.getByLabel('批量字段值').selectOption({ label: '主力保留' });
  await page.screenshot({ path: path.join(shots, '20-m2-multi-select-batch-bar.png') });
  await batchBar.getByRole('button', { name: '批量应用' }).click();
  await page
    .locator('tr.tbl-row')
    .filter({ hasText: '流媒体会员续订复盘' })
    .locator('.tbl-tag')
    .filter({ hasText: '主力保留' })
    .waitFor();
  await batchBar.getByRole('button', { name: '取消选择' }).click();
  await batchBar.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: '撤销上一步' }).click();
  await page
    .locator('tr.tbl-row')
    .filter({ hasText: '流媒体会员续订复盘' })
    .locator('.tbl-tag')
    .filter({ hasText: '待评估' })
    .waitFor();

  // 2) Grid ⌘V 2D TSV rectangular paste (auto-appending overflow row) + single-step ⌘Z undo!
  const lastBookRow = page.locator('tr.tbl-row').filter({ hasText: 'Designing Data-Intensive' });
  await lastBookRow.locator('td.tbl-td').first().click();
  await page.locator('.toast-dismiss').evaluateAll((buttons) => buttons.forEach((button) => button.click()));
  await page.locator('.toast').first().waitFor({ state: 'hidden' });
  const beforeOversizedPaste = await page.evaluate(async () => {
    const tables = await window.reiPanel.tables.list();
    const starter = tables.value.find((t) => t.name === '日常整理示例');
    return window.reiPanel.tables.get(starter.id);
  });
  assert.ok(beforeOversizedPaste.ok);
  await app.evaluate(({ clipboard }) =>
    clipboard.writeText(Array.from({ length: 5005 }, (_, i) => `订单 ${i + 1}`).join('\n')),
  );
  await page.keyboard.press('Meta+v');
  await page.getByText('剪贴板共 5,005 行，超过单次粘贴 5,000 行上限，请拆分后粘贴。').waitFor();
  const afterRejectedPaste = await page.evaluate((id) => window.reiPanel.tables.get(id), beforeOversizedPaste.value.id);
  assert.deepEqual(afterRejectedPaste, beforeOversizedPaste, 'Oversized paste leaves the saved table unchanged');
  await page.screenshot({ path: path.join(shots, '34-grid-paste-limit.png') });
  await app.evaluate(
    ({ clipboard }, tsv) => clipboard.writeText(tsv),
    '《Designing Data-Intensive Applications》重读笔记\t书影音清单\t主力保留\n家庭 NAS 备份校验\t桌面装备\t待评估',
  );
  await page.keyboard.press('Meta+v');
  await page.locator('tr.tbl-row').filter({ hasText: '家庭 NAS 备份校验' }).waitFor();
  await page.getByRole('button', { name: '撤销上一步' }).click();
  await page.locator('tr.tbl-row').filter({ hasText: '家庭 NAS 备份校验' }).waitFor({ state: 'detached' });

  // 3) CSV Import Dialog with live table preview & multi-level hierarchy reconstruction!
  await page.getByRole('button', { name: '导入 CSV' }).click();
  const csvDlg = page.getByRole('dialog');
  await csvDlg.getByLabel('CSV 文本内容').fill(
    [
      '标题,层级,分类,状态,年度开销',
      '家庭网络万兆升级,1,桌面装备,待评估,',
      '  万兆核心交换机,2,桌面装备,主力保留,"¥1,299"',
      '  Wi-Fi 7 吸顶 AP,2,桌面装备,待评估,¥699',
    ].join('\n'),
  );
  await csvDlg.getByRole('region', { name: 'CSV 解析预览' }).waitFor();
  await page.screenshot({ path: path.join(shots, '21-m2-csv-import-dialog.png') });
  await csvDlg.getByRole('button', { name: /追加 3 行到当前表/ }).click();
  await page.locator('tr.tbl-row').filter({ hasText: '家庭网络万兆升级' }).getByText('¥1,998').waitFor();
  await page.locator('.tbl-depth-1').filter({ hasText: '万兆核心交换机' }).waitFor();

  // 4) Save Current Table as Custom Template + Scenario Template Gallery!
  await page.getByRole('button', { name: '另存为模板' }).click();
  const saveTplDlg = page.getByRole('dialog');
  await saveTplDlg.getByLabel('模板名称').fill('个人综合订阅模板');
  await saveTplDlg.getByLabel('模板说明').fill('含多层级开销汇总与状态看板');
  await saveTplDlg.getByRole('button', { name: '保存模板' }).click();
  await saveTplDlg.waitFor({ state: 'hidden' });

  await page.getByRole('button', { name: '新建多层级表格' }).click();
  const tplGalleryDlg = page.getByRole('dialog');
  await tplGalleryDlg.getByText('个人综合订阅模板').waitFor();
  await tplGalleryDlg.getByRole('button', { name: /采购比价清单/ }).click();
  await page.screenshot({ path: path.join(shots, '22-m2-template-gallery-dialog.png') });
  await tplGalleryDlg.getByRole('button', { name: '创建表格' }).click();
  await page.getByRole('heading', { name: '采购比价清单' }).waitFor();
  await page.locator('tr.tbl-row').filter({ hasText: '人体工学办公椅选购' }).getByText('¥1,199').waitFor();

  // 6d. UX Polish & Bugfix Verification:
  // (1) Title header click sort without 'Invalid uuid', (2) View right-click menu without standalone delete button,
  // (3) Icon-only toolbar hover hints + clean split ColumnsManagerDialog, (4) Markdown text fields in the drawer,
  // (5) Click blank space outside cells to clear focus ring, (6) Right-aligned numeric rollups & footer summary!
  await page.locator('button.tbl-side-item').filter({ hasText: '日常整理示例' }).click();
  await page.getByRole('heading', { name: '日常整理示例' }).waitFor();

  // (1) Click '标题 / 层级' header: cycle ascending -> descending -> none with zero 'Invalid uuid' error toast!
  const titleHeaderTh = page.locator('th.tbl-col-title');
  await titleHeaderTh.locator('.tbl-th-btn').click();
  assert.equal(await titleHeaderTh.getAttribute('aria-sort'), 'ascending', 'Title header sorts ascending');
  assert.equal(await page.getByText(/Invalid uuid/i).count(), 0, 'Must never throw Invalid uuid on title sort');
  await titleHeaderTh.locator('.tbl-th-btn').click();
  assert.equal(await titleHeaderTh.getAttribute('aria-sort'), 'descending', 'Title header sorts descending');
  await titleHeaderTh.locator('.tbl-th-btn').click();
  assert.equal(await titleHeaderTh.getAttribute('aria-sort'), 'none', 'Title header third click resets sort');

  // (2) Standalone '删除此视图' button removed; view right-click menu duplicates & deletes view!
  assert.equal(
    await page.locator('.tbl-views-row').getByRole('button', { name: '删除此视图' }).count(),
    0,
    'Standalone 删除此视图 button removed from views row',
  );
  await page.getByRole('tab', { name: '全部层级' }).click({ button: 'right' });
  const viewCtxMenu = page.getByRole('menu', { name: '全部层级 视图菜单' });
  await viewCtxMenu.waitFor();
  await page.screenshot({ path: path.join(shots, '23-ux-view-context-menu.png') });
  await viewCtxMenu.getByRole('menuitem', { name: '复制此视图' }).click();
  const dupTab = page.getByRole('tab', { name: '全部层级 副本' });
  await dupTab.waitFor();
  await dupTab.click({ button: 'right' });
  await page.getByRole('menu', { name: '全部层级 副本 视图菜单' }).getByRole('menuitem', { name: '删除此视图' }).click();
  assert.equal(await dupTab.count(), 0, 'Duplicated view deleted via right-click menu');

  // (3) Icon-only toolbar hover hint + clean two-pane split ColumnsManagerDialog
  await page.getByRole('button', { name: '筛选条件' }).hover();
  await page.locator('.icon-button-hint').filter({ hasText: '筛选条件' }).waitFor();
  await page.getByRole('button', { name: '字段与汇总' }).click();
  const splitColDlg = page.getByRole('dialog');
  await splitColDlg.locator('.tbl-col-rail-select').filter({ hasText: '年度开销' }).click();
  await page.screenshot({ path: path.join(shots, '24-ux-columns-split-dialog.png') });
  await splitColDlg.getByRole('button', { name: '完成', exact: true }).click();

  // (6) Verify leaf numbers and parent auto-rollup numbers share the exact same right alignment axis!
  const leafNumBox = await page
    .locator('tr.tbl-row')
    .filter({ hasText: 'iCloud+ 2TB 家庭共享' })
    .locator('.tbl-cell-num .num')
    .last()
    .boundingBox();
  const rollupNumBox = await page
    .locator('tr.tbl-row')
    .filter({ hasText: '家庭网络万兆升级' })
    .locator('.tbl-num-rollup-val')
    .boundingBox();
  assert.ok(leafNumBox && rollupNumBox, 'Leaf and parent rollup number elements are visible');
  assert.ok(
    Math.abs((leafNumBox.x + leafNumBox.width) - (rollupNumBox.x + rollupNumBox.width)) <= 2,
    `Leaf right edge (${leafNumBox.x + leafNumBox.width}) and rollup right edge (${rollupNumBox.x + rollupNumBox.width}) must align`,
  );

  await verifyTextFieldDrawer();
  const icloudCheckRow = page.locator('tr.tbl-row').filter({ hasText: 'iCloud+ 2TB 家庭共享' });

  // (5) Click blank area outside cells clears the focused cell border highlight!
  await icloudCheckRow.locator('td.tbl-td').nth(1).click();
  assert.equal(await page.locator('td.tbl-td.is-focused').count(), 1, 'Cell becomes focused on click');
  await icloudCheckRow.locator('td.tbl-col-tail').click();
  assert.equal(await page.locator('td.tbl-td.is-focused').count(), 0, 'Clicking blank tail area clears cell focus');

  // 6e. Tables V2 M3 (TABLE-R23..R25): Rating stars, zero-inline-style progress bar, formula column & board leaf/all row scopes!
  await page.getByRole('button', { name: '字段与汇总' }).click();
  const m3Dlg = page.getByRole('dialog');

  // Add '推荐指数' (rating)
  await m3Dlg.getByLabel('新字段名称').fill('推荐指数');
  await m3Dlg.getByLabel('新字段类型').selectOption('rating');
  await m3Dlg.getByRole('button', { name: '新增字段' }).click();

  // Add '配置进度' (number -> progress + avg rollup)
  await m3Dlg.getByLabel('新字段名称').fill('配置进度');
  await m3Dlg.getByLabel('新字段类型').selectOption('number');
  await m3Dlg.getByRole('button', { name: '新增字段' }).click();
  await m3Dlg.getByRole('group', { name: '配置进度 数字格式' }).getByRole('button', { name: '进度条 (%)' }).click();
  await m3Dlg.getByLabel('配置进度 汇总方式').selectOption('avg');

  // Add '折合月均' (formula -> currency + round({年度开销} / 12, 2))
  await m3Dlg.getByLabel('新字段名称').fill('折合月均');
  await m3Dlg.getByLabel('新字段类型').selectOption('formula');
  await m3Dlg.getByRole('button', { name: '新增字段' }).click();
  await m3Dlg.getByRole('group', { name: '折合月均 数字格式' }).getByRole('button', { name: '金额 (¥)' }).click();
  await m3Dlg.getByLabel('折合月均 公式表达式').fill('round({年度开销} / 12, 2)');
  await m3Dlg.getByRole('button', { name: '保存公式' }).click();
  await page.screenshot({ path: path.join(shots, '28-m3-formula-column-inspector.png') });
  await m3Dlg.getByRole('button', { name: '完成', exact: true }).click();

  // Click stars directly in grid & fill progress percentages, then scroll right to view all 3 new M3 columns!
  const onePwdRow = page.locator('tr.tbl-row').filter({ hasText: '1Password 个人版' });
  await icloudCheckRow.getByRole('button', { name: '推荐指数 5 星' }).scrollIntoViewIfNeeded();
  await icloudCheckRow.getByRole('button', { name: '推荐指数 5 星' }).click();
  await onePwdRow.getByRole('button', { name: '推荐指数 4 星' }).click();
  await page.locator('tr.tbl-row').filter({ hasText: '数字订阅与云服务总览' }).getByText('★ 4.5').waitFor();

  const progColId = await page.locator('th.tbl-th').filter({ hasText: '配置进度' }).getAttribute('data-col-id');
  await icloudCheckRow.locator(`td[data-cell-col="${progColId}"]`).dblclick();
  await page.getByLabel('编辑 配置进度').fill('80');
  await page.getByLabel('编辑 配置进度').press('Enter');
  await onePwdRow.locator(`td[data-cell-col="${progColId}"]`).dblclick();
  await page.getByLabel('编辑 配置进度').fill('100');
  await page.getByLabel('编辑 配置进度').press('Enter');

  // Verify formula column evaluated values & parent rollup ('¥68', '¥21.5', parent '¥106')
  await page.locator('th.tbl-th').filter({ hasText: '折合月均' }).scrollIntoViewIfNeeded();
  await icloudCheckRow.getByText('¥68').waitFor();
  await onePwdRow.getByText('¥21.5').waitFor();
  await page.locator('tr.tbl-row').filter({ hasText: '数字订阅与云服务总览' }).getByText('¥106').waitFor();
  await page.locator('.tbl-col-tail').first().click();
  await checkNoCspViolations();
  await page.screenshot({ path: path.join(shots, '27-m3-rating-progress-formula-grid.png') });

  // TABLE-R23: Switch to Kanban board view -> switch scope to '末级子项' -> verify parent crumbs & export sync!
  await page.getByRole('tab', { name: '状态看板' }).click();
  const scopeGroup = page.getByRole('group', { name: '看板卡片层级粒度' });
  await scopeGroup.waitFor();
  await scopeGroup.getByRole('button', { name: '末级子项' }).click();
  await page.locator('.tbl-board-card').filter({ hasText: 'iCloud+ 2TB 家庭共享' }).locator('.tbl-board-crumb').filter({ hasText: '数字订阅与云服务总览' }).waitFor();
  assert.equal(
    await page.locator('.tbl-board-card-title').filter({ hasText: '数字订阅与云服务总览' }).count(),
    0,
    'TABLE-R23: parent container card hidden in leaf scope',
  );
  await page.getByRole('button', { name: '导出' }).click();
  await page.getByRole('menu', { name: '导出当前视图' }).getByRole('menuitem', { name: /复制 Markdown 表格/ }).click();
  await page.getByText('已复制 Markdown 表格到剪贴板').waitFor();
  const leafBoardMd = await app.evaluate(({ clipboard }) => clipboard.readText());
  assert.ok(
    leafBoardMd.includes('1Password 个人版') && !leafBoardMd.includes('| 数字订阅与云服务总览 |'),
    'TABLE-R23: board Markdown export matches leaf scope',
  );
  await page.screenshot({ path: path.join(shots, '29-m3-board-leaf-scope.png') });

  // 6f. Tables V2 M4 (TABLE-R27 & R28): Send table row to Today tasks + 190-row viewport virtualization!
  await page.getByRole('tab', { name: '全部层级' }).click();
  await icloudCheckRow.locator('td.tbl-td').first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: '转今日待办' }).click();
  await page.getByText('已转入今日待办：数字订阅与云服务总览：iCloud+ 2TB 家庭共享').waitFor();

  await page.evaluate(async () => {
    await window.reiPanel.navigation.set('today', true);
  });
  await page.getByRole('button', { name: '今日', exact: true }).click();
  await page.getByText('数字订阅与云服务总览：iCloud+ 2TB 家庭共享').waitFor();
  await page.evaluate(() => new Promise((r) => setTimeout(r, 220)));
  await page.screenshot({ path: path.join(shots, '30-m4-row-sent-to-today.png') });

  // Switch back to Tables -> append 180 rows -> verify viewport virtualization (< 60 DOM rows out of 192 total)!
  await page.getByRole('button', { name: '表格', exact: true }).click();
  await page.getByRole('button', { name: '导入 CSV' }).click();
  const bigCsvDlg = page.getByRole('dialog');
  const bulkLines = ['标题,分类,年度开销'];
  for (let i = 1; i <= 180; i++) {
    bulkLines.push(`大表虚拟滚动测项 #${String(i).padStart(3, '0')},桌面装备,${i * 10}`);
  }
  await bigCsvDlg.getByLabel('CSV 文本内容').fill(bulkLines.join('\n'));
  await bigCsvDlg.getByRole('button', { name: /追加 180 行到当前表/ }).click();
  await page.locator('tfoot').getByText('共 192 项').waitFor();

  const fullScrollHeight = await page.locator('.tbl-scroll-area').evaluate((el) => {
    el.scrollLeft = 0;
    el.scrollTop = 2660;
    return el.scrollHeight;
  });
  assert.ok(fullScrollHeight > 6800, `TABLE-R28: virtualized scrollHeight (${fullScrollHeight}) preserves full 192-row height`);
  await page.locator('tr.tbl-virtual-spacer.is-top').waitFor({ state: 'attached' });
  await page.locator('tr.tbl-virtual-spacer.is-bottom').waitFor({ state: 'attached' });
  const domRowCount = await page.locator('tr.tbl-row[data-row-id]').count();
  assert.ok(domRowCount > 0 && domRowCount < 60, `TABLE-R28: virtualized DOM row count (${domRowCount}) stays well below 192`);
  await page.locator('tr.tbl-row').filter({ hasText: '大表虚拟滚动测项 #065' }).waitFor();
  await checkNoCspViolations();
  await page.screenshot({ path: path.join(shots, '31-m4-virtual-scroll-grid.png') });

  // 7. Also verify Git Stash UI for Review #4 (dual ^2 staged snapshot) & #11 (missing empty .gitkeep) with real screenshots!
  const gitEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
  };
  execFileSync('git', ['init', '-q', '-b', 'main', repoRoot], { env: gitEnv });
  await writeFile(path.join(repoRoot, 'app.env'), 'KEY=base\n');
  execFileSync('git', ['-C', repoRoot, 'add', 'app.env'], { env: gitEnv });
  execFileSync('git', ['-C', repoRoot, 'commit', '-qm', 'init'], { env: gitEnv });

  // Stash 1: empty `.gitkeep` via `git stash -u` (#11)
  await writeFile(path.join(repoRoot, '.gitkeep'), '');
  execFileSync('git', ['-C', repoRoot, 'stash', 'push', '-u', '-qm', 'empty-gitkeep'], { env: gitEnv });

  // Stash 0: staged A + worktree B, then restore only B to worktree (#4)
  await writeFile(path.join(repoRoot, 'app.env'), 'KEY=staged-A\n');
  execFileSync('git', ['-C', repoRoot, 'add', 'app.env'], { env: gitEnv });
  await writeFile(path.join(repoRoot, 'app.env'), 'KEY=worktree-B\n');
  execFileSync('git', ['-C', repoRoot, 'stash', 'push', '-qm', 'dual-staged-A-wt-B'], { env: gitEnv });
  await writeFile(path.join(repoRoot, 'app.env'), 'KEY=worktree-B\n');

  // Register repo via Projects -> Git tab and verify #4 & #11 in the real Git Stash UI!
  await page.evaluate(async () => {
    await window.reiPanel.navigation.set('projects', true);
  });
  await app.evaluate(({ dialog }, targetPath) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [targetPath] });
  }, repoRoot);
  await createProject('Git Stash 复核');
  await verifyLinkedTableDialog();

  await page.getByRole('tab', { name: 'Git', exact: true }).click();
  await page.getByRole('button', { name: '登记仓库' }).click();
  await page.locator('.git-scm-card').waitFor();

  await page.getByRole('tab', { name: /暂存栈|Stashes/ }).click();
  // #4: dual-staged-A-wt-B must show 冲突差异 (NOT 已一致, and NO 清理已一致 button!)
  const dualStashRow = page.locator('.git-stash-row').filter({ hasText: 'dual-staged-A-wt-B' });
  await dualStashRow.waitFor();
  await dualStashRow.getByText('冲突差异').waitFor();
  assert.equal(await page.getByRole('button', { name: /清理已一致/ }).count(), 0, '#4: must not allow batch cleaning unapplied ^2 stash');
  await dualStashRow.click();
  await page.getByText(/请切换到「已暂存」查看独立暂存改动/).waitFor();
  await page.screenshot({ path: path.join(shots, '08-git-dual-stash-fixed.png') });

  // #11: empty-gitkeep must state 待恢复新增空文件, NOT 已在当前工作区生效!
  const emptyStashRow = page.locator('.git-stash-row').filter({ hasText: 'empty-gitkeep' });
  await emptyStashRow.click();
  await page.getByText(/待恢复新增空文件/).waitFor();
  await page.screenshot({ path: path.join(shots, '09-git-empty-gitkeep-fixed.png') });

  await checkNoCspViolations();
  console.log('Tables & Review ca2b482 E2E smoke test passed. Screenshots saved to:', shots);
}

try {
  await mkdir(shots, { recursive: true });
  await launchApp('light');
  if (textFieldOnly) {
    await setWindowSize(1460, 920);
    await verifyTextFieldDrawer();
    await verifyTextFieldLimits();
  } else if (process.argv.includes('--project-table-only')) {
    await page.evaluate(() => window.reiPanel.navigation.set('projects', true));
    await createProject('桌面工作台');
    await verifyLinkedTableDialog();
    console.log('Project table dialog E2E passed. Screenshots saved to:', shots);
  } else {
    await runTablesSmoke();
  }
} finally {
  if (app) await app.close().catch(() => {});
  await rm(profile, { recursive: true, force: true });
  await rm(repoRoot, { recursive: true, force: true });
}
