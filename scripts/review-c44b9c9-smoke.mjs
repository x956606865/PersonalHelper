import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron } from 'playwright-core';

const profile = await mkdtemp(path.join(tmpdir(), 'rei-review-c44b9c9-'));
const repoRoot = await mkdtemp(path.join(tmpdir(), 'rei-review-git-'));
const shots = process.env.REI_REVIEW_SHOTS ?? path.resolve('.cache/review-c44b9c9-shots');
const executablePath = path.resolve(
  `out/Rei 工作台-darwin-${process.arch}/Rei 工作台.app/Contents/MacOS/reiPanel`,
);

let app;
let page;
const cspViolations = [];

async function checkNoCspViolations() {
  const found = await page.evaluate(() => window.__cspViolations ?? []);
  cspViolations.push(...found);
  assert.deepEqual(cspViolations, [], `Expected zero CSP violations, got: ${cspViolations.join(', ')}`);
}

try {
  await mkdir(shots, { recursive: true });
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;

  app = await _electron.launch({
    executablePath,
    env,
    args: [`--core-user-data=${profile}`, '--use-mock-keychain'],
  });
  page = await app.firstWindow();
  page.setDefaultTimeout(12000);
  const win = await app.browserWindow(page);
  await win.evaluate((w) => w.setContentSize(1280, 820));
  await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' });
  await page.evaluate(() => {
    window.__cspViolations = [];
    document.addEventListener('securitypolicyviolation', (e) => {
      if (e.violatedDirective.startsWith('style-src') || e.violatedDirective.startsWith('img-src')) {
        window.__cspViolations.push(`${e.violatedDirective}:${e.blockedURI}`);
      }
    });
  });

  await page.getByRole('button', { name: '表格', exact: true }).click();
  await page.getByRole('heading', { name: '日常整理示例' }).waitFor();
  await page.getByText('¥1,272').first().waitFor();

  // 1) #3: Select ¥816 cell on iCloud row, open header rename menu on '年度开销',
  // press Backspace & Meta+Backspace -> ¥816 and iCloud row MUST stay 100% intact!
  const icloudRow = page.locator('tr.tbl-row').filter({ hasText: 'iCloud+ 2TB 家庭共享' });
  const costColId = await page.locator('th.tbl-th').filter({ hasText: '年度开销' }).getAttribute('data-col-id');
  const icloudCostTd = icloudRow.locator(`td[data-cell-col="${costColId}"]`);
  await icloudCostTd.click();
  assert.equal((await icloudCostTd.innerText()).trim(), '¥816');

  await page.locator('th.tbl-th').filter({ hasText: '年度开销' }).click({ button: 'right' });
  const headerMenu = page.getByRole('menu', { name: '年度开销 列标题菜单' });
  await headerMenu.waitFor();
  const renameInput = headerMenu.getByLabel('重命名列');
  await renameInput.focus();
  await page.keyboard.press('Backspace');
  assert.equal(await renameInput.inputValue(), '年度开', '#3: Backspace edits column rename input');
  await page.keyboard.press('Meta+Backspace');
  await renameInput.fill('年度预算');
  await page.screenshot({ path: path.join(shots, '01-header-rename-keys-safe.png') });
  await renameInput.press('Enter');

  await page.locator('th.tbl-th').filter({ hasText: '年度预算' }).waitFor();
  assert.equal(await page.locator('tr.tbl-row').count(), 8, '#3: all 8 rows remain intact after Meta+Backspace in rename input');
  assert.equal((await icloudCostTd.innerText()).trim(), '¥816', '#3: ¥816 cell remains intact after Backspace in rename input');

  // Also verify #3 row/cell menu Enter on '复制单元格内容' does NOT toggle checkbox cell!
  const checkColId = await page.locator('th.tbl-th').filter({ hasText: '核对完成' }).getAttribute('data-col-id');
  const icloudCheckTd = icloudRow.locator(`td[data-cell-col="${checkColId}"]`);
  const beforeChecked = await icloudCheckTd.getByRole('checkbox').getAttribute('aria-checked');
  await icloudCheckTd.click({ button: 'right' });
  const rowMenu = page.getByRole('menu', { name: /iCloud\+ 2TB 家庭共享 右键菜单/ });
  const copyItem = rowMenu.getByRole('menuitem', { name: '复制单元格内容' });
  await copyItem.focus();
  await page.keyboard.press('Enter');
  await rowMenu.waitFor({ state: 'hidden' });
  assert.equal(
    await icloudCheckTd.getByRole('checkbox').getAttribute('aria-checked'),
    beforeChecked,
    '#3: pressing Enter on context menu item must not toggle underlying grid checkbox',
  );

  // #4: Reject over-limit text in the drawer and keep the draft available for correction.
  const tds = icloudRow.locator('td.tbl-td');
  const tdCount = await tds.count();
  await tds.nth(tdCount - 2).dblclick();
  const drawer = page.getByRole('complementary', { name: '行详情' });
  const field = drawer.getByRole('group', { name: '简注', exact: true });
  const longArea = field.getByRole('textbox', { name: '编辑 简注' });
  await longArea.press('Meta+a');
  await page.keyboard.insertText('文'.repeat(4020));
  await field.getByRole('button', { name: '保存' }).click();
  await field.getByRole('alert').waitFor();
  assert.ok((await longArea.innerText()).includes('文'.repeat(4020)), '#4: draft stays editable after rejected save');
  await page.screenshot({ path: path.join(shots, '02-longtext-overlimit-draft-kept.png') });
  await longArea.press('Meta+a');
  await page.keyboard.insertText('已精简保留的长文说明');
  await field.getByRole('button', { name: '保存' }).click();
  await drawer.getByRole('button', { name: '收起详情抽屉' }).click();
  await icloudRow.getByText('已精简保留的长文说明').waitFor();

  // 3) #21: Group by '分类', collapse middle group, Shift-click across collapsed group -> selects ONLY 2 visible rows!
  await page.locator('th.tbl-th').filter({ hasText: '分类' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: '按此列分组' }).click();
  const groupButtons = page.locator('button.tbl-group-toggle');
  assert.ok((await groupButtons.count()) >= 3, 'renders >= 3 category groups');
  // Collapse the 2nd group (middle group)
  await groupButtons.nth(1).click();
  assert.equal(await groupButtons.nth(1).getAttribute('aria-expanded'), 'false');

  // Find the exact row BEFORE the collapsed '桌面装备' group ('流媒体会员续订复盘') and AFTER ('Designing Data-Intensive')
  const rowBeforeCollapsed = page.locator('tr.tbl-row').filter({ hasText: '流媒体会员续订复盘' });
  const rowAfterCollapsed = page.locator('tr.tbl-row').filter({ hasText: 'Designing Data-Intensive' });
  await rowBeforeCollapsed.getByRole('checkbox', { name: /^选择 / }).click();
  await rowAfterCollapsed.getByRole('checkbox', { name: /^选择 / }).click({ modifiers: ['Shift'] });
  await page.getByText('已选 2 行').waitFor();
  await page.screenshot({ path: path.join(shots, '03-collapsed-group-shift-select.png') });
  await page.getByRole('button', { name: '取消选择' }).click();

  // Ungroup back to tree view
  await page.locator('th.tbl-th').filter({ hasText: '分类' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: '取消按此列分组' }).click();

  // 4) #18: Leaf board scope cross-parent hover shows NO false reorder seam; same-parent hover shows card drop seam!
  await page.getByRole('tab', { name: '状态看板' }).click();
  await page.getByRole('group', { name: '看板卡片层级粒度' }).getByRole('button', { name: '末级子项' }).click();
  const icloudCard = page.locator('article.tbl-board-card').filter({ hasText: 'iCloud+ 2TB 家庭共享' });
  const onePwdCard = page.locator('article.tbl-board-card').filter({ hasText: '1Password 个人版' });
  const bookCard = page.locator('article.tbl-board-card').filter({ hasText: 'Designing Data-Intensive' });
  // Move bookCard into same lane as icloudCard ('长期保留') first so two different parents share one lane
  const keepLane = page.getByRole('region', { name: '长期保留', exact: true });
  await bookCard.dragTo(keepLane, { sourcePosition: { x: 40, y: 18 }, targetPosition: { x: 120, y: 24 } });
  await keepLane.locator('article.tbl-board-card').filter({ hasText: 'Designing Data-Intensive' }).waitFor();

  // Drag bookCard (parentId = null) over icloudCard (parentId = 数字订阅) in SAME lane -> NO false .tbl-board-drop-line!
  const bookInKeep = keepLane.locator('article.tbl-board-card').filter({ hasText: 'Designing Data-Intensive' });
  await bookInKeep.evaluate((el) => {
    const dt = new DataTransfer();
    el.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
  });
  await icloudCard.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const dt = new DataTransfer();
    el.dispatchEvent(
      new DragEvent('dragover', {
        bubbles: true,
        cancelable: true,
        clientX: rect.left + 40,
        clientY: rect.top + 6,
        dataTransfer: dt,
      }),
    );
  });
  assert.equal(
    await keepLane.locator('.tbl-board-drop-line').count(),
    0,
    '#18: cross-parent hover in same lane must not show false reorder drop line',
  );
  await bookInKeep.evaluate((el) => el.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true })));

  // Now drag onePwdCard (same parent as icloudCard!) over icloudCard -> shows .tbl-board-drop-line!
  await onePwdCard.evaluate((el) => {
    const dt = new DataTransfer();
    el.dispatchEvent(new DragEvent('dragstart', { bubbles: true, cancelable: true, dataTransfer: dt }));
  });
  await icloudCard.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    const dt = new DataTransfer();
    el.dispatchEvent(
      new DragEvent('dragover', {
        bubbles: true,
        cancelable: true,
        clientX: rect.left + 40,
        clientY: rect.top + 6,
        dataTransfer: dt,
      }),
    );
  });
  await icloudCard.locator('.tbl-board-drop-line.is-before').waitFor();
  await page.screenshot({ path: path.join(shots, '04-leaf-board-honest-drop-seam.png') });
  await onePwdCard.evaluate((el) => el.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true })));

  // 5) #8, #12, #19 & #20: CSV >5,000 alert, >1,000 template label, virtual scroll draft preservation, and Esc + ⌘V safety!
  await page.getByRole('tab', { name: '全部层级' }).click();
  await page.getByRole('button', { name: '导入 CSV' }).click();
  const csvDlg = page.getByRole('dialog', { name: '导入 CSV / TSV 数据' });
  const over5005Path = path.join(profile, 'orders-5005.csv');
  await writeFile(
    over5005Path,
    ['标题,年度预算', ...Array.from({ length: 5005 }, (_, i) => `超限订单-${i + 1},${i + 1}`)].join('\n'),
  );
  await csvDlg.getByLabel('选择 CSV 文件').setInputFiles(over5005Path);
  await csvDlg.getByRole('alert').waitFor();
  assert.match(await csvDlg.getByRole('alert').innerText(), /5,005/);
  assert.equal(await csvDlg.getByRole('button', { name: /追加 .* 行到当前表/ }).isDisabled(), true);
  await page.screenshot({ path: path.join(shots, '05-csv-over5000-alert.png') });

  // Append 1,050 valid rows via CSV file so table has >1,000 rows (1,058 total) to verify #12 & #20!
  const valid1050Path = path.join(profile, 'valid-1050.csv');
  await writeFile(
    valid1050Path,
    ['标题,年度预算', ...Array.from({ length: 1050 }, (_, i) => `批量压测行 #${i + 1},${i + 10}`)].join('\n'),
  );
  await csvDlg.getByLabel('选择 CSV 文件').setInputFiles(valid1050Path);
  await csvDlg.getByRole('button', { name: '追加 1050 行到当前表' }).click();
  await page.locator('tfoot').getByText('共 1058 项').waitFor();

  // #12: SaveTemplateDialog honestly states "前 1,000 行" when rowCount > 1,000
  await page.getByRole('button', { name: '另存为模板' }).click();
  const tplDlg = page.getByRole('dialog', { name: '将当前表另存为模板' });
  await tplDlg.getByText(/同时保留前 1,000 行数据作为模板示例行（当前共 1,058 行/).waitFor();
  await page.screenshot({ path: path.join(shots, '06-save-template-1000-cap-label.png') });
  await tplDlg.getByRole('button', { name: '取消' }).click();

  // #20: Edit text cell in row 0, scroll 2,950px down (unmounting row 0), scroll back to 0 -> draft survives!
  const firstRow = page.locator('tr.tbl-row').first();
  const firstRowTitleBefore = await firstRow.locator('.tbl-row-title-text').innerText();
  const firstRowTds = firstRow.locator('td.tbl-td');
  await firstRowTds.nth((await firstRowTds.count()) - 2).dblclick();
  await longArea.press('Meta+a');
  await page.keyboard.insertText('跨虚拟滚动 2950px 草稿完好保留');
  await page.locator('.tbl-scroll-area').evaluate(el => { el.scrollTop = 2950; });
  await firstRow.getByText(firstRowTitleBefore, { exact: true }).waitFor({ state: 'hidden' });
  await page.locator('.tbl-scroll-area').evaluate(el => { el.scrollTop = 0; });
  assert.ok((await longArea.innerText()).includes('跨虚拟滚动 2950px 草稿完好保留'), '#20: text draft preserved across virtual scroll');
  await page.screenshot({ path: path.join(shots, '07-virtual-scroll-draft-preserved.png') });
  await field.getByRole('button', { name: '取消' }).click();
  await drawer.getByRole('button', { name: '收起详情抽屉' }).click();
  await page.locator('.tbl-grid-surface').focus();

  // #19: Press Escape so activeCell is null, then dispatch paste ('SHOULD-NOT-OVERWRITE') -> row 0 title stays intact!
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('td.tbl-td.is-focused').count(), 0);
  await page.locator('.tbl-grid-surface').evaluate((el) => {
    const dt = new DataTransfer();
    dt.setData('text/plain', 'SHOULD-NOT-OVERWRITE');
    el.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData: dt }));
  });
  assert.equal(
    await page.locator('tr.tbl-row').first().locator('.tbl-row-title-text').innerText(),
    firstRowTitleBefore,
    '#19: paste with no activeCell must not overwrite first row title',
  );

  // 6) #13 & Pre-existing P1: Git Stashes index-only sync parity + sidebar single-stash drop requireSynced guard!
  const gitEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.com',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.com',
  };
  execFileSync('git', ['init', '-q', '-b', 'main', repoRoot], { env: gitEnv });
  await writeFile(path.join(repoRoot, 'service.conf'), 'PORT=8080\n');
  execFileSync('git', ['-C', repoRoot, 'add', 'service.conf'], { env: gitEnv });
  execFileSync('git', ['-C', repoRoot, 'commit', '-qm', 'init service.conf'], { env: gitEnv });

  // Create index-only stash and restore it with `git stash apply --index`
  await writeFile(path.join(repoRoot, 'service.conf'), 'PORT=9090\n');
  execFileSync('git', ['-C', repoRoot, 'add', 'service.conf'], { env: gitEnv });
  await writeFile(path.join(repoRoot, 'service.conf'), 'PORT=8080\n');
  execFileSync('git', ['-C', repoRoot, 'stash', 'push', '-qm', 'index-only-port-9090'], { env: gitEnv });
  execFileSync('git', ['-C', repoRoot, 'stash', 'apply', '--index', '-q', 'stash@{0}'], { env: gitEnv });

  await page.evaluate(async () => {
    await window.reiPanel.navigation.set('projects', true);
  });
  await app.evaluate(({ dialog }, targetPath) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [targetPath] });
  }, repoRoot);
  await page.getByRole('button', { name: '项目', exact: true }).click();
  await page.getByRole('button', { name: '新建项目', exact: true }).click();
  const projDlg = page.getByRole('dialog', { name: '新建项目' });
  await projDlg.getByLabel('名称', { exact: true }).fill('Stash 同步守卫验证');
  await projDlg.getByRole('button', { name: '创建项目', exact: true }).click();
  await projDlg.waitFor({ state: 'hidden' });

  await page.getByRole('tab', { name: 'Git', exact: true }).click();
  await page.getByRole('button', { name: '登记仓库' }).click();
  await page.locator('.git-scm-card').waitFor();
  await page.getByRole('tab', { name: /暂存栈|Stashes/ }).click();

  // #13: Sidebar stash row shows '已一致' for applied index-only stash!
  const stashRow = page.locator('.git-stash-row').filter({ hasText: 'index-only-port-9090' });
  await stashRow.waitFor();
  await stashRow.getByText('已一致').waitFor();
  await stashRow.hover();
  await stashRow.getByRole('button', { name: /丢弃/ }).click();

  const dropDlg = page.getByRole('dialog', { name: /丢弃 stash@\{0\}/ });
  await dropDlg.getByText(/全部改动均已在当前工作区生效/).waitFor();
  await page.screenshot({ path: path.join(shots, '08-git-stash-sidebar-synced-confirm.png') });

  // Pre-existing P1: Revert staged index externally BEFORE clicking '确认丢弃' -> must reject and preserve stash!
  execFileSync('git', ['-C', repoRoot, 'reset', '-q', 'HEAD', '--', 'service.conf'], { env: gitEnv });
  await dropDlg.getByRole('button', { name: '确认丢弃' }).click();
  assert.match(
    execFileSync('git', ['-C', repoRoot, 'stash', 'list'], { encoding: 'utf8', env: gitEnv }),
    /index-only-port-9090/,
    'Pre-existing P1: sidebar single-stash drop with synced prompt must block when index reverted before confirm',
  );
  await page.screenshot({ path: path.join(shots, '09-git-stash-sidebar-drop-blocked.png') });

  await checkNoCspViolations();
  console.log('Review c44b9c9 targeted E2E smoke passed! Screenshots saved to:', shots);
} finally {
  if (app) await app.close().catch(() => {});
  await rm(profile, { recursive: true, force: true }).catch(() => {});
  await rm(repoRoot, { recursive: true, force: true }).catch(() => {});
}
