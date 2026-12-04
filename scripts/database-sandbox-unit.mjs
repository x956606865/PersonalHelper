import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';

const workDir = await mkdtemp(path.join(os.tmpdir(), 'rei-sandbox-unit-'));
const bundlePath = path.join(workDir, 'sandbox.mjs');

try {
  await build({
    entryPoints: ['src/main/database-sandbox.ts', 'src/main/database-sandbox-proxy.ts'],
    outdir: workDir,
    bundle: true,
    platform: 'node',
    format: 'cjs',
  });

  const { DatabaseSandboxManager, parsePgMajorVersion, sslModeFromProfile } = await import(
    path.join(workDir, 'database-sandbox.js')
  );
  const { startSandboxDumpProxy } = await import(path.join(workDir, 'database-sandbox-proxy.js'));

  // 1. Unit checks for helper parsers.
  assert.equal(parsePgMajorVersion('160004'), 16);
  assert.equal(parsePgMajorVersion(150002), 15);
  assert.equal(parsePgMajorVersion('invalid'), 16);
  assert.equal(sslModeFromProfile(false), 'disable');
  assert.equal(sslModeFromProfile(true), 'verify-full');
  assert.equal(sslModeFromProfile('require'), 'require');

  // 2. Ephemeral TCP proxy check against a real local echo server.
  const echoServer = createServer(socket => socket.on('data', d => socket.write(d)));
  await new Promise(resolve => echoServer.listen(0, '127.0.0.1', resolve));
  const echoPort = echoServer.address().port;
  const proxy = await startSandboxDumpProxy({ kind: 'tcp', host: '127.0.0.1', port: echoPort });
  try {
    const { createConnection } = await import('node:net');
    const echoed = await new Promise((resolve, reject) => {
      const client = createConnection({ host: '127.0.0.1', port: proxy.port }, () => client.write('ping-pg'));
      client.once('data', data => { client.end(); resolve(data.toString('utf8')); });
      client.once('error', reject);
    });
    assert.equal(echoed, 'ping-pg');
  } finally {
    await proxy.close();
    await new Promise(resolve => echoServer.close(resolve));
  }

  // 3. Full lifecycle check on DatabaseSandboxManager with mock Docker exec.
  const dataRoot = path.join(workDir, 'data');
  const sourceId = '11111111-1111-4111-8111-111111111111';
  const projectId = '22222222-2222-4222-8222-222222222222';
  const savedProfiles = new Map();
  const dockerCalls = [];
  const containers = new Map();

  const manager = new DatabaseSandboxManager(
    dataRoot,
    {
      async loadProfile(id) {
        if (id !== sourceId) return savedProfiles.get(id)?.profile;
        return {
          id: sourceId,
          projectId,
          name: 'Prod 主库',
          host: '127.0.0.1',
          port: 5432,
          database: 'app_prod',
          user: 'readonly_user',
          tls: 'require',
        };
      },
      async inspectSourceVersion() {
        return { pgMajor: 16, database: 'app_prod' };
      },
      async openSourceTunnel() {
        return {
          upstream: { kind: 'tcp', host: '127.0.0.1', port: 5432 },
          user: 'readonly_user',
          database: 'app_prod',
          password: 'secret-source-password',
          sslMode: 'require',
          close() {},
        };
      },
      async saveManagedProfile(profile, password) {
        savedProfiles.set(profile.id, { profile, password });
      },
      async deleteManagedProfile(profileId) {
        savedProfiles.delete(profileId);
      },
    },
    {
      async exec(args, { stdin }) {
        dockerCalls.push({ args, stdin });
        const cmd = args[0];
        if (cmd === 'ps') {
          const lines = [...containers.values()].map(c => JSON.stringify({
            ID: 'abcdef123456',
            Names: c.name,
            Image: c.image,
            State: c.state,
            Status: c.state === 'running' ? 'Up 2 minutes' : 'Exited (0)',
            Ports: `127.0.0.1:${c.port}->5432/tcp`,
            Labels: `reipanel.managed=true`,
          }));
          return { code: 0, stdout: lines.join('\n'), stderr: '' };
        }
        if (cmd === 'image' && args[1] === 'inspect') {
          return { code: 1, stdout: '', stderr: 'No such image' };
        }
        if (cmd === 'pull') {
          return { code: 0, stdout: 'Status: Downloaded newer image\n', stderr: '' };
        }
        if (cmd === 'run') {
          const name = args[args.indexOf('--name') + 1];
          const image = args[args.length - 1];
          containers.set(name, { name, image, state: 'running', port: 54330 });
          return { code: 0, stdout: 'abcdef123456\n', stderr: '' };
        }
        if (cmd === 'exec' && args.includes('pg_isready')) {
          return { code: 0, stdout: 'accepting connections\n', stderr: '' };
        }
        if (cmd === 'exec' && args.includes('pg_dump')) {
          assert.ok(args.includes('PGOPTIONS=-c default_transaction_read_only=on'));
          assert.ok(args.includes('--lock-wait-timeout=30000'));
          assert.ok(args.includes('--schema-only'));
          return { code: 0, stdout: 'CREATE TABLE public.orders (id bigint primary key);\n', stderr: '' };
        }
        if (cmd === 'exec' && args.includes('psql')) {
          if (stdin?.includes('CREATE TABLE')) {
            return {
              code: 0,
              stdout: 'CREATE TABLE\n',
              stderr: 'ERROR:  could not open extension control file "/usr/share/postgresql/16/extension/vector.control"\n',
            };
          }
          return { code: 0, stdout: 'CREATE DATABASE\n', stderr: '' };
        }
        if (cmd === 'stop') {
          const c = containers.get(args[1]);
          if (c) c.state = 'exited';
          return { code: 0, stdout: args[1], stderr: '' };
        }
        if (cmd === 'start') {
          const c = containers.get(args[1]);
          if (c) c.state = 'running';
          return { code: 0, stdout: args[1], stderr: '' };
        }
        if (cmd === 'rm') {
          containers.delete(args[2]);
          return { code: 0, stdout: args[2], stderr: '' };
        }
        if (cmd === 'volume') {
          return { code: 0, stdout: args[3], stderr: '' };
        }
        return { code: 0, stdout: '', stderr: '' };
      },
    },
  );

  const createdReply = await manager.request(1, {
    action: 'create',
    sourceProfileId: sourceId,
    cloneSchema: true,
  });
  assert.equal(createdReply.dockerState, 'ready');
  assert.equal(createdReply.sandboxes.length, 1);
  const sb = createdReply.created;
  assert.ok(sb);
  assert.equal(sb.image, 'postgres:16');
  assert.ok(dockerCalls.some(c => c.args[0] === 'pull' && c.args[1] === 'postgres:16'), 'Should explicitly pull missing image');
  assert.equal(sb.runtimeState, 'running');
  assert.equal(sb.database, 'app_prod');
  assert.equal(sb.schemaWarnings?.length, 1);
  assert.match(sb.connectionUrl, /^postgresql:\/\/postgres:.+@127\.0\.0\.1:\d+\/app_prod$/);

  // Auto-registered DatabaseProfile exists and keeps managedSandboxId + projectId.
  const registered = savedProfiles.get(sb.registeredProfileId);
  assert.ok(registered);
  assert.equal(registered.profile.managedSandboxId, sb.id);
  assert.equal(registered.profile.projectId, projectId);
  assert.equal(await manager.getLocalPassword(sb.id), registered.password);

  // Stop & start lifecycle.
  const stopped = await manager.request(1, { action: 'stop', id: sb.id });
  assert.equal(stopped.sandboxes[0].runtimeState, 'stopped');
  const restarted = await manager.request(1, { action: 'start', id: sb.id });
  assert.equal(restarted.sandboxes[0].runtimeState, 'running');

  // Snapshot create / duplicate rejection / restore / delete lifecycle.
  const snapped = await manager.request(1, { action: 'createSnapshot', id: sb.id, name: 'base-dev' });
  assert.equal(snapped.sandboxes[0].snapshots.length, 1);
  assert.equal(snapped.sandboxes[0].snapshots[0].name, 'base-dev');
  assert.ok(dockerCalls.some(c => c.stdin?.includes('WITH TEMPLATE "app_prod"')));
  await assert.rejects(() => manager.request(1, { action: 'createSnapshot', id: sb.id, name: 'base-dev' }));

  const restored = await manager.request(1, { action: 'restoreSnapshot', id: sb.id, name: 'base-dev' });
  assert.equal(restored.sandboxes[0].snapshots.length, 1);
  assert.ok(dockerCalls.some(c => c.stdin?.includes('CREATE DATABASE "app_prod" WITH TEMPLATE')));

  const deletedSnap = await manager.request(1, { action: 'deleteSnapshot', id: sb.id, name: 'base-dev' });
  assert.equal(deletedSnap.sandboxes[0].snapshots.length, 0);

  // Re-running bootstrap with the same source + name should reuse the existing sandbox rather than creating a duplicate.
  const reused = await manager.ensureSandboxReady(1, {
    version: 1,
    mode: 'bootstrap',
    purpose: '同名重试复用',
    sourceConnectionId: sourceId,
    defaultConflict: 'ignore',
    autoResolveParents: true,
    maxParentDepth: 5,
    logicalForeignKeys: [],
    tables: [{ strategy: 'full', schema: 'public', name: 'orders', limit: 10 }],
  });
  assert.equal(reused.id, sb.id);
  assert.equal((await manager.list()).sandboxes.length, 1);

  // Remove with volume cleanup removes both container and registered profile.
  const removed = await manager.request(1, { action: 'remove', id: sb.id, removeVolume: true });
  assert.equal(removed.sandboxes.length, 0);
  assert.equal(savedProfiles.size, 0);
  assert.ok(dockerCalls.some(c => c.args[0] === 'volume' && c.args[1] === 'rm'));

  console.log('PASS: M1 DatabaseSandboxManager + ephemeral dump proxy unit tests.');
} finally {
  await rm(workDir, { recursive: true, force: true });
}
