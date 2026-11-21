import assert from 'node:assert/strict';
import test from 'node:test';
import { describeOwned, QuitCoordinator, QUIT_STOP_DEADLINE_MS } from '../src/main/quit-coordinator';
import type { OwnedProcessSummary } from '../src/main/quit-coordinator';

function harness(owned: OwnedProcessSummary[], answers: boolean[] = [], options: { stopFails?: boolean } = {}) {
  const calls: string[] = [];
  let release: (() => void) | undefined;
  const coordinator = new QuitCoordinator({
    owned: async () => { calls.push('owned'); return owned; },
    confirm: async () => {
      calls.push('confirm');
      if (!answers.length) await new Promise<void>(resolve => { release = resolve; });
      return answers.shift() ?? true;
    },
    setQuitting: quitting => calls.push(`quitting:${quitting}`),
    stopAll: async deadline => { calls.push(`stopAll:${deadline}`); if (options.stopFails) throw new Error('boom'); },
    close: async () => { calls.push('close'); return 0; },
    exit: code => calls.push(`exit:${code}`),
  });
  return { coordinator, calls, answer: () => release?.() };
}
const api = { projectName: '项目 A', name: 'API', orphan: false };

test('without owned processes quitting closes immediately and never asks', async () => {
  const { coordinator, calls } = harness([]);
  await coordinator.request();
  assert.deepEqual(calls, ['quitting:true', 'owned', `stopAll:${QUIT_STOP_DEADLINE_MS}`, 'close', 'exit:0']);
  assert.equal(QUIT_STOP_DEADLINE_MS, 10_000);
});

test('cancel keeps the app and its services; a later quit asks again; confirm stops before closing', async () => {
  const { coordinator, calls } = harness([api], [false, true]);
  await coordinator.request();
  assert.deepEqual(calls, ['quitting:true', 'owned', 'confirm', 'quitting:false']);
  assert.equal(coordinator.closing, false);
  calls.length = 0;
  await coordinator.request();
  assert.deepEqual(calls, ['quitting:true', 'owned', 'confirm', `stopAll:${QUIT_STOP_DEADLINE_MS}`, 'close', 'exit:0']);
});

test('repeated quit requests while the dialog is open do not open a second dialog', async () => {
  const { coordinator, calls, answer } = harness([api]);
  const first = coordinator.request();
  await new Promise(resolve => setTimeout(resolve, 0));
  await coordinator.request();
  await coordinator.request();
  answer();
  await first;
  assert.equal(calls.filter(call => call === 'confirm').length, 1);
  assert.equal(calls.at(-1), 'exit:0');
});

test('an unavailable quit prompt preserves the live processes and permits a later quit', async () => {
  const calls: string[] = [];
  let attempts = 0;
  const quit = new QuitCoordinator({
    owned: async () => [api],
    confirm: async () => { if (++attempts === 1) throw new Error('Prompt unavailable'); return true; },
    setQuitting: flag => calls.push('quitting:' + flag),
    stopAll: async () => { calls.push('stop'); },
    close: async () => 0,
    exit: () => calls.push('exit'),
  });
  await quit.request();
  assert.deepEqual(calls, ['quitting:true', 'quitting:false']);
  await quit.request();
  assert.deepEqual(calls.slice(2), ['quitting:true', 'stop', 'exit']);
});

test('system shutdown skips the dialog, and a failed stop still closes with a failure code', async () => {
  const shutdown = harness([api]);
  shutdown.coordinator.markSystemShutdown();
  await shutdown.coordinator.request();
  assert.equal(shutdown.calls.includes('confirm'), false);
  assert.deepEqual(shutdown.calls.slice(-3), [`stopAll:${QUIT_STOP_DEADLINE_MS}`, 'close', 'exit:0']);
  const failing = harness([], [], { stopFails: true });
  await failing.coordinator.request();
  assert.deepEqual(failing.calls.slice(-2), ['close', 'exit:1']);
});

test('the dialog text groups processes by project and marks orphans', () => {
  assert.equal(describeOwned([api, { projectName: '项目 B', name: 'DB', orphan: true }, { projectName: '项目 A', name: 'API · 构建', orphan: false }]),
    '项目 A\n  • API\n  • API · 构建\n项目 B\n  • DB（上次运行遗留）');
});
