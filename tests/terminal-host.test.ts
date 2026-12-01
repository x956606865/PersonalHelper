import assert from 'node:assert/strict';
import test from 'node:test';
import { homedir, tmpdir } from 'node:os';
import {mkdtemp,rm} from 'node:fs/promises';
import {TransferSelections,type UploadEntry} from '../src/main/terminal-file-transfer';
import {SshFileAccess} from '../src/main/ssh-file-access';
import path from 'node:path';
import type { TerminalEvent } from '../src/contracts/terminal';
import { terminalEnvironment, TerminalHost } from '../src/main/terminal-host';
import { QuitCoordinator } from '../src/main/quit-coordinator';

test('zsh tabs skip Oh My Zsh ls probing by default and respect explicit settings', () => {
  const base: NodeJS.ProcessEnv = {};
  assert.equal(terminalEnvironment(base, '/opt/homebrew/bin/zsh').DISABLE_LS_COLORS, 'true');
  assert.equal(terminalEnvironment(base, '/bin/bash').DISABLE_LS_COLORS, undefined);
  assert.equal(base.DISABLE_LS_COLORS, undefined);
  assert.equal(terminalEnvironment({ DISABLE_LS_COLORS: 'false' }, '/bin/zsh').DISABLE_LS_COLORS, 'false');
});

function harness() {
  const events: Array<[number, TerminalEvent]> = [];
  const writes: Array<string | Buffer> = [];
  const sizes: number[][] = [];
  const directories: string[] = [];
  const processes: Array<{ emit(data: string): void; finish(code: number): void }> = [];
  const host = new TerminalHost((owner, event) => events.push([owner, event]), (_cols, _rows, cwd) => {
    directories.push(cwd);
    let data: ((value: string) => void) | undefined;
    let exit: ((value: { exitCode: number }) => void) | undefined;
    const listeners = {
      emit: (text: string) => data?.(text),
      finish: (code: number) => exit?.({ exitCode: code }),
    };
    processes.push(listeners);
    return {
      pid: processes.length,
      onData: fn => { data = fn; return { dispose() { data = undefined; } }; },
      onExit: fn => { exit = fn; return { dispose() { exit = undefined; } }; },
      write: value => { writes.push(value); },
      resize: (cols, rows) => { sizes.push([cols, rows]); },
      kill: () => { queueMicrotask(() => listeners.finish(0)); },
    };
  });
  return { host, events, writes, sizes, processes, directories };
}

test('restored panes start in their saved directory, falling back to home for a missing path', () => {
  const { host, directories, writes } = harness();
  host.create(1, 'existing', 80, 24, undefined, process.cwd());
  host.create(1, 'missing', 80, 24, undefined, path.join(process.cwd(), crypto.randomUUID()));
  assert.deepEqual(directories, [process.cwd(), homedir()]);
  assert.deepEqual(writes, []);
});

test('independent PTYs only accept input, resize and close from their owning window', async () => {
  const { host, events, writes, sizes, processes } = harness();
  host.create(1, 'a', 80, 24);
  host.create(2, 'b', 80, 24);
  assert.throws(() => host.create(1, 'a', 80, 24));
  assert.throws(() => host.create(2, 'foreign-split', 80, 24, 'a'), /不属于当前窗口/);
  for (const action of [() => host.write(2, 'a', 'wrong'), () => host.resize(2, 'a', 80, 25), () => host.close(2, 'a')]) {
    assert.throws(action);
  }
  assert.throws(() => host.resize(1, 'a', 0, 20));
  host.resize(1, 'a', 130, 40);
  host.write(2, 'b', 'pwd\r');
  processes[1]!.emit('B');
  processes[0]!.emit('A');
  processes[0]!.finish(7);
  processes[0]!.emit('late');
  assert.deepEqual(writes, ['pwd\r']);
  assert.deepEqual(sizes, [[130, 40]]);
  assert.deepEqual(events, [[2, { id: 'b', type: 'data', data: 'B' }], [1, { id: 'a', type: 'data', data: 'A' }],
    [1, { id: 'a', type: 'exit', code: 7 }]]);
  assert.equal(host.summary().length, 1);
  assert.equal(host.countForWindow(1), 0);
  assert.equal(host.countForWindow(2), 1);
  await host.close(2, 'b');
  assert.equal(host.summary().length, 0);
});

