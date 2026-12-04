import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { build } from 'esbuild';
import { Client } from 'pg';

const runDocker = args => new Promise((resolve, reject) => {
  execFile('docker', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
    if (err) reject(new Error(`docker ${args.join(' ')} failed: ${stderr || err.message}`));
    else resolve({ stdout, stderr });
  });
});

function pickFreePort() {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

const workDir = await mkdtemp(path.join(os.tmpdir(), 'rei-docker-live-'));
const sourceContainer = `reipanel-live-src-${Date.now().toString(36)}`;
const sourcePort = await pickFreePort();
const sourcePassword = 'live-source-password';
const sourceDb = 'postgres';
let sandboxId;
let manager;

try {
  // Bundle TypeScript main modules so we run the real implementation directly.
  await build({
    entryPoints: ['src/main/database-sandbox.ts', 'src/main/database-slice-coordinator.ts'],
    outdir: workDir,
    bundle: true,
    platform: 'node',
    format: 'cjs',
  });

  const { DatabaseSandboxManager, parsePgMajorVersion, sslModeFromProfile } = await import(
    path.join(workDir, 'database-sandbox.js')
  );
  const { DatabaseSliceCoordinator, createLocalPgClient } = await import(
    path.join(workDir, 'database-slice-coordinator.js')
  );

  // 1. Start simulated production PostgreSQL 16 container.
  console.log(`[1/7] Starting source PG container ${sourceContainer} on 127.0.0.1:${sourcePort}...`);
  await runDocker([
    'run', '-d',
    '--name', sourceContainer,
    '-p', `127.0.0.1:${sourcePort}:5432`,
    '-e', 'POSTGRES_USER=postgres',
    '-e', `POSTGRES_PASSWORD=${sourcePassword}`,
    '-e', `POSTGRES_DB=${sourceDb}`,
    'postgres:16',
  ]);

  for (let i = 0; i < 60; i++) {
    try {
      await runDocker(['exec', sourceContainer, 'pg_isready', '-U', 'postgres', '-d', sourceDb]);
      break;
    } catch {
      await delay(500);
    }
  }

  const openSource = async () => {
    const client = new Client({
      host: '127.0.0.1',
      port: sourcePort,
      user: 'postgres',
      password: sourcePassword,
      database: sourceDb,
    });
    await client.connect();
    return client;
  };

  // Seed realistic production schema: ENUM, SERIAL, GENERATED column, physical FK, trigger, logical FK table.
  const seedClient = await openSource();
  try {
    await seedClient.query(`
      CREATE TYPE public.order_status AS ENUM ('paid', 'refund_timeout', 'cancelled');

      CREATE TABLE public.roles (
        id serial PRIMARY KEY,
        code text NOT NULL UNIQUE
      );

      CREATE TABLE public.users (
        id serial PRIMARY KEY,
        email text NOT NULL UNIQUE,
        full_label text GENERATED ALWAYS AS ('user:' || email) STORED
      );

      CREATE TABLE public.payment_channels (
        id text PRIMARY KEY,
        provider text NOT NULL
      );

      CREATE TABLE public.orders (
        id serial PRIMARY KEY,
        user_id int NOT NULL REFERENCES public.users(id),
        status public.order_status NOT NULL,
        amount_cents int NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE public.order_items (
        id serial PRIMARY KEY,
        order_id int NOT NULL REFERENCES public.orders(id),
        sku text NOT NULL,
        qty int NOT NULL
      );

      CREATE TABLE public.payment_events (
        id text PRIMARY KEY,
        biz_type text NOT NULL,
        biz_id int NOT NULL,
        channel_id text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE public.audit_logs (
        id serial PRIMARY KEY,
        order_id int NOT NULL,
        note text NOT NULL
      );

      CREATE OR REPLACE FUNCTION public.log_order_insert() RETURNS trigger AS $$
      BEGIN
        INSERT INTO public.audit_logs(order_id, note) VALUES (NEW.id, 'trigger_fired');
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql;

      CREATE TRIGGER trg_orders_audit
      AFTER INSERT ON public.orders
      FOR EACH ROW EXECUTE FUNCTION public.log_order_insert();

      INSERT INTO public.roles(id, code) VALUES (1, 'admin'), (2, 'member'), (3, 'support');
      SELECT setval('public.roles_id_seq', 3, true);

      INSERT INTO public.users(id, email) VALUES
        (10, 'dev1@example.com'),
        (11, 'dev2@example.com'),
        (101, 'vip-bug@example.com'),
        (999, 'unrelated-noise@example.com');
      SELECT setval('public.users_id_seq', 999, true);

      INSERT INTO public.payment_channels(id, provider) VALUES
        ('ch_stripe', 'stripe'),
        ('ch_unused', 'legacy');

      INSERT INTO public.orders(id, user_id, status, amount_cents) VALUES
        (1001, 10, 'paid', 1990),
        (1002, 11, 'paid', 2990),
        (1003, 999, 'cancelled', 500),
        (98231, 101, 'refund_timeout', 8800);
      SELECT setval('public.orders_id_seq', 98231, true);

      INSERT INTO public.order_items(id, order_id, sku, qty) VALUES
        (1, 1001, 'SKU-BOOK', 1),
        (2, 1002, 'SKU-MUG', 2),
        (3, 98231, 'SKU-PRO', 1),
        (4, 98231, 'SKU-ADDON', 3);
      SELECT setval('public.order_items_id_seq', 4, true);

      INSERT INTO public.payment_events(id, biz_type, biz_id, channel_id) VALUES
        ('ev_1', 'order', 98231, 'ch_stripe'),
        ('ev_other', 'invoice', 99999, 'ch_unused');
    `);
  } finally {
    await seedClient.end();
  }

  // 2. Wire real DatabaseSandboxManager + DatabaseSliceCoordinator.
  const sourceProfileId = '11111111-1111-4111-8111-111111111111';
  const registeredProfiles = new Map();

  manager = new DatabaseSandboxManager(path.join(workDir, 'data'), {
    async loadProfile(id) {
      if (id === sourceProfileId) {
        return {
          id: sourceProfileId,
          name: 'Prod Live Sim',
          host: '127.0.0.1',
          port: sourcePort,
          database: sourceDb,
          user: 'postgres',
          tls: false,
        };
      }
      return registeredProfiles.get(id);
    },
    async inspectSourceVersion() {
      const c = await openSource();
      try {
        const res = await c.query('SHOW server_version_num');
        return { pgMajor: parsePgMajorVersion(res.rows[0].server_version_num), database: sourceDb };
      } finally {
        await c.end();
      }
    },
    async openSourceTunnel() {
      return {
        upstream: { kind: 'tcp', host: '127.0.0.1', port: sourcePort },
        user: 'postgres',
        database: sourceDb,
        password: sourcePassword,
        sslMode: sslModeFromProfile(false),
        close() {},
      };
    },
    async saveManagedProfile(profile) {
      registeredProfiles.set(profile.id, profile);
    },
    async deleteManagedProfile(profileId) {
      registeredProfiles.delete(profileId);
    },
  });

  // Track live stage progress updates during real pg_dump --verbose.
  const observedStages = [];
  const coordinator = new DatabaseSliceCoordinator(path.join(workDir, 'data'), {
    async listSandboxes() {
      const r = await manager.list();
      return r.sandboxes;
    },
    async getSourceName() { return 'Prod Live Sim'; },
    ensureSandboxReady: (owner, manifest, res, onStage) => manager.ensureSandboxReady(owner, manifest, res, stage => {
      observedStages.push(stage);
      onStage?.(stage);
    }),
    openSourceClient: async () => {
      const client = await openSource();
      return { client, close: async () => { await client.end(); } };
    },
    openLocalClient: async sb => {
      const pwd = await manager.getLocalPassword(sb.id);
      return createLocalPgClient(sb, pwd)();
    },
    onChanged() {},
  });

  // 3. Bootstrap minimal local dev environment via real Docker PG + pg_dump + slice engine.
  console.log('[2/7] Bootstrapping minimal local dev PG (real container + pg_dump --schema-only + slice)...');
  const bootPlan = await coordinator.submitPlan(1, {
    version: 1,
    mode: 'bootstrap',
    purpose: '构建电商最小本地开发环境',
    sourceConnectionId: sourceProfileId,
    defaultConflict: 'ignore',
    autoResolveParents: true,
    maxParentDepth: 5,
    logicalForeignKeys: [],
    tables: [
      { strategy: 'full', schema: 'public', name: 'roles', limit: 100 },
      { strategy: 'query', schema: 'public', name: 'orders', where: "status = $1", params: ['paid'], orderBy: 'id ASC', limit: 2 },
      { strategy: 'expand', schema: 'public', name: 'order_items', fromTable: { schema: 'public', name: 'orders' }, joinOn: [{ local: 'order_id', from: 'id' }], limit: 50 },
    ],
  });
  const bootDone = await coordinator.approvePlan(1, bootPlan.id);
  assert.equal(bootDone.status, 'succeeded', `Bootstrap failed: ${bootDone.error}`);
  assert.ok(observedStages.some(s => s.includes('正在导出 Schema（已接收')), `Expected live pg_dump progress stage, got: ${observedStages.join(' | ')}`);
  sandboxId = bootDone.report.sandboxId;
  console.log(`      Bootstrap succeeded in ${bootDone.report.elapsedMs}ms, written ${bootDone.report.totalWritten} rows.`);

  const getSandbox = async () => (await manager.list()).sandboxes.find(s => s.id === sandboxId);
  const openLocal = async () => {
    const sb = await getSandbox();
    const pwd = await manager.getLocalPassword(sb.id);
    return createLocalPgClient(sb, pwd)();
  };

  // Verify bootstrap data, trigger bypass, generated column, and sequence advancement!
  {
    const { client, close } = await openLocal();
    try {
      assert.equal(Number((await client.query('SELECT count(*) FROM public.roles')).rows[0].count), 3);
      assert.equal(Number((await client.query('SELECT count(*) FROM public.orders')).rows[0].count), 2);
      assert.equal(Number((await client.query('SELECT count(*) FROM public.order_items')).rows[0].count), 2);
      // Only users 10 & 11 should be auto-resolved as parents (not 101 or 999).
      assert.equal(Number((await client.query('SELECT count(*) FROM public.users')).rows[0].count), 2);
      // Generated column must compute automatically in local PG.
      const label = (await client.query("SELECT full_label FROM public.users WHERE id = 10")).rows[0].full_label;
      assert.equal(label, 'user:dev1@example.com');
      // Trigger must NOT have fired during replica-mode slice load!
      assert.equal(Number((await client.query('SELECT count(*) FROM public.audit_logs')).rows[0].count), 0);
      // Local dev INSERT must succeed without PK collision because sequence was advanced to >= 1002.
      const inserted = await client.query("INSERT INTO public.orders(user_id, status, amount_cents) VALUES (10, 'paid', 100) RETURNING id");
      assert.ok(inserted.rows[0].id > 1002);
      // Clean up the probe row before taking base-dev snapshot.
      await client.query('DELETE FROM public.orders WHERE id = $1', [inserted.rows[0].id]);
      await client.query('TRUNCATE public.audit_logs');
    } finally {
      await close();
    }
  }

  // 4. Create lightweight same-instance template snapshot `base-dev`.
  console.log('[3/7] Creating same-instance snapshot "base-dev"...');
  const snapRes = await manager.request(1, { action: 'createSnapshot', id: sandboxId, name: 'base-dev' });
  assert.equal(snapRes.sandboxes.find(s => s.id === sandboxId).snapshots.length, 1);

  // 5. Augment with Bug #4821 data + logical FK auto-resolution (`payment_channels`).
  console.log('[4/7] Augmenting sandbox with Bug #4821 order + logical FK parent auto-resolution...');
  const bugPlan = await coordinator.submitPlan(1, {
    version: 1,
    mode: 'augment',
    purpose: '补充工单 #4821 退款超时数据',
    sourceConnectionId: sourceProfileId,
    targetSandboxId: sandboxId,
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
      { strategy: 'query', schema: 'public', name: 'orders', where: 'id = $1', params: [98231], limit: 1, conflict: 'upsert' },
      { strategy: 'expand', schema: 'public', name: 'order_items', fromTable: { schema: 'public', name: 'orders' }, joinOn: [{ local: 'order_id', from: 'id' }], limit: 50 },
      { strategy: 'expand', schema: 'public', name: 'payment_events', fromTable: { schema: 'public', name: 'orders' }, joinOn: [{ local: 'biz_id', from: 'id' }], where: "biz_type = $1", params: ['order'], limit: 20 },
    ],
  });
  const bugDone = await coordinator.approvePlan(1, bugPlan.id);
  assert.equal(bugDone.status, 'succeeded', `Augment failed: ${bugDone.error}`);

  {
    const { client, close } = await openLocal();
    try {
      assert.equal(Number((await client.query('SELECT count(*) FROM public.orders')).rows[0].count), 3);
      assert.equal(Number((await client.query('SELECT count(*) FROM public.users')).rows[0].count), 3);
      assert.equal(Number((await client.query('SELECT count(*) FROM public.payment_events')).rows[0].count), 1);
      // Logical FK auto-resolved ONLY ch_stripe, not ch_unused!
      const channels = (await client.query('SELECT id FROM public.payment_channels')).rows.map(r => r.id);
      assert.deepEqual(channels, ['ch_stripe']);
    } finally {
      await close();
    }
  }

  // 6. Simulate production schema drift (new column on orders) + intersection mode sync.
  console.log('[5/7] Simulating production schema drift + intersection sync...');
  const driftSrc = await openSource();
  try {
    await driftSrc.query('ALTER TABLE public.orders ADD COLUMN discount_cents int NOT NULL DEFAULT 0');
    await driftSrc.query('UPDATE public.orders SET amount_cents = 7777 WHERE id = 98231');
  } finally {
    await driftSrc.end();
  }
  const driftPlan = await coordinator.submitPlan(1, {
    version: 1,
    mode: 'augment',
    purpose: '漂移后交集列同步更新工单 #4821',
    sourceConnectionId: sourceProfileId,
    targetSandboxId: sandboxId,
    defaultConflict: 'upsert',
    autoResolveParents: false,
    maxParentDepth: 0,
    logicalForeignKeys: [],
    tables: [
      { strategy: 'query', schema: 'public', name: 'orders', where: 'id = $1', params: [98231], limit: 1, conflict: 'upsert' },
    ],
  });
  assert.equal(driftPlan.driftIssues.length, 1);
  assert.deepEqual(driftPlan.driftIssues[0].missingColumns, ['discount_cents']);
  const driftDone = await coordinator.approvePlan(1, driftPlan.id, 'intersection');
  assert.equal(driftDone.status, 'succeeded', `Drift intersection sync failed: ${driftDone.error}`);
  {
    const { client, close } = await openLocal();
    try {
      const amount = (await client.query('SELECT amount_cents FROM public.orders WHERE id = 98231')).rows[0].amount_cents;
      assert.equal(amount, 7777);
    } finally {
      await close();
    }
  }

  // 7. Dirty local data, then restore `base-dev` snapshot in <1s!
  console.log('[6/7] Dirtying local DB and restoring "base-dev" snapshot...');
  {
    const { client, close } = await openLocal();
    try {
      await client.query('TRUNCATE public.orders CASCADE');
      assert.equal(Number((await client.query('SELECT count(*) FROM public.orders')).rows[0].count), 0);
    } finally {
      await close();
    }
  }
  await manager.request(1, { action: 'restoreSnapshot', id: sandboxId, name: 'base-dev' });
  {
    const { client, close } = await openLocal();
    try {
      const orderIds = (await client.query('SELECT id FROM public.orders ORDER BY id')).rows.map(r => r.id);
      assert.deepEqual(orderIds, [1001, 1002]);
    } finally {
      await close();
    }
  }

  console.log('[7/7] Cleaning up managed sandbox + source container...');
  await manager.request(1, { action: 'remove', id: sandboxId, removeVolume: true });
  sandboxId = undefined;

  console.log('PASS: Real Docker + PostgreSQL 16 full end-to-end live test succeeded!');
} finally {
  if (sandboxId && manager) {
    await manager.request(1, { action: 'remove', id: sandboxId, removeVolume: true }).catch(() => {});
  }
  await runDocker(['rm', '-f', sourceContainer]).catch(() => {});
  await rm(workDir, { recursive: true, force: true });
}
