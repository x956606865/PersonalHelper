import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import electron from 'electron';
import { _electron } from 'playwright-core';

const profileDir = await mkdtemp(path.join(os.tmpdir(), 'rei-db-sandbox-smoke-'));
const shotsDir = process.env.REI_TEST_SCREENSHOTS
  ? path.resolve(process.env.REI_TEST_SCREENSHOTS)
  : path.join(profileDir, 'shots');

const sourceId = '11111111-1111-4111-8111-111111111111';
const sandboxId = '22222222-2222-4222-8222-222222222222';
const managedProfileId = '33333333-3333-4333-8333-333333333333';

await mkdir(path.join(profileDir, 'database-connections'), { recursive: true });
await mkdir(path.join(profileDir, 'database-sandboxes'), { recursive: true });

await writeFile(
  path.join(profileDir, 'database-connections', `${sourceId}.json`),
  JSON.stringify({
    id: sourceId,
    name: 'Prod 线上主库',
    host: 'prod-db.internal',
    port: 5432,
    database: 'commerce',
    user: 'ro_agent',
    tls: 'require',
  }),
);
await writeFile(
  path.join(profileDir, 'database-connections', `${managedProfileId}.json`),
  JSON.stringify({
    id: managedProfileId,
    managedSandboxId: sandboxId,
    name: 'Prod 线上主库 · 本地 DB',
    host: '127.0.0.1',
    port: 54330,
    database: 'commerce',
    user: 'postgres',
    tls: false,
  }),
);
await writeFile(
  path.join(profileDir, 'database-sandboxes', `${sandboxId}.json`),
  JSON.stringify({
    id: sandboxId,
    name: 'Prod 线上主库 · 本地 DB',
    sourceProfileId: sourceId,
    sourceName: 'Prod 线上主库',
    registeredProfileId: managedProfileId,
    containerName: 'reipanel-pg-22222222',
    volumeName: 'reipanel-pg-22222222',
    image: 'postgres:16',
    pgMajor: 16,
    port: 54330,
    database: 'commerce',
    user: 'postgres',
    password: 'local-test-password',
    createdAt: Date.now() - 3600_000,
    lastSchemaSyncAt: Date.now() - 1800_000,
    schemaWarnings: [
      'ERROR: could not open extension control file "/usr/share/postgresql/16/extension/vector.control"',
    ],
    snapshots: [
      { name: 'bug-4821-clean', dbName: 'reipanel_snap_112233445566', createdAt: Date.now() - 600_000 },
      { name: 'base-dev', dbName: 'reipanel_snap_aabbccddeeff', createdAt: Date.now() - 1800_000 },
    ],
  }),
);

await writeFile(
  path.join(profileDir, 'database-sandboxes', `${sandboxId}.slices.json`),
  JSON.stringify([
    {
      id: '44444444-4444-4444-8444-444444444444',
      planId: '55555555-5555-4555-8555-555555555555',
      mode: 'bootstrap',
      purpose: '构建电商项目本地最小开发环境（字典表 + 示例租户 + 5 笔订单）',
      createdAt: Date.now() - 1200_000,
      elapsedMs: 1850,
      totalFetched: 42,
      totalWritten: 42,
      truncatedByLimit: false,
      tables: [
        { schema: 'public', name: 'roles', role: 'manifest', fetchedRows: 6, writtenRows: 6, skippedRows: 0 },
        { schema: 'public', name: 'orders', role: 'manifest', fetchedRows: 5, writtenRows: 5, skippedRows: 0 },
        { schema: 'public', name: 'users', role: 'parent', fetchedRows: 3, writtenRows: 3, skippedRows: 0 },
      ],
      manifestSummary: [
        { schema: 'public', name: 'roles', strategy: 'full', limit: 100 },
        { schema: 'public', name: 'orders', strategy: 'query', where: "status = 'paid'", limit: 5 },
      ],
    },
  ]),
);

