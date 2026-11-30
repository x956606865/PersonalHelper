import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { PaneNginx } from '../src/main/terminal-nginx';
import { PanePm2 } from '../src/main/terminal-pm2';
import type { RemoteShell } from '../src/main/terminal-remote-shell';

function makeLocalShRemote(env: NodeJS.ProcessEnv, onTransfer?: (args: string[]) => void): RemoteShell {
  return {
    label: 'ssh-test-host',
    binary: '/bin/sh',
    env,
    kind: 'ssh',
    trusted: new Set<string>(),
    historyId: 'test-history',
    transferArgs(script: string, args: string[]) {
      onTransfer?.(args);
      return ['-c', script, '--', ...args];
    },
  } as unknown as RemoteShell;
}

async function countLines(file: string): Promise<number> {
  try {
    const content = await readFile(file, 'utf8');
    return content.split('\n').filter(Boolean).length;
  } catch {
    return 0;
  }
}

test('PanePm2 resolves nvm default alias without sourcing nvm.sh, caches binary path, and merges list + logs into a single SSH roundtrip', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'reipanel-pm2-speed-'));
  const socketServer = net.createServer();
  try {
    const home = path.join(root, 'home');
    const pm2Home = path.join(home, '.pm2');
    const nvmDir = path.join(home, '.nvm');
    const nodeBin = path.join(nvmDir, 'versions/node/v22.12.0/bin');
    const nvmLog = path.join(root, 'nvm-sourced.log');
    const pm2Log = path.join(root, 'pm2-calls.log');

    await mkdir(pm2Home, { recursive: true });
    await mkdir(path.join(nvmDir, 'alias/lts'), { recursive: true });
    await mkdir(nodeBin, { recursive: true });

    // Create a live unix domain socket at rpc.sock and point pm2.pid to current process PID.
    const sockPath = path.join(pm2Home, 'rpc.sock');
    await new Promise<void>(resolve => socketServer.listen(sockPath, resolve));
    await writeFile(path.join(pm2Home, 'pm2.pid'), String(process.pid) + '\n');

    // Configure nvm alias chain: default -> lts/* -> lts/jod -> v22.12.0
    await writeFile(path.join(nvmDir, 'alias/default'), 'lts/*\n');
    await writeFile(path.join(nvmDir, 'alias/lts/*'), 'lts/jod\n');
    await writeFile(path.join(nvmDir, 'alias/lts/jod'), 'v22.12.0\n');
    await writeFile(
      path.join(nvmDir, 'nvm.sh'),
      `echo sourced >> "${nvmLog}"\nexport PATH="${nodeBin}:$PATH"\n`
    );

    // Stub node and pm2 inside nvm version bin directory (absent from base PATH).
    const nodeStub = path.join(nodeBin, 'node');
    await writeFile(nodeStub, '#!/bin/sh\nexit 0\n');
    await chmod(nodeStub, 0o755);

    const pm2Stub = path.join(nodeBin, 'pm2');
    await writeFile(
      pm2Stub,
      `#!/bin/sh
echo "$1" >> "${pm2Log}"
if [ "$1" = jlist ]; then
  printf '%s' '[{"pm_id":0,"name":"api-service","pm2_env":{"status":"online","restart_time":2},"monit":{"cpu":3,"memory":20971520}}]'
  exit 0
fi
if [ "$1" = logs ]; then
  printf '[TAILING] Tailing last 100 lines\napi ready on :3000\n'
  exit 0
fi
exit 0
`
    );
    await chmod(pm2Stub, 0o755);

    let roundtrips = 0;
    const remote = makeLocalShRemote(
      { HOME: home, NVM_DIR: nvmDir, PATH: '/usr/bin:/bin' },
      () => { roundtrips++; }
    );
    const pm2 = new PanePm2(remote);

    // 1. Before installation scenario: when PM2_HOME or binary is missing, it should not permanently poison cache.
    const missingPm2 = new PanePm2(
      makeLocalShRemote({ HOME: path.join(root, 'empty-home'), PATH: '/usr/bin:/bin' })
    );
    const missingRes = await missingPm2.request({ kind: 'list' });
    assert.equal(missingRes.kind, 'missing');

    // 2. Combined list + logs request should complete in a SINGLE SSH roundtrip and 0 nvm.sh sources!
    const combined = await pm2.request({
      kind: 'list',
      home: pm2Home,
      logs: { id: 0, name: 'api-service', channel: 'all' },
    });
    assert.equal(roundtrips, 1, 'list with selected logs must execute in 1 SSH roundtrip');
    assert.equal(await countLines(nvmLog), 0, 'fast nvm alias resolution should avoid sourcing nvm.sh');
    assert.equal(combined.kind, 'list');
    assert.equal(combined.processes.length, 1);
    assert.equal(combined.processes[0]!.name, 'api-service');
    assert.ok(combined.logs, 'combined list response should carry selected process logs');
    assert.equal(combined.logs.output, 'api ready on :3000');

    // Verify log selection works with the revision created by the merged list+logs call.
    const selected = await pm2.request({ kind: 'selectLog', revision: combined.logs.revision, line: 1 });
    assert.equal(selected.kind, 'logSelection');

    // 3. Subsequent polling calls reuse cached binary directory in 1 roundtrip each.
    await pm2.request({ kind: 'list', home: pm2Home });
    assert.equal(roundtrips, 2);
    assert.equal(await countLines(nvmLog), 0);
  } finally {
    await new Promise<void>(resolve => socketServer.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

test('PaneNginx returns initialSite on first status and reuses cached layout on site/preview/logs without rescanning processes or nginx -V', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'reipanel-nginx-speed-'));
  try {
    const binDir = path.join(root, 'bin');
    const etcDir = path.join(root, 'etc/nginx');
    const sitesDir = path.join(etcDir, 'conf.d');
    const logDir = path.join(root, 'var/log/nginx');
    const vCalls = path.join(root, 'nginx-v.log');
    const psCalls = path.join(root, 'ps-calls.log');

    await mkdir(binDir, { recursive: true });
    await mkdir(sitesDir, { recursive: true });
    await mkdir(logDir, { recursive: true });

    const mainConf = path.join(etcDir, 'nginx.conf');
    await writeFile(mainConf, `http {\n    include ${sitesDir}/*.conf;\n}\n`);

    const siteConf = path.join(sitesDir, 'reipanel-app.example.com.conf');
    await writeFile(
      siteConf,
      [
        '# Managed by reiPanel Nginx',
        'server {',
        '    listen 8080;',
        '    server_name app.example.com;',
        `    access_log "${logDir}/reipanel-app.example.com.access.log";`,
        `    error_log "${logDir}/reipanel-app.example.com.error.log";`,
        '    location ^~ /.well-known/acme-challenge/ {',
        '        root /var/lib/reipanel/acme;',
        '        try_files $uri =404;',
        '    }',
        '    location / {',
        '        proxy_pass http://127.0.0.1:3000;',
        '        proxy_set_header Host $host;',
        '    }',
        '}',
        '',
      ].join('\n')
    );
    await writeFile(path.join(logDir, 'reipanel-app.example.com.access.log'), '127.0.0.1 - GET / 200\n');

    // Stub nginx binary (-V logs invocation) and ps binary (logs process table scan).
    const nginxStub = path.join(binDir, 'nginx');
    await writeFile(
      nginxStub,
      `#!/bin/sh
if [ "$1" = "-V" ]; then
  echo v >> "${vCalls}"
  printf 'nginx version: nginx/1.26.2\\nconfigure arguments: --prefix=${etcDir} --conf-path=${mainConf} --http-log-path=${logDir}/access.log\\n' >&2
  exit 0
fi
exit 0
`
    );
    await chmod(nginxStub, 0o755);

    const psStub = path.join(binDir, 'ps');
    await writeFile(
      psStub,
      `#!/bin/sh
echo ps >> "${psCalls}"
printf '101 1 0 nginx: master process ${nginxStub}\\n102 101 0 nginx: worker process\\n'
`
    );
    await chmod(psStub, 0o755);

    let roundtrips = 0;
    const remote = makeLocalShRemote(
      { PATH: `${binDir}:/usr/bin:/bin`, HOME: root },
      () => { roundtrips++; }
    );
    const nginx = new PaneNginx(remote);

    // 1. First status call runs full probe once and already includes initialSite!
    const status = await nginx.request({ kind: 'status' });
    assert.equal(status.kind, 'status');
    assert.equal(status.installed, true);
    assert.equal(status.running, true);
    assert.deepEqual(status.sites, ['app.example.com']);
    assert.ok(status.initialSite, 'first status response should inline initialSite to eliminate waterfall roundtrip');
    assert.equal(status.initialSite.domain, 'app.example.com');
    assert.equal(status.initialSite.port, 8080);
    assert.equal(status.initialSite.upstream, 'http://127.0.0.1:3000');
    assert.equal(roundtrips, 1);
    assert.equal(await countLines(vCalls), 1);
    assert.equal(await countLines(psCalls), 1);

    // 2. Subsequent site, preview, and logs calls hit cached layout without invoking nginx -V or ps!
    const site = await nginx.request({ kind: 'site', domain: 'app.example.com' });
    assert.equal(site.kind, 'site');
    assert.equal(site.port, 8080);

    const preview = await nginx.request({
      kind: 'preview',
      domain: 'app.example.com',
      port: 8080,
      upstream: 'http://127.0.0.1:4000',
    });
    assert.equal(preview.kind, 'preview');
    assert.match(preview.after, /127\.0\.0\.1:4000/);

    const logs = await nginx.request({ kind: 'logs', domain: 'app.example.com', channel: 'access' });
    assert.equal(logs.kind, 'result');
    assert.match(logs.output, /GET \/ 200/);

    assert.equal(await countLines(vCalls), 1, 'cached site/preview/logs must not re-run nginx -V');
    assert.equal(await countLines(psCalls), 1, 'cached site/preview/logs must not rescan full process table');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