test('legacy mouse reports retain single byte coordinates beside UTF-8 text input', () => {
  const { host, writes } = harness();
  host.create(1, 'mouse', 200, 40);
  const report = String.fromCharCode(27, 91, 77, 32, 165, 40);
  assert.throws(() => host.write(2, 'mouse', report, true));
  host.write(1, 'mouse', report, true);
  host.write(1, 'mouse', '汉字');
  assert.deepEqual(writes, [Buffer.from([27, 91, 77, 32, 165, 40]), '汉字']);
});

test('combined quit confirmation leaves terminal usable on cancel and closes it on confirm', async () => {
  const { host, writes } = harness();
  host.create(11, 'codex', 100, 30);
  let confirms = 0;
  let appClosed = false;
  const quit = new QuitCoordinator({
    owned: async () => [{ projectName: 'project', name: 'service', orphan: false }, ...host.summary()],
    confirm: async all => {
      assert.equal(all.length, 2);
      assert.throws(() => host.create(11, 'new', 100, 30));
      return ++confirms === 2;
    },
    setQuitting: value => host.setQuitting(value),
    stopAll: () => host.stopAll(),
    close: async () => 0,
    exit: () => { appClosed = true; },
  });
  await quit.request();
  assert.equal(appClosed, false);
  host.write(11, 'codex', 'continuing');
  assert.deepEqual(writes, ['continuing']);
  await quit.request();
  assert.equal(appClosed, true);
  assert.equal(confirms, 2);
  assert.deepEqual(host.summary(), []);
});

test('startup failure can be retried with the same view id', () => {
  const host = new TerminalHost(() => {}, () => { throw new Error('spawn-helper failed'); });
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.throws(() => host.create(1, 'retry', 80, 24), /spawn-helper failed/);
  }
  assert.deepEqual(host.summary(), []);
});

test('SSH transfer selections move as a batch to a job on the originating pane only',()=>{
  const choices=new TransferSelections<UploadEntry>();
  const paths=['/one/log.txt','/two/log.txt'].map(source=>({source,name:'log.txt',kind:'file' as const}));
  const ids=choices.select(1,'pane-a','/remote',paths).map(entry=>entry.id);
  assert.throws(()=>choices.take(2,'pane-a','/remote',ids));
  assert.throws(()=>choices.take(1,'pane-b','/remote',ids));
  assert.throws(()=>choices.take(1,'pane-a','/other',ids));
  assert.throws(()=>choices.take(1,'pane-a','/remote',[ids[0]!,'missing']));
  assert.deepEqual(choices.take(1,'pane-a','/remote',ids).map(entry=>entry.source),paths.map(entry=>entry.source));
  assert.throws(()=>choices.take(1,'pane-a','/remote',ids));
});

test('SSH remembers a selected file for its role across restarts', async () => {
  const dir=await mkdtemp(path.join(tmpdir(),'rei-ssh-grants-'));
  try{
    const files=new SshFileAccess(dir);
    const host={target:'fixture',config:'/custom/fixture-config'};
    await assert.rejects(files.authorize(host,async entries=>{
      assert.deepEqual(entries,[{kind:'config',path:host.config}]);return false;
    }));
    await files.authorize(host,async entries=>entries.length===1);
    const reopened=new SshFileAccess(dir);
    await reopened.authorize(host,()=>assert.fail('Unexpected repeat confirmation'));
    await assert.rejects(reopened.authorize({...host,auth:{method:'key',identity:host.config}},async entries=>{
      assert.deepEqual(entries,[{kind:'identity',path:host.config}]);return false;
    }));
  }finally{await rm(dir,{recursive:true,force:true});}
});

test('closing a container shell pane disposes its persistent exec channel (#15)', () => {
  const { host, processes } = harness();
  host.create(1, 'container-pane', 80, 24);
  const sessions = (host as unknown as {
    sessions: Map<string, { containerShell?: unknown; agentTarget?: { closePersistent(): void } }>;
  }).sessions;
  const session = sessions.get('container-pane')!;
  let persistentClosed = 0;
  session.containerShell = { id: 'deadbeef1234', target: {} };
  session.agentTarget = { closePersistent: () => { persistentClosed += 1; } };
  processes[0]!.finish(0);
  assert.equal(persistentClosed, 1, '#15: container shell exit must close its persistent exec channel');
});