let app;
try {
  app = await _electron.launch({
    executablePath: electron,
    args: ['.', `--core-user-data=${profileDir}`, '--use-mock-keychain'],
  });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1280, height: 800 });

  const button = name => page.getByRole('button', { name, exact: true });
  await button('数据库').click();

  // Verify managed sandbox badge renders on the connection tab and single-project tabs omit redundant project labels.
  const managedTab = page.locator('.db-connections button', { hasText: 'Prod 线上主库 · 本地 DB' });
  await managedTab.waitFor();
  assert.ok(await managedTab.locator('.db-sandbox-badge', { hasText: '本地 DB' }).isVisible());
  assert.equal(await page.locator('.db-connections button small').count(), 0);

  await mkdir(shotsDir, { recursive: true });
  await page.locator('.db-page').screenshot({ path: path.join(shotsDir, '01-database-page-badge.png') });

  // Submit a pending augment slice plan via IPC so we verify the live approval card in the dialog.
  await page.evaluate(async ({ sourceId, sandboxId }) => {
    await window.reiPanel.database.request({
      kind: 'sandbox',
      operation: {
        action: 'submitPlan',
        manifest: {
          version: 1,
          mode: 'augment',
          purpose: '补充工单 #4821 异常订单及其明细与支付事件用于复现退款超时',
          sourceConnectionId: sourceId,
          targetSandboxId: sandboxId,
          defaultConflict: 'ignore',
          autoResolveParents: true,
          maxParentDepth: 5,
          logicalForeignKeys: [
            {
              from: { schema: 'public', name: 'payment_events' },
              to: { schema: 'public', name: 'orders' },
              columns: [{ source: 'biz_id', target: 'id' }],
              when: "biz_type = 'order'",
            },
          ],
          tables: [
            { strategy: 'query', schema: 'public', name: 'orders', where: 'id = $1', params: ['ord_98231'], limit: 1, conflict: 'upsert' },
            { strategy: 'expand', schema: 'public', name: 'order_items', fromTable: { schema: 'public', name: 'orders' }, joinOn: [{ local: 'order_id', from: 'id' }], limit: 100 },
          ],
        },
      },
    });
  }, { sourceId, sandboxId });

  // Open Local DB dialog: since a pending plan exists, it should auto-focus the 切片计划 tab.
  await button('本地 DB 库').click();
  const dialog = page.getByRole('dialog', { name: '本地 DB 库（Docker PG）' });
  await dialog.waitFor();
  await dialog.getByText(/工单 #4821/).waitFor();
  await dialog.getByRole('button', { name: '批准并执行切片', exact: true }).waitFor();

  // Ensure dialog has no horizontal overflow.
  assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1), 'Dialog should not overflow horizontally');

  // Verify built-in AI prompt template one-click copy buttons.
  await dialog.getByRole('button', { name: '复制最小环境提示词', exact: true }).click();
  await dialog.getByRole('button', { name: '已复制最小环境模板', exact: true }).waitFor();
  const bootPrompt = await app.evaluate(({ clipboard }) => clipboard.readText());
  assert.ok(bootPrompt.includes('Prod 线上主库') && bootPrompt.includes('submit_slice_plan') && bootPrompt.includes('base-dev'));

  await dialog.getByRole('button', { name: '复制 Bug 增量提示词', exact: true }).click();
  await dialog.getByRole('button', { name: '已复制增量复现模板', exact: true }).waitFor();
  const augPrompt = await app.evaluate(({ clipboard }) => clipboard.readText());
  assert.ok(augPrompt.includes('Prod 线上主库 · 本地 DB') && augPrompt.includes('list_local_sandboxes') && augPrompt.includes('mode: "augment"'));

  await dialog.screenshot({ path: path.join(shotsDir, '02-sandbox-plans-tab.png') });

  // Deny the pending plan and verify retry/copy buttons appear.
  await dialog.getByRole('button', { name: '拒绝', exact: true }).click();
  await dialog.getByText('已拒绝').waitFor();
  await dialog.getByRole('button', { name: '重试执行', exact: true }).waitFor();
  await dialog.getByRole('button', { name: '复制 Manifest', exact: true }).waitFor();

  // Switch to 本地实例 tab and verify instance card, slice history & snapshots.
  await dialog.getByRole('tab', { name: /本地实例/ }).click();
  await dialog.getByText('reipanel-pg-22222222').waitFor();
  await dialog.getByText(/结构克隆包含 1 条告警/).waitFor();
  await dialog.getByRole('button', { name: '切片历史', exact: true }).click();
  await dialog.getByText(/构建电商项目本地最小开发环境/).waitFor();
  await dialog.screenshot({ path: path.join(shotsDir, '03-sandbox-instances-tab.png') });

  // Collapse slice history and expand snapshots panel.
  await dialog.getByRole('button', { name: '收起切片历史', exact: true }).click();
  await dialog.getByRole('button', { name: '快照 (2)', exact: true }).click();
  await dialog.getByText('bug-4821-clean').waitFor();
  await dialog.getByText('base-dev').waitFor();
  await dialog.screenshot({ path: path.join(shotsDir, '04-sandbox-snapshots.png') });

  // Close Local DB dialog and verify AI Access dialog no longer shows standalone MCP or shared database list.
  await dialog.getByRole('button', { name: '完成', exact: true }).click();
  await button('AI 访问').click();
  const accessDialog = page.getByRole('dialog', { name: 'AI 数据库访问' });
  await accessDialog.waitFor();
  assert.equal(await accessDialog.getByText('独立数据库 MCP').count(), 0);
  assert.equal(await accessDialog.getByRole('region', { name: '允许客户端申请的数据库' }).count(), 0);
  await accessDialog.getByRole('heading', { name: '访问申请' }).waitFor();
  await accessDialog.screenshot({ path: path.join(shotsDir, '05-ai-access-cleaned.png') });

  console.log('PASS: M1+M2+M3 Database Sandbox, Slice Approval & Snapshots UI smoke verified.');
} finally {
  await app?.close();
  await rm(profileDir, { recursive: true, force: true });
}
