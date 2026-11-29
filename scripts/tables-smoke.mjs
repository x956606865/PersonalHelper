import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { _electron } from 'playwright-core';

const profile = await mkdtemp(path.join(tmpdir(), 'rei-tables-e2e-'));
const shots = process.env.REI_TEST_SCREENSHOTS ?? path.resolve('.cache/tables-screenshots');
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

try {
  await mkdir(shots, { recursive: true });
  await launchApp('light');

  // 1. Starter multi-level table & parent automatic rollups
  await page.getByRole('heading', { name: '日常整理示例' }).waitFor();
  await page.getByText('数字订阅与云服务总览').waitFor();
  await page.getByText('¥1,272').first().waitFor();
  // Focus a cell to verify 4-sided focus ring
  await page.getByText('iCloud+ 2TB 家庭共享').click();
  await checkNoCspViolations();
  await page.screenshot({ path: path.join(shots, '01-tree-grid-light.png') });

  // 2. Side Peek Drawer: inspect fields, markdown note, and add a sub-item directly inside drawer
  await page.getByRole('button', { name: '展开 数字订阅与云服务总览 详情' }).click();
  const drawer = page.getByRole('complementary', { name: '行详情' });
  await drawer.waitFor();
  await drawer.getByText('年度订阅整理说明').waitFor();
  await drawer.getByLabel('新增子项标题').fill('Raycast Pro 个人订阅');
  await drawer.getByLabel('新增子项标题').press('Enter');
  await drawer.getByText('子层级条目（4）').waitFor();
  await page.screenshot({ path: path.join(shots, '02-side-peek-drawer-light.png') });
  await drawer.getByRole('button', { name: '收起详情抽屉' }).click();

  // 3. Multi-level (2-level) grouping: Category -> Status
  await page.getByRole('button', { name: /多级分组/ }).click();
  await page.getByLabel('一级分组列').selectOption({ label: '分类' });
  await page.getByLabel('二级分组列').waitFor();
  await page.getByLabel('二级分组列').selectOption({ label: '状态' });
  await page.locator('.tbl-group-bar.is-sub').first().waitFor();
  await page.screenshot({ path: path.join(shots, '03-multi-level-grouping-light.png') });

  // 4. Kanban Board View
  await page.getByRole('tab', { name: '状态看板' }).click();
  await page.getByRole('region', { name: '日常整理示例 看板视图' }).waitFor();
  await page.screenshot({ path: path.join(shots, '04-board-view-light.png') });

  // 5. Create custom table, build hierarchy, inline tag creation, columns manager & dark mode
  await page.getByRole('button', { name: '新建多层级表格' }).click();
  const createDlg = page.getByRole('dialog');
  await createDlg.getByLabel('表格名称').fill('数码采购与比价');
  await createDlg.getByLabel('目录分组（可选）').fill('装备升级');
  await createDlg.getByRole('button', { name: '创建表格' }).click();
  await page.getByRole('heading', { name: '数码采购与比价' }).waitFor();

  // Rename first row title via double click
  await page.getByText('第一条记录').dblclick();
  await page.getByLabel('编辑行标题').fill('Mac Studio 工作站升级');
  await page.getByLabel('编辑行标题').press('Enter');

  // Add second row at root, edit title, then indent it under first row!
  await page.locator('.tbl-add-row-btn').click();
  await page.getByLabel('编辑行标题').fill('27寸 5K 镜面显示器');
  await page.getByLabel('编辑行标题').press('Enter');

  const secondRow = page.locator('tr.tbl-row').filter({ hasText: '27寸 5K 镜面显示器' });
  await secondRow.hover();
  await secondRow.getByRole('button', { name: '缩进为子行' }).click();
  await page.locator('.tbl-depth-1').filter({ hasText: '27寸 5K 镜面显示器' }).waitFor();

  // Fill child budget & create custom multi-select tag inline
  const childCells = page.locator('tr.tbl-row').filter({ hasText: '27寸 5K 镜面显示器' }).locator('td.tbl-td');
  // Column order in blank table: 0=title, 1=状态(select), 2=标签(multiSelect), 3=数值/预算(number)
  await childCells.nth(2).click();
  await page.getByPlaceholder('搜索或输入新选项回车创建…').fill('雷电5');
  await page.getByPlaceholder('搜索或输入新选项回车创建…').press('Enter');
  await page.keyboard.press('Escape');

  await childCells.nth(3).dblclick();
  await page.getByLabel('编辑 数值 / 预算').fill('7499');
  await page.getByLabel('编辑 数值 / 预算').press('Enter');

  // Parent row should automatically display ¥7,499 rollup!
  const parentRow = page.locator('tr.tbl-row').filter({ hasText: 'Mac Studio 工作站升级' });
  await parentRow.getByText('¥7,499').waitFor();

  // Open Columns & Rollup manager dialog for screenshot verification
  await page.getByRole('button', { name: '字段与汇总' }).click();
  await page.getByRole('dialog').waitFor();
  await page.screenshot({ path: path.join(shots, '05-columns-rollup-dialog-light.png') });
  await page.getByRole('button', { name: '完成' }).click();

  // Switch to Dark theme via Settings or root dataset & capture screenshot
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

  // 6. Restart app to verify atomic persistence across process restarts
  await app.close();
  app = undefined;

  await launchApp('light');
  await page.locator('button.tbl-side-item').filter({ hasText: '数码采购与比价' }).click();
  await page.getByText('Mac Studio 工作站升级').waitFor();
  await page.locator('.tbl-depth-1').filter({ hasText: '27寸 5K 镜面显示器' }).waitFor();
  await page.getByText('雷电5').waitFor();
  await page.getByText('¥7,499').first().waitFor();
  await checkNoCspViolations();

  console.log('Tables packaged E2E smoke test passed. Screenshots saved to:', shots);
} finally {
  if (app) await app.close().catch(() => {});
  await rm(profile, { recursive: true, force: true });
}
