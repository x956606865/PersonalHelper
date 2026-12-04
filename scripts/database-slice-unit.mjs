import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';

const workDir = await mkdtemp(path.join(os.tmpdir(), 'rei-slice-unit-'));

try {
  await build({
    entryPoints: ['src/main/database-slice-engine.ts', 'src/main/database-slice-coordinator.ts'],
    outdir: workDir,
    bundle: true,
    platform: 'node',
    format: 'cjs',
  });

  const {
    compileSliceClauses,
    detectSchemaDrift,
    executeSliceManifest,
  } = await import(path.join(workDir, 'database-slice-engine.js'));
  const { DatabaseSliceCoordinator } = await import(path.join(workDir, 'database-slice-coordinator.js'));

  // 1. SQL AST whitelist validation tests.
  const ok = compileSliceClauses('public', 'orders', "status = $1 AND amount > 0", 'created_at DESC');
  assert.ok(ok.whereSql && ok.orderBySql);
  assert.throws(() => compileSliceClauses('public', 'orders', "1=1; DROP TABLE orders"));
  assert.throws(() => compileSliceClauses('public', 'orders', "id IN (SELECT id FROM other_table)"));

  // 2. Build a lightweight in-memory mock pg client for source and local DBs.
  const sourceSchema = {
    'public.roles': [
      { name: 'id', primary: true, generated: false, sequence_name: 'public.roles_id_seq' },
      { name: 'code', primary: false, generated: false, sequence_name: null },
    ],
    'public.users': [
      { name: 'id', primary: true, generated: false, sequence_name: 'public.users_id_seq' },
      { name: 'email', primary: false, generated: false, sequence_name: null },
      { name: 'full_label', primary: false, generated: true, sequence_name: null },
    ],
    'public.payment_channels': [
      { name: 'id', primary: true, generated: false, sequence_name: null },
      { name: 'provider', primary: false, generated: false, sequence_name: null },
    ],
    'public.orders': [
      { name: 'id', primary: true, generated: false, sequence_name: 'public.orders_id_seq' },
      { name: 'user_id', primary: false, generated: false, sequence_name: null },
      { name: 'status', primary: false, generated: false, sequence_name: null },
      { name: 'discount_cents', primary: false, generated: false, sequence_name: null },
    ],
    'public.order_items': [
      { name: 'id', primary: true, generated: false, sequence_name: 'public.order_items_id_seq' },
      { name: 'order_id', primary: false, generated: false, sequence_name: null },
      { name: 'sku', primary: false, generated: false, sequence_name: null },
    ],
    'public.payment_events': [
      { name: 'id', primary: true, generated: false, sequence_name: null },
      { name: 'biz_id', primary: false, generated: false, sequence_name: null },
      { name: 'biz_type', primary: false, generated: false, sequence_name: null },
      { name: 'channel_id', primary: false, generated: false, sequence_name: null },
    ],
  };

  // Local DB intentionally misses `discount_cents` on `public.orders` to verify drift detection + intersection sync.
  const localSchema = {
    ...sourceSchema,
    'public.orders': sourceSchema['public.orders'].filter(c => c.name !== 'discount_cents'),
  };

  const sourceData = {
    'public.roles': [{ id: 1, code: 'admin' }, { id: 2, code: 'member' }],
    'public.users': [{ id: 101, email: 'alice@example.com', full_label: 'Alice' }],
    'public.payment_channels': [{ id: 'ch_stripe', provider: 'stripe' }],
    'public.orders': [{ id: 98231, user_id: 101, status: 'refund_timeout', discount_cents: 500 }],
    'public.order_items': [{ id: 501, order_id: 98231, sku: 'SKU-A' }, { id: 502, order_id: 98231, sku: 'SKU-B' }],
    'public.payment_events': [
      { id: 'ev_1', biz_id: 98231, biz_type: 'order', channel_id: 'ch_stripe' },
    ],
  };

  const physicalFks = [
    {
      from_schema: 'public',
      from_table: 'orders',
      to_schema: 'public',
      to_table: 'users',
      columns: [{ source: 'user_id', target: 'id' }],
    },
  ];

  const sourceQueries = [];
  const sourceClient = {
    async query(sql, params = []) {
      sourceQueries.push({ sql, params });
      if (/^(BEGIN|COMMIT|ROLLBACK|SET LOCAL)/i.test(sql)) return { rows: [] };
      if (sql.includes('FROM pg_class c')) {
        const key = `${params[0]}.${params[1]}`;
        return { rows: sourceSchema[key] ?? [] };
      }
      if (sql.includes('FROM pg_constraint con')) {
        return { rows: physicalFks };
      }
      const m = sql.match(/FROM "([^"]+)"\."([^"]+)"/);
      assert.ok(m, `Unexpected source SQL: ${sql}`);
      const key = `${m[1]}.${m[2]}`;
      return { rows: sourceData[key] ?? [] };
    },
  };

  const localQueries = [];
  const localClient = {
    async query(sql, params = []) {
      localQueries.push({ sql, params });
      if (/^(BEGIN|COMMIT|ROLLBACK|SET LOCAL)/i.test(sql)) return { rows: [] };
      if (sql.includes('FROM pg_class c')) {
        const key = `${params[0]}.${params[1]}`;
        return { rows: localSchema[key] ?? [] };
      }
      if (sql.startsWith('INSERT INTO')) {
        const rowMatches = sql.match(/\(\$[0-9]+/g);
        return { rows: [], rowCount: rowMatches ? rowMatches.length : 1 };
      }
      if (sql.startsWith('SELECT setval')) {
        return { rows: [{ setval: 1 }] };
      }
      return { rows: [] };
    },
  };

  // 3. Schema drift detection check.
  const drift = await detectSchemaDrift(sourceClient, localClient, [
    { schema: 'public', name: 'orders' },
    { schema: 'public', name: 'roles' },
  ]);
  assert.equal(drift.length, 1);
  assert.equal(drift[0].name, 'orders');
  assert.equal(drift[0].kind, 'missing_columns');
  assert.deepEqual(drift[0].missingColumns, ['discount_cents']);

  // 4. Execute slice manifest with physical FK + logical FK parent auto-resolution + intersection mode.
  const manifest = {
    version: 1,
    mode: 'augment',
    purpose: '复现工单 #4821 退款超时',
    sourceConnectionId: '11111111-1111-4111-8111-111111111111',
    targetSandboxId: '22222222-2222-4222-8222-222222222222',
    defaultConflict: 'ignore',
    autoResolveParents: true,
    maxParentDepth: 5,
    logicalForeignKeys: [
      {
        from: { schema: 'public', name: 'payment_events' },
        to: { schema: 'public', name: 'payment_channels' },
        columns: [{ source: 'channel_id', target: 'id' }],
        when: "biz_type = 'order'",
      },
    ],
    tables: [
      { strategy: 'full', schema: 'public', name: 'roles', limit: 100 },
      { strategy: 'query', schema: 'public', name: 'orders', where: 'id = $1', params: [98231], limit: 1, conflict: 'upsert' },
      { strategy: 'expand', schema: 'public', name: 'order_items', fromTable: { schema: 'public', name: 'orders' }, joinOn: [{ local: 'order_id', from: 'id' }], limit: 50 },
      { strategy: 'expand', schema: 'public', name: 'payment_events', fromTable: { schema: 'public', name: 'orders' }, joinOn: [{ local: 'biz_id', from: 'id' }], where: "biz_type = $1", params: ['order'], limit: 20 },
    ],
  };

  const report = await executeSliceManifest({
    manifest,
    sourceClient,
    localClient,
    sandboxId: '22222222-2222-4222-8222-222222222222',
    registeredProfileId: '33333333-3333-4333-8333-333333333333',
    driftResolution: 'intersection',
  });

  // Should have fetched: roles(2), orders(1), order_items(2), payment_events(1) + auto-resolved parents users(1), payment_channels(1) = 8 rows.
  assert.equal(report.totalFetched, 8);
  assert.equal(report.totalWritten, 8);
  const usersRep = report.tables.find(t => t.name === 'users');
  const channelsRep = report.tables.find(t => t.name === 'payment_channels');
  const ordersRep = report.tables.find(t => t.name === 'orders');
  assert.equal(usersRep?.role, 'parent');
  assert.equal(channelsRep?.role, 'parent');
  assert.ok(ordersRep?.warnings?.[0]?.includes('discount_cents'));

  // Verify replica mode, generated column exclusion, upsert on orders, and setval sequence advancement.
  assert.ok(sourceQueries.some(q => q.sql === 'BEGIN TRANSACTION READ ONLY'));
  assert.ok(localQueries.some(q => q.sql === "SET LOCAL session_replication_role = 'replica'"));
  const usersInsert = localQueries.find(q => q.sql.includes('INSERT INTO "public"."users"'));
  assert.ok(usersInsert && !usersInsert.sql.includes('full_label'), 'Generated column must be excluded');
  const ordersInsert = localQueries.find(q => q.sql.includes('INSERT INTO "public"."orders"'));
  assert.ok(ordersInsert?.sql.includes('DO UPDATE SET'), 'orders conflict=upsert must generate DO UPDATE');
  assert.ok(!ordersInsert?.sql.includes('discount_cents'), 'Intersection mode must omit missing local column');
  assert.ok(localQueries.some(q => q.sql.startsWith('SELECT setval') && q.params[0] === 'public.orders_id_seq'));

  // 5. Coordinator plan-level approval + long-poll + history persistence.
  const sandboxView = {
    id: '22222222-2222-4222-8222-222222222222',
    name: 'Prod · 本地 DB',
    sourceProfileId: '11111111-1111-4111-8111-111111111111',
    sourceName: 'Prod',
    registeredProfileId: '33333333-3333-4333-8333-333333333333',
    containerName: 'reipanel-pg-22222222',
    volumeName: 'reipanel-pg-22222222',
    image: 'postgres:16',
    pgMajor: 16,
    port: 54330,
    database: 'commerce',
    user: 'postgres',
    connectionUrl: 'postgresql://postgres:pwd@127.0.0.1:54330/commerce',
    createdAt: Date.now(),
    runtimeState: 'running',
  };

  const coordinator = new DatabaseSliceCoordinator(path.join(workDir, 'data'), {
    async listSandboxes() { return [sandboxView]; },
    async getSourceName() { return 'Prod'; },
    async ensureSandboxReady() { return sandboxView; },
    async openSourceClient() { return { client: sourceClient, async close() {} }; },
    async openLocalClient() { return { client: localClient, async close() {} }; },
    onChanged() {},
  });

  const submitted = await coordinator.submitPlan(1, manifest);
  assert.equal(submitted.status, 'pending');
  assert.equal(submitted.driftIssues.length, 1);
  assert.equal(coordinator.pendingApprovals().length, 1);

  const waitPromise = coordinator.waitStatus(submitted.id, 5);
  const approved = await coordinator.approvePlan(1, submitted.id, 'intersection');
  assert.equal(approved.status, 'succeeded');
  assert.equal(approved.report?.totalWritten, 8);
  const waited = await waitPromise;
  assert.equal(waited.status, 'succeeded');

  const history = await coordinator.listHistory(sandboxView.id);
  assert.equal(history.length, 1);
  assert.equal(history[0].purpose, '复现工单 #4821 退款超时');

  // Test denial path + persistence reload + retryPlan without re-running agent analysis.
  const submitted2 = await coordinator.submitPlan(1, manifest);
  const denied = await coordinator.denyPlan(submitted2.id, '暂不需要');
  assert.equal(denied.status, 'denied');

  // Simulate app restart with a fresh coordinator instance reading plans.json.
  const coordinatorAfterRestart = new DatabaseSliceCoordinator(path.join(workDir, 'data'), {
    async listSandboxes() { return [sandboxView]; },
    async getSourceName() { return 'Prod'; },
    async ensureSandboxReady() { return sandboxView; },
    async openSourceClient() { return { client: sourceClient, async close() {} }; },
    async openLocalClient() { return { client: localClient, async close() {} }; },
    onChanged() {},
  });
  const reloadedPlans = await coordinatorAfterRestart.listPlans();
  assert.equal(reloadedPlans.length, 2);
  const retried = await coordinatorAfterRestart.retryPlan(1, submitted2.id, { image: 'postgres:16-alpine', driftResolution: 'intersection' });
  assert.equal(retried.status, 'succeeded');
  assert.equal(retried.manifest.sandboxOptions?.image, 'postgres:16-alpine');

  console.log('PASS: M2 slice engine, FK auto-resolution, drift handling, persistence & retry tests.');
} finally {
  await rm(workDir, { recursive: true, force: true });
}
