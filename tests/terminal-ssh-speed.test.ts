import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import test from 'node:test';
import { PaneGit } from '../src/main/terminal-git';
import { PaneNginx } from '../src/main/terminal-nginx';
import { PanePm2 } from '../src/main/terminal-pm2';
import { RemoteShell } from '../src/main/terminal-remote-shell';

class MockSshShell extends RemoteShell {
  sshSpawns = 0;
  bashrcRunsFile: string;
  constructor(env: NodeJS.ProcessEnv, bashrcRunsFile: string) {
    super('prod-ssh-server', path.resolve('src/main/terminal-zsh/.zshenv'), '/bin/sh', env, 'ssh');
    this.bashrcRunsFile = bashrcRunsFile;
  }
  protected channel(command: string): string[] {
    this.sshSpawns++;
    // Simulate sshd invoking login bash with SSH_SOURCE_BASHRC noise on every new SSH channel!
    const wrapped = `echo bashrc >> "${this.bashrcRunsFile}"\necho "Welcome to Ubuntu 24.04 LTS"\nexec /bin/sh -c "$1"`;
    return ['-c', wrapped, '--', command];
  }
}

async function countLines(file: string): Promise<number> {
  try {
    const content = await readFile(file, 'utf8');
    return content.split('\n').filter(Boolean).length;
  } catch {
    return 0;
  }
}

