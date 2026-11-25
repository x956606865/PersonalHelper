import {listListeningPorts} from '../src/main/listening-ports';
import assert from 'node:assert/strict';
import test from 'node:test';
import { LocalToolsHost } from '../src/main/local-tools-host';
import type { ExecOutcome } from '../src/main/local-tools-host';

// Field output as printed by a real `lsof -nP -iTCP -sTCP:LISTEN -F pcLn` on macOS.
const lsof = ['p751', 'cControlCenter', 'Lme', 'f9', 'n*:7000', 'f10', 'n*:7000', 'p4242', 'cnode', 'Lme', 'f20', 'n127.0.0.1:3000', 'f21', 'n[::1]:3000', ''].join('\n');
const brew = JSON.stringify([{ name: 'redis', status: 'started', user: 'me' }, { name: 'postgresql@17', status: 'none', user: null }, { name: 'bad name', status: 'none' }]);

test('reads port listeners and brew services, ends only a process that still holds the port, and runs a command in the right directory', async () => {
  const calls: Array<{ file: string; args: string[]; cwd?: string }> = [];
  const killed: number[] = [];
  let clock = 0;
  const outcome = (stdout: string, code: ExecOutcome['code'] = 0): ExecOutcome => ({ code, stdout, stderr: '' });
  const host = new LocalToolsHost({
    environment: async () => ({ PATH: '/opt/homebrew/bin' }), shell: () => '/bin/zsh', home: () => '/Users/me',
    projectDirectory: async id => id.endsWith('1') ? '/Users/me/work/app' : undefined,
    now: () => clock, wait: async () => {}, kill: pid => { killed.push(pid); },
    exec: async (file, args, options) => {
      calls.push({ file, args, cwd: options.cwd });
      return file === 'lsof' ? outcome(lsof, 1) : file === 'brew' ? outcome(args[1] === 'list' ? brew : '') : outcome('hello\n');
    },
  });
  const id = (n: number) => '10ca1000-0000-4000-8000-' + String(n).padStart(12, '0');

  // One listener per process even when it holds an IPv4 and an IPv6 socket; a free port has none.
  assert.deepEqual(await host.request('localTools.listPorts', { ports: [3000, 7000, 5432] }), { ok: true, value: [
    { port: 3000, listeners: [{ pid: 4242, command: 'node', user: 'me' }] },
    { port: 7000, listeners: [{ pid: 751, command: 'ControlCenter', user: 'me' }] },
    { port: 5432, listeners: [] },
  ] });

  // DASH-R11: a pid that is not on that port is refused, so a stale card cannot end an unrelated process.
  assert.equal((await host.request('localTools.endPortProcess', { port: 3000, pid: 751 })).ok, false);
  assert.deepEqual(killed, []);
  assert.equal((await host.request('localTools.endPortProcess', { port: 3000, pid: 4242 })).ok, true);
  assert.deepEqual(killed, [4242]);

  clock += 10_000;
  assert.deepEqual(await host.request('localTools.listBrewServices', {}), { ok: true, value: { state: 'ready',
    services: [{ name: 'postgresql@17', status: 'none' }, { name: 'redis', status: 'started' }] } });
  assert.equal((await host.request('localTools.brewAction', { name: 'redis; rm -rf /', action: 'stop' })).ok, false);
  assert.equal((await host.request('localTools.brewAction', { name: 'redis', action: 'stop' })).ok, true);
  assert.deepEqual(calls.filter(call => call.file === 'brew').map(call => call.args),
    [['services', 'list', '--json'], ['services', 'stop', 'redis'], ['services', 'list', '--json']]);

  // DASH-R13: the command goes to the login shell as one argument; the directory comes from the project, never from the page.
  const ran = await host.request('localTools.runCommand', { command: 'echo hello', projectId: id(1) });
  assert.deepEqual(calls.at(-1), { file: '/bin/zsh', args: ['-c', 'echo hello'], cwd: '/Users/me/work/app' });
  assert.deepEqual(ran.ok && { ...ran.value, ranAt: '' }, { exitCode: 0, timedOut: false, output: 'hello\n', truncated: false, ranAt: '' });
  await host.request('localTools.runCommand', { command: 'pwd', projectId: null });
  assert.equal(calls.at(-1)!.cwd, '/Users/me');
  assert.equal((await host.request('localTools.runCommand', { command: 'pwd', projectId: id(2) })).ok, false);
});


test('keeps IPv6 listeners, shared sockets and sockets whose process is hidden by the SSH account', async () => {
  const rows = await listListeningPorts({readFileNames: async () => [
    'ss',
    'LISTEN 0 128 [::1]:5432 [::]:*',
    'LISTEN 0 128 0.0.0.0:80 0.0.0.0:* users:(("nginx",pid=42,fd=4),("nginx",pid=41,fd=4))',
  ].join('\n')});
  assert.deepEqual(rows, [
    {port:80,address:'0.0.0.0',pid:41,process:'nginx'},
    {port:80,address:'0.0.0.0',pid:42,process:'nginx'},
    {port:5432,address:'::1',pid:null,process:null},
  ]);
});