test('RemoteShell persistent /bin/sh stream serves multiple PaneNginx and PaneGit requests over 1 SSH channel and tolerates MOTD noise + auto-reconnects', async () => {
  const base = path.resolve('.cache/terminal-ssh-speed-tests');
  await mkdir(base, { recursive: true });
  const root = await realpath(await mkdtemp(path.join(base, 'persistent-sh-')));
  try {
    const binDir = path.join(root, 'bin');
    const etcDir = path.join(root, 'etc/nginx');
    const sitesDir = path.join(etcDir, 'conf.d');
    const logDir = path.join(root, 'var/log/nginx');
    const repoDir = path.join(root, 'repo');
    const bashrcLog = path.join(root, 'bashrc.log');
    const vCalls = path.join(root, 'nginx-v.log');
    const psCalls = path.join(root, 'ps-calls.log');

    await mkdir(binDir, { recursive: true });
    await mkdir(sitesDir, { recursive: true });
    await mkdir(logDir, { recursive: true });
    await mkdir(repoDir, { recursive: true });

    execFileSync('/usr/bin/git', ['-C', repoDir, 'init', '-q', '-b', 'main']);
    await writeFile(path.join(repoDir, 'index.js'), 'console.log(1);\n');
    execFileSync('/usr/bin/git', ['-C', repoDir, 'add', '.']);
    execFileSync('/usr/bin/git', ['-C', repoDir, '-c', 'user.name=Ops', '-c', 'user.email=ops@test', 'commit', '-qm', 'init release']);

    const mainConf = path.join(etcDir, 'nginx.conf');
    await writeFile(mainConf, `http {\n    include ${sitesDir}/*.conf;\n}\n`);
    await writeFile(
      path.join(sitesDir, 'reipanel-app.example.com.conf'),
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
    await writeFile(path.join(logDir, 'reipanel-app.example.com.access.log'), '127.0.0.1 - GET /health 200\n');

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

    const remote = new MockSshShell(
      { PATH: `${binDir}:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin`, HOME: root },
      bashrcLog
    );
    const nginx = new PaneNginx(remote);
    const gitPane = new PaneGit(remote);

    try {
      // Execute 6 requests across both Nginx and Git tools!
      const status = await nginx.request({ kind: 'status' });
      assert.equal(status.kind, 'status');
      assert.ok(status.initialSite);
      assert.equal(status.initialSite.domain, 'app.example.com');

      const site = await nginx.request({ kind: 'site', domain: 'app.example.com' });
      assert.equal(site.kind, 'site');

      const preview = await nginx.request({
        kind: 'preview',
        domain: 'app.example.com',
        port: 8080,
        upstream: 'http://127.0.0.1:4000',
      });
      assert.equal(preview.kind, 'preview');

      const logs = await nginx.request({ kind: 'logs', domain: 'app.example.com', channel: 'access' });
      assert.equal(logs.kind, 'result');
      assert.match(logs.output, /GET \/health 200/);

      const gitSnap1 = await gitPane.request({ kind: 'inspect', cwd: repoDir });
      assert.equal(gitSnap1.kind, 'repository');
      assert.equal(gitSnap1.head.subject, 'init release');

      const gitSnap2 = await gitPane.request({ kind: 'inspect', cwd: repoDir });
      assert.equal(gitSnap2.kind, 'repository');

      // Crucial assertion: all 6 requests shared ONE persistent SSH channel!
      assert.equal(remote.sshSpawns, 1, 'all 6 tool requests must reuse a single persistent SSH channel');
      assert.equal(await countLines(bashrcLog), 1, '.bashrc only ran once when opening the persistent stream');
      assert.equal(await countLines(vCalls), 1);
      assert.equal(await countLines(psCalls), 1);

      // Simulate transport drop and verify transparent reconnect on next call
      remote.closePersistent();
      const gitSnap3 = await gitPane.request({ kind: 'inspect', cwd: repoDir });
      assert.equal(gitSnap3.kind, 'repository');
      assert.equal(remote.sshSpawns, 2, 'dropped persistent stream transparently reconnects on next call');
    } finally {
      remote.closePersistent();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('PanePm2 maintains a persistent Node RPC bridge over 1 SSH channel, reuses rpc.sock connection, and reads log tails directly from disk', async () => {
  // Keep path under macOS 104-byte Unix domain socket sun_path limit.
  const root = await mkdtemp('/tmp/rei-pm2-');
  const socketServer = net.createServer();
  try {
    const home = path.join(root, 'home');
    const pm2Home = path.join(home, '.pm2');
    const inactiveHome = path.join(home, 'inactive-pm2');
    const logsDir = path.join(pm2Home, 'logs');
    const nvmDir = path.join(home, '.nvm');
    const nodeVerDir = path.join(nvmDir, 'versions/node/v22.12.0');
    const nodeBinDir = path.join(nodeVerDir, 'bin');
    const pm2PkgDir = path.join(nodeVerDir, 'lib/node_modules/pm2');
    const bashrcLog = path.join(root, 'bashrc.log');
    const rpcEventsLog = path.join(root, 'rpc-events.log');

    await mkdir(logsDir, { recursive: true });
    await mkdir(inactiveHome, { recursive: true });
    await mkdir(path.join(nvmDir, 'alias'), { recursive: true });
    await mkdir(nodeBinDir, { recursive: true });
    await mkdir(path.join(pm2PkgDir, 'bin'), { recursive: true });

    // Live rpc.sock and valid PID for active PM2_HOME
    await new Promise<void>(resolve => socketServer.listen(path.join(pm2Home, 'rpc.sock'), resolve));
    await writeFile(path.join(pm2Home, 'pm2.pid'), String(process.pid) + '\n');

    // Configure fuzzy nvm alias "22" (e.g. from `nvm install 22`, not exact `v22.12.0`!)
    await writeFile(path.join(nvmDir, 'alias/default'), '22\n');

    // Symlink real system node into nvm version bin dir
    const realNode = process.execPath;
    await writeFile(path.join(nodeBinDir, 'node'), `#!/bin/sh\nexec "${realNode}" "$@"\n`);
    await chmod(path.join(nodeBinDir, 'node'), 0o755);

    // Create realistic pm2 package with .custom programmatic API class
    const outLogFile = path.join(logsDir, 'api-out.log');
    const errLogFile = path.join(logsDir, 'api-err.log');
    await writeFile(outLogFile, 'Server listening on :3000\nHealth check OK\n');
    await writeFile(errLogFile, 'Upstream timeout warning\nRequest failed 502\n');

    await writeFile(path.join(pm2PkgDir, 'package.json'), JSON.stringify({ name: 'pm2', version: '5.4.2', main: 'index.js' }));
    await writeFile(
      path.join(pm2PkgDir, 'index.js'),
      `const fs = require('node:fs');
let restarts = 1;
let status = 'online';
class CustomPM2 {
  constructor(opts) {
    this.home = opts && opts.pm2_home;
  }
  connect(cb) {
    fs.appendFileSync(${JSON.stringify(rpcEventsLog)}, 'connect:' + this.home + '\\n');
    cb(null);
  }
  disconnect(cb) {
    fs.appendFileSync(${JSON.stringify(rpcEventsLog)}, 'disconnect:' + this.home + '\\n');
    if (cb) cb(null);
  }
  list(cb) {
    fs.appendFileSync(${JSON.stringify(rpcEventsLog)}, 'list\\n');
    cb(null, [{
      pm_id: 0,
      name: 'payments-api',
      monit: { cpu: 2.5, memory: 31457280 },
      pm2_env: {
        status,
        restart_time: restarts,
        pm_out_log_path: ${JSON.stringify(outLogFile)},
        pm_err_log_path: ${JSON.stringify(errLogFile)},
        SECRET_GIANT_ENV: 'x'.repeat(32768)
      }
    }]);
  }
  restart(id, cb) {
    fs.appendFileSync(${JSON.stringify(rpcEventsLog)}, 'restart:' + id + '\\n');
    restarts += 1;
    status = 'online';
    cb(null);
  }
  stop(id, cb) {
    fs.appendFileSync(${JSON.stringify(rpcEventsLog)}, 'stop:' + id + '\\n');
    status = 'stopped';
    cb(null);
  }
}
module.exports = { custom: CustomPM2 };
`
    );
    await writeFile(path.join(pm2PkgDir, 'bin/pm2'), '#!/usr/bin/env node\n');
    await chmod(path.join(pm2PkgDir, 'bin/pm2'), 0o755);
    execFileSync('/bin/ln', ['-s', '../lib/node_modules/pm2/bin/pm2', path.join(nodeBinDir, 'pm2')]);

    const remote = new MockSshShell(
      { HOME: home, NVM_DIR: nvmDir, PATH: '/usr/bin:/bin' },
      bashrcLog
    );
    const pm2 = new PanePm2(remote);

    try {
      // 1. Initial list + merged logs ('all')
      const first = await pm2.request({
        kind: 'list',
        home: pm2Home,
        logs: { id: 0, name: 'payments-api', channel: 'all' },
      });
      assert.equal(first.kind, 'list');
      assert.equal(first.processes.length, 1);
      assert.equal(first.processes[0]!.restarts, 1);
      assert.ok(first.logs);
      assert.match(first.logs.output, /Server listening on :3000/);
      assert.match(first.logs.output, /Request failed 502/);

      // 2. Subsequent poll list
      const second = await pm2.request({ kind: 'list', home: pm2Home });
      assert.equal(second.kind, 'list');

      // 3. Switch log channel to 'out' only
      const outLogs = await pm2.request({ kind: 'logs', home: pm2Home, id: 0, name: 'payments-api', channel: 'out' });
      assert.equal(outLogs.kind, 'logs');
      assert.equal(outLogs.output, 'Server listening on :3000\nHealth check OK');

      // 4. Switch log channel to 'err' only and select last line for log chat
      const errLogs = await pm2.request({ kind: 'logs', home: pm2Home, id: 0, name: 'payments-api', channel: 'err' });
      assert.equal(errLogs.kind, 'logs');
      assert.equal(errLogs.output, 'Upstream timeout warning\nRequest failed 502');
      const sel = await pm2.request({ kind: 'selectLog', revision: errLogs.revision, line: 2 });
      assert.equal(sel.kind, 'logSelection');

      // 5. Restart process over persistent RPC bridge
      const restarted = await pm2.request({ kind: 'restart', home: pm2Home, id: 0, name: 'payments-api' });
      assert.equal(restarted.kind, 'changed');
      const afterRestart = await pm2.request({ kind: 'list', home: pm2Home });
      assert.equal(afterRestart.kind, 'list');
      assert.equal(afterRestart.processes[0]!.restarts, 2);

      // 6. Stop process over persistent RPC bridge
      await pm2.request({ kind: 'stop', home: pm2Home, id: 0, name: 'payments-api' });
      const afterStop = await pm2.request({ kind: 'list', home: pm2Home });
      assert.equal(afterStop.kind, 'list');
      assert.equal(afterStop.processes[0]!.status, 'stopped');

      // 7. Querying an inactive PM2_HOME must return 'inactive' WITHOUT spawning a daemon or connecting!
      const inactive = await pm2.request({ kind: 'list', home: inactiveHome });
      assert.equal(inactive.kind, 'inactive');
      assert.equal(existsSync(path.join(inactiveHome, 'pm2.pid')), false);

      // Crucial assertions:
      // Across ALL 8 operations, only ONE SSH channel was ever opened, and PM2 RPC connected ONCE!
      assert.equal(remote.sshSpawns, 1, 'PanePm2 must hold 1 persistent SSH worker across all list/logs/restart/stop requests');
      assert.equal(await countLines(bashrcLog), 1, 'login shell .bashrc ran only once');
      const events = (await readFile(rpcEventsLog, 'utf8')).trim().split('\n');
      assert.equal(events.filter(e => e.startsWith('connect:')).length, 1, 'PM2 rpc.sock connected only once');
    } finally {
      pm2.dispose();
      remote.closePersistent();
    }
  } finally {
    await new Promise<void>(resolve => socketServer.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});

test('RemoteShell persistent queue isolates queued call timeouts (#17) and PanePm2 deduplicates merged log file (#16)', async () => {
  const root = await mkdtemp('/tmp/rei-pm2-q-');
  const socketServer = net.createServer();
  try {
    const bashrcLog = path.join(root, 'bashrc.log');
    const remote = new MockSshShell({ PATH: '/usr/bin:/bin', HOME: root }, bashrcLog);
    try {
      // #17: Slow command takes 250ms with 2000ms budget; queued fast sample has 80ms budget.
      // Queued call must NOT start its execution timer until dispatched, nor kill the slow in-flight command!
      const [slowRes, fastRes] = await Promise.all([
        remote.execPersistent('sleep 0.25; printf slow-ok', [], { timeout: 2000 }),
        remote.execPersistent('printf fast-ok', [], { timeout: 120 }),
      ]);
      assert.equal(slowRes.stdout, 'slow-ok');
      assert.equal(fastRes.stdout, 'fast-ok');
    } finally {
      remote.closePersistent();
    }

    // #16: PM2 process configured with identical pm_out_log_path and pm_err_log_path must not duplicate lines in 'all'
    const home = path.join(root, 'home');
    const pm2Home = path.join(home, '.pm2');
    const nodeBin = path.join(home, 'bin');
    const pm2Pkg = path.join(home, 'lib/node_modules/pm2');
    const sharedLog = path.join(pm2Home, 'logs/combined.log');
    await mkdir(path.dirname(sharedLog), { recursive: true });
    await mkdir(nodeBin, { recursive: true });
    await mkdir(path.join(pm2Pkg, 'bin'), { recursive: true });
    await new Promise<void>(resolve => socketServer.listen(path.join(pm2Home, 'rpc.sock'), resolve));
    await writeFile(path.join(pm2Home, 'pm2.pid'), String(process.pid) + '\n');
    await writeFile(sharedLog, 'line-A\nline-B\n');
    await writeFile(path.join(nodeBin, 'node'), `#!/bin/sh\nexec "${process.execPath}" "$@"\n`);
    await chmod(path.join(nodeBin, 'node'), 0o755);
    await writeFile(path.join(pm2Pkg, 'package.json'), JSON.stringify({ name: 'pm2', main: 'index.js' }));
    await writeFile(
      path.join(pm2Pkg, 'index.js'),
      `class CustomPM2 {
  connect(cb) { cb(null); }
  disconnect(cb) { if (cb) cb(null); }
  list(cb) {
    cb(null, [{
      pm_id: 0,
      name: 'merged-app',
      monit: { cpu: 0, memory: 1024 },
      pm2_env: { status: 'online', restart_time: 0, pm_out_log_path: ${JSON.stringify(sharedLog)}, pm_err_log_path: ${JSON.stringify(sharedLog)} }
    }]);
  }
}
module.exports = { custom: CustomPM2 };
`
    );
    await writeFile(path.join(pm2Pkg, 'bin/pm2'), '#!/usr/bin/env node\n');
    await chmod(path.join(pm2Pkg, 'bin/pm2'), 0o755);
    execFileSync('/bin/ln', ['-s', '../lib/node_modules/pm2/bin/pm2', path.join(nodeBin, 'pm2')]);

    const pm2Remote = new MockSshShell({ HOME: home, PATH: `${nodeBin}:/usr/bin:/bin` }, bashrcLog);
    const pm2 = new PanePm2(pm2Remote);
    try {
      const view = await pm2.request({
        kind: 'list',
        home: pm2Home,
        logs: { id: 0, name: 'merged-app', channel: 'all' },
      });
      assert.equal(view.kind, 'list');
      assert.equal(view.logs?.output, 'line-A\nline-B', '#16: shared log file must not duplicate lines');
    } finally {
      pm2.dispose();
      pm2Remote.closePersistent();
    }
  } finally {
    await new Promise<void>(resolve => socketServer.close(() => resolve()));
    await rm(root, { recursive: true, force: true });
  }
});
