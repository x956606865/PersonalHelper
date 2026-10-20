import assert from 'node:assert/strict';
import test from 'node:test';
import { createEnvExample, runEnvExample } from '../src/examples/env-client';
import { createMockEnvWorkspace } from '../src/mocks/env';
import { createMockWorkspaceClient } from '../src/mocks/workspace';
import { createEnvClient } from '../src/client/env-client';
import type { EnvClient, EnvOperation, EnvPreparation, EnvTarget } from '../src/contracts/env';
import type { Result } from '../src/contracts/result';

const id = (n: number) => `e6000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const take = <T>(result: Result<T>): T => { assert.ok(result.ok); return result.value; };
const unavailable = { ok: false as const, error: { code: 'CORE_UNAVAILABLE' as const, writeOutcome: 'not_committed' as const, message: 'offline' } };
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }
async function setup() {
  const workspace = createMockWorkspaceClient();
  const project = take(await workspace.projects.create({ id: id(1), name: 'Env example' }));
  const mock = createMockEnvWorkspace({ getProject: () => ({ ok: true, value: project }),
    files: [{ displayPath: '/mock/one', state: 'present', text: '\uFEFF# Original\r\nX=original\r\nY=old\r\n' },
      { displayPath: '/mock/two', state: 'missing' }], selections: ['/mock/one', '/mock/two'] });
  const env = mock.createClient();
  for (const n of [2, 3]) {
    const choice = take(await env.chooseTarget({ mode: n === 2 ? 'existing' : 'new' }));
    take(await env.registerTarget({ id: id(n), projectId: project.id, selectionId: choice.selectionId! }));
  }
  const a = take(await env.createConfig({ id: id(4), targetId: id(2), name: 'A', text: 'X=one\n' }));
  const b = take(await env.createConfig({ id: id(5), targetId: id(2), name: 'B', text: 'X=two\n' }));
  return { mock, env, a, b };
}
async function prepared(env: EnvClient) {
  const view = createEnvExample(env, id(2)); await view.ready;
  assert.equal(view.select([id(4)]), true); take((await view.prepareApply())!); return view;
}

test('ordered choices, cancellation, later-wins and explicit restore preserve the original', async () => {
  const { env, mock, a, b } = await setup(); let writes = 0;
  const view = createEnvExample({ ...env, commit: input => { writes++; return env.commit(input); } }, id(2));
  await view.ready;
  try {
    view.select([a.id, b.id]); const conflict = take((await view.prepareApply())!);
    assert.equal(conflict.ready, false); assert.equal(conflict.conflicts.length, 1);
    const choices = conflict.conflicts.map(item => ({ key: item.key, ...item.sources.find(source => source.configId === a.id)! }));
    assert.equal(take((await view.prepareApply(choices))!).text, a.text);
    assert.equal(view.cancel(), true); assert.equal(await view.commit(), undefined); assert.equal(writes, 0);
    assert.equal(take(await env.observe({ targetId: id(2) })).text, '\uFEFF# Original\r\nX=original\r\nY=old\r\n');
    take((await view.setLaterWins(true))!); await view.whenIdle();
    view.select([a.id, b.id]); assert.equal(take((await view.prepareApply())!).text, b.text);
    view.select([b.id, a.id]); assert.equal(view.getState().phase, 'invalidated');
    assert.equal(await view.commit(), undefined); assert.equal(take((await view.prepareApply())!).text, a.text);
    take((await view.commit())!); await view.whenIdle();
    assert.equal(take(await env.observe({ targetId: id(2) })).text, a.text);
    take((await view.prepareRestore())!); take((await view.commit())!); await view.whenIdle();
    assert.deepEqual(new TextEncoder().encode(take(await env.observe({ targetId: id(2) })).text!), mock.readOriginal(id(2)));
    assert.equal(writes, 2);
  } finally { view.dispose(); }
});

test('failed config save retains raw draft; table edits use the same text and successful create/rename/delete work', async () => {
  const { env, a } = await setup(); let fail = true;
  const view = createEnvExample({ ...env, updateConfig: input => fail ? Promise.resolve(unavailable) : env.updateConfig(input) }, id(2));
  await view.ready;
  try {
    view.beginDraft(a.id); view.editDraft({ text: '# kept\r\nX=edited\r\n', name: 'Renamed' });
    assert.equal((await view.saveDraft())?.ok, false); assert.equal(view.getState().draft?.text, '# kept\r\nX=edited\r\n');
    assert.equal(view.getState().phase, 'rejected'); fail = false;
    const entry = view.draftDocument()!.assignments[0]!;
    assert.equal(view.editAssignment({ kind: 'update', occurrenceId: entry.id, key: 'X', rawValue: 'table' })?.ok, true);
    assert.equal(take((await view.saveDraft())!).text, '# kept\r\nX=table\r\n'); await view.whenIdle();
    view.beginDraft(); view.editDraft({ name: 'New', text: 'N=new\n' });
    const created = take((await view.saveDraft())!); await view.whenIdle();
    take((await view.deleteConfig(created.id))!); await view.whenIdle();
    assert.equal(take(view.getState().snapshot!).configs.some(config => config.id === created.id), false);
  } finally { view.dispose(); }
});

test('double commit shares one request and keeps its preallocated receipt; failed reads do not replace the write', async () => {
  const { env } = await setup(); const wait = deferred<void>(); let calls = 0, fail = false;
  const view = await prepared({ ...env, getTarget: input => fail ? Promise.resolve(unavailable) : env.getTarget(input),
    commit: async input => { calls++; await wait.promise; const result = await env.commit(input); fail = true; return result; } });
  try {
    const first = view.commit(), second = view.commit(); assert.equal(first, second);
    assert.ok(view.getState().operationId); assert.equal(view.getReceipt(id(2))?.operationId, view.getState().operationId);
    assert.equal(view.cancel(), false); wait.resolve(); take((await first)!); await view.whenIdle();
    assert.equal(calls, 1); assert.equal(view.getState().write?.ok, true); assert.equal(view.getState().snapshot?.ok, false);
    assert.equal(view.getState().phase, 'saved'); assert.equal(await view.commit(), undefined);
  } finally { view.dispose(); }
});

for (const committed of [false, true]) test(`transport loss committed=${committed} only queries the original operation ID`, async () => {
  const { env } = await setup(); let writes = 0, queries = 0;
  const client = createEnvClient({ onChanged: env.subscribe, invoke: async (operation, input) => {
    if (operation === 'env.commit') { writes++; if (committed) await env.commit(input as Parameters<EnvClient['commit']>[0]); throw new Error('lost'); }
    if (operation === 'env.getOperation') queries++;
    return (env[operation.slice(4) as Exclude<keyof EnvClient, 'subscribe'>] as (input: unknown) => Promise<unknown>)(input);
  } });
  const view = await prepared(client);
  try {
    await view.commit(); await view.whenIdle(); const operationId = view.getState().operationId;
    assert.equal(view.getState().phase, 'unknown'); await view.commit(); await view.refresh();
    await view.queryOperation(); assert.equal(view.getState().operationId, operationId);
    assert.equal(view.getState().write?.ok, false); assert.equal(writes, 1); assert.equal(queries, 1);
    assert.equal(view.getState().phase, committed ? 'saved' : 'unknown');
  } finally { view.dispose(); }
});

test('historically unknown operation stays unknown even if current bytes match intended', async () => {
  const { env } = await setup(); let operation!: EnvOperation;
  const view = await prepared({ ...env, commit: async input => { operation = take(await env.commit(input)); return { ok: true, value: { ...operation, outcome: 'unknown', changed: null } }; },
    getOperation: async () => ({ ok: true, value: { ...operation, outcome: 'unknown', changed: null, current: 'matchesIntended' } }) });
  try { await view.commit(); await view.queryOperation(); assert.equal(view.getState().phase, 'unknown'); }
  finally { view.dispose(); }
});

test('refresh in flight blocks commit, and missed baseline changes invalidate ready preparation', async () => {
  const { env, a } = await setup(); const read = deferred<Result<EnvTarget>>(); let delay = false, calls = 0;
  const view = await prepared({ ...env, subscribe: () => () => {},
    getTarget: input => delay ? read.promise : env.getTarget(input), commit: input => { calls++; return env.commit(input); } });
  try {
    take(await env.updateConfig({ id: a.id, expectedRevision: a.revision, changes: { text: 'X=other\n' } }));
    delay = true; const refresh = view.refresh(); assert.equal(await view.commit(), undefined);
    read.resolve(await env.getTarget({ targetId: id(2) })); await refresh;
    assert.equal(view.getState().phase, 'invalidated'); assert.equal(await view.commit(), undefined); assert.equal(calls, 0);
  } finally { view.dispose(); }
});

test('event during prepare invalidates its late result; preference and config events invalidate without auto-writing', async () => {
  const { env, a } = await setup(); const wait = deferred<Result<EnvPreparation>>(); let delay = true, calls = 0;
  const view = createEnvExample({ ...env, prepareApply: async input => {
    const result = await env.prepareApply(input); return delay ? (wait.resolve(result), await release.promise, result) : result;
  }, commit: input => { calls++; return env.commit(input); } }, id(2));
  const release = deferred<void>(); await view.ready;
  try {
    view.select([a.id]); const preparing = view.prepareApply(); await wait.promise;
    take(await env.updateConfig({ id: a.id, expectedRevision: a.revision, changes: { name: 'Changed' } }));
    await view.whenIdle(); release.resolve(); await preparing;
    assert.equal(view.getState().phase, 'invalidated'); assert.equal(await view.commit(), undefined);
    delay = false; take((await view.prepareApply())!);
    const preferences = take(await env.getPreferences()); take(await env.setPreferences({ expectedRevision: preferences.revision, laterWins: true }));
    await view.whenIdle(); assert.equal(view.getState().phase, 'invalidated'); assert.equal(calls, 0);
  } finally { view.dispose(); }
});

test('late known rejection and concurrent changed refresh cannot revive preparation', async () => {
  const { env, a } = await setup(); const write = deferred<Result<EnvOperation>>(), read = deferred<Result<EnvTarget>>(); let delay = false;
  const view = await prepared({ ...env, subscribe: () => () => {}, commit: () => write.promise,
    getTarget: input => delay ? read.promise : env.getTarget(input) });
  try {
    const committing = view.commit();
    take(await env.updateConfig({ id: a.id, expectedRevision: a.revision, changes: { text: 'X=changed\n' } }));
    delay = true; const refresh = view.refresh(); write.resolve(unavailable); read.resolve(await env.getTarget({ targetId: id(2) }));
    await Promise.all([committing, refresh]); assert.equal(view.getState().phase, 'invalidated'); assert.equal(await view.commit(), undefined);
  } finally { view.dispose(); }
});

for (const kind of ['refresh', 'prepare', 'save', 'commit', 'query'] as const) test(`late ${kind} reply cannot enter another target pane`, async () => {
  const { env, a } = await setup(); const release = deferred<void>(), started = deferred<void>(); let delay = false;
  const delayed = <T>(call: () => Promise<T>): Promise<T> => (async () => { const result = await call(); if (delay) { started.resolve(); await release.promise; } return result; })();
  const view = await prepared({ ...env,
    getTarget: input => kind === 'refresh' && input.targetId === id(2) ? delayed(() => env.getTarget(input)) : env.getTarget(input),
    prepareApply: input => kind === 'prepare' ? delayed(() => env.prepareApply(input)) : env.prepareApply(input),
    updateConfig: input => kind === 'save' ? delayed(() => env.updateConfig(input)) : env.updateConfig(input),
    commit: input => kind === 'commit' ? delayed(() => env.commit(input)) : env.commit(input),
    getOperation: input => kind === 'query' ? delayed(() => env.getOperation(input)) : env.getOperation(input),
  });
  try {
    if (kind === 'query') { await view.commit(); await view.whenIdle(); }
    if (kind === 'save') { view.beginDraft(a.id); view.editDraft({ text: 'X=edited\n' }); }
    delay = true;
    const pending = kind === 'refresh' ? view.refresh() : kind === 'prepare' ? view.prepareApply() : kind === 'save' ? view.saveDraft() : kind === 'commit' ? view.commit() : view.queryOperation();
    await started.promise; await view.setTarget(id(3)); const current = view.getState(); release.resolve(); await pending;
    assert.deepEqual(view.getState(), current); assert.equal(view.getState().targetId, id(3));
    if (kind === 'commit') assert.equal(view.getReceipt(id(2))?.write?.ok, true);
  } finally { view.dispose(); }
});

test('dispose suppresses late results, render calls and refreshes without pretending to cancel a write', async () => {
  const { env } = await setup(); const wait = deferred<void>(); let renders = 0, writes = 0;
  const view = createEnvExample({ ...env, commit: async input => { writes++; await wait.promise; return env.commit(input); } }, id(2), () => { renders++; });
  await view.ready; view.select([id(4)]); await view.prepareApply(); const pending = view.commit();
  view.dispose(); view.dispose(); const current = view.getState(), count = renders; wait.resolve();
  assert.equal((await pending)?.ok, true); await view.refresh(); assert.equal(renders, count); assert.deepEqual(view.getState(), current); assert.equal(writes, 1);
});

test('observed import binds the explicit preview revision, creates a new config and never writes files', async () => {
  const { env, mock } = await setup(); const view = await prepared(env);
  try {
    await mock.setFile({ displayPath: '/mock/one', state: 'present', text: 'X=external2\n' });
    take((await view.observe())!); await view.whenIdle();
    await mock.setFile({ displayPath: '/mock/one', state: 'present', text: 'X=external3\n' });
    assert.equal((await view.importObserved(id(8)))?.ok, false);
    take((await view.observe())!); await view.whenIdle(); const prior = take(await env.listConfigs({ targetId: id(2) }));
    assert.equal(take((await view.importObserved(id(9)))!).text, 'X=external3\n'); await view.whenIdle();
    const configs = take(await env.listConfigs({ targetId: id(2) })); assert.equal(configs.length, prior.length + 1);
    assert.deepEqual(configs.filter(config => config.id !== id(9)), prior);
    assert.equal(take(await env.observe({ targetId: id(2) })).text, 'X=external3\n');
    await mock.setFile({ displayPath: '/mock/one', state: 'present', text: 'X=external4\n' });
    take((await view.observe())!); await view.whenIdle(); take((await view.ignoreObserved())!);
    assert.equal(take(await env.observe({ targetId: id(2) })).text, 'X=external4\n');
  } finally { view.dispose(); }
});

test('executable default example logs metadata only', async () => {
  const messages: unknown[] = []; await runEnvExample(undefined, (message, metadata) => messages.push([message, metadata]));
  assert.ok(messages.length >= 3); const text = JSON.stringify(messages);
  assert.equal(text.includes('APP_MODE='), false); assert.equal(text.includes('X='), false); assert.equal(text.includes('"text"'), false);
});

for (const kind of ['refresh', 'prepare', 'save', 'query'] as const) test(`dispose suppresses late ${kind} publication`, async () => {
  const { env, a } = await setup(); const release = deferred<void>(), started = deferred<void>(); let delay = false, renders = 0;
  const delayed = async <T>(call: () => Promise<T>) => { const result = await call(); if (delay) { started.resolve(); await release.promise; } return result; };
  const view = createEnvExample({ ...env,
    getTarget: input => kind === 'refresh' ? delayed(() => env.getTarget(input)) : env.getTarget(input),
    prepareApply: input => kind === 'prepare' ? delayed(() => env.prepareApply(input)) : env.prepareApply(input),
    updateConfig: input => kind === 'save' ? delayed(() => env.updateConfig(input)) : env.updateConfig(input),
    getOperation: input => kind === 'query' ? delayed(() => env.getOperation(input)) : env.getOperation(input),
  }, id(2), () => { renders++; });
  await view.ready; view.select([a.id]); await view.prepareApply();
  if (kind === 'query') await view.commit();
  if (kind === 'save') { view.beginDraft(a.id); view.editDraft({ text: 'X=edited\n' }); }
  delay = true;
  const pending = kind === 'refresh' ? view.refresh() : kind === 'prepare' ? view.prepareApply() : kind === 'save' ? view.saveDraft() : view.queryOperation();
  await started.promise; view.dispose(); const current = view.getState(), count = renders;
  release.resolve(); await pending; assert.deepEqual(view.getState(), current); assert.equal(renders, count);
});

test('a prior operation query cannot turn an unknown configuration save into success', async () => {
  const { env, a } = await setup();
  const view = await prepared({ ...env, updateConfig: async () => ({ ok: false, error: {
    code: 'OUTCOME_UNKNOWN', writeOutcome: 'unknown', message: 'lost config reply',
  } }) });
  try {
    await view.commit(); view.beginDraft(a.id); view.editDraft({ text: 'X=edited\n' }); await view.saveDraft();
    assert.equal(view.getState().phase, 'unknown'); await view.queryOperation();
    assert.equal(view.getState().phase, 'unknown'); assert.equal(view.getState().draft?.text, 'X=edited\n');
  } finally { view.dispose(); }
});

test('a failed operation query preserves a known write and its outcome', async () => {
  const { env } = await setup(); const view = await prepared({ ...env, getOperation: async () => unavailable });
  try {
    await view.commit(); const write = view.getState().write; await view.queryOperation();
    assert.deepEqual(view.getState().write, write); assert.equal(view.getState().phase, 'saved'); assert.equal(view.getState().query?.ok, false);
  } finally { view.dispose(); }
});

for (const recoverByQuery of [false, true]) test(`pending commit reconciles after A -> B -> A, query=${recoverByQuery}`, async () => {
  const { env } = await setup(); const release = deferred<void>(), started = deferred<void>(); let writes = 0;
  const view = await prepared({ ...env, commit: async input => {
    writes++; const result = await env.commit(input); started.resolve(); await release.promise;
    if (recoverByQuery) throw new Error('lost reply'); return result;
  } });
  try {
    const pending = view.commit(); const operationId = view.getState().operationId; await started.promise;
    await view.setTarget(id(3)); await view.setTarget(id(2));
    if (recoverByQuery) { take((await view.queryOperation())!); assert.equal(view.getState().phase, 'saved'); }
    release.resolve(); await pending; await view.whenIdle();
    assert.equal(view.getState().phase, 'saved'); assert.equal(view.getState().operationId, operationId);
    assert.equal(view.getState().write?.ok, !recoverByQuery); assert.equal(writes, 1);
  } finally { release.resolve(); view.dispose(); }
});

for (const outcome of ['committed', 'not_committed'] as const) test(`queried ${outcome} survives navigation and subsequent failed reads`, async () => {
  const { env } = await setup(); let operation!: EnvOperation, fail = false;
  const view = await prepared({ ...env, commit: async input => {
    operation = { ...take(await env.commit(input)), outcome, changed: outcome === 'committed' ? true : null };
    throw new Error('lost reply');
  }, getOperation: async () => fail ? unavailable : { ok: true, value: operation } });
  try {
    await view.commit(); await view.queryOperation(); const write = view.getState().write;
    await view.setTarget(id(3)); await view.setTarget(id(2));
    assert.equal(view.getState().phase, outcome === 'committed' ? 'saved' : 'rejected');
    fail = true; await view.queryOperation(); await view.setTarget(id(3)); await view.setTarget(id(2));
    assert.equal(view.getState().phase, outcome === 'committed' ? 'saved' : 'rejected');
    assert.deepEqual(view.getState().write, write); assert.equal(view.getState().query?.ok, false);
  } finally { view.dispose(); }
});

test('late operation query reconciles its receipt after navigation but cannot enter a newer draft', async () => {
  const { env, a } = await setup(); const release = deferred<void>(), started = deferred<void>();
  const view = await prepared({ ...env, commit: async input => { await env.commit(input); throw new Error('lost'); },
    getOperation: async input => { const result = await env.getOperation(input); started.resolve(); await release.promise; return result; } });
  try {
    await view.commit(); const pending = view.queryOperation(); await started.promise;
    await view.setTarget(id(3)); await view.setTarget(id(2)); release.resolve(); await pending;
    assert.equal(view.getState().phase, 'saved');
    view.beginDraft(a.id); view.editDraft({ text: 'X=draft\n' }); await view.queryOperation();
    assert.equal(view.getState().phase, 'draft'); assert.equal(view.getState().draft?.text, 'X=draft\n');
  } finally { release.resolve(); view.dispose(); }
});

test('older operation query cannot replace a newer confirmed query in the retained receipt', async () => {
  const { env } = await setup(); const old = deferred<Result<EnvOperation>>(); let operation!: EnvOperation, calls = 0;
  const view = await prepared({ ...env, commit: async input => { operation = take(await env.commit(input)); throw new Error('lost'); },
    getOperation: async () => ++calls === 1 ? old.promise : { ok: true, value: operation } });
  try {
    await view.commit(); const pending = view.queryOperation(); await view.queryOperation();
    old.resolve({ ok: true, value: { ...operation, outcome: 'unknown', changed: null } }); await pending;
    await view.setTarget(id(3)); await view.setTarget(id(2));
    assert.equal(view.getState().phase, 'saved'); assert.equal(take(view.getReceipt(id(2))!.query!).outcome, 'committed');
  } finally { view.dispose(); }
});

test('lost import reply retains the allocated ID before dispatch and recovers without duplicate imports', async () => {
  const { env } = await setup(); let calls = 0, dispatchedId = '', capturedId: string | undefined;
  const view = createEnvExample({ ...env, importObserved: async input => {
    calls++; dispatchedId = input.configId; capturedId = view.getImportReceipt(id(2))?.configId;
    await env.importObserved(input); throw new Error('lost');
  } }, id(2)); await view.ready;
  try {
    const observed = take((await view.observe())!); const before = take(await env.listConfigs({ targetId: id(2) })).length;
    await view.importObserved(); await view.whenIdle();
    assert.equal(capturedId, dispatchedId); const receipt = view.getImportReceipt(id(2))!;
    assert.equal(receipt.targetId, id(2)); assert.equal(receipt.observationRevision, observed.target.observationRevision);
    assert.equal(receipt.outcome, 'unknown'); assert.equal(receipt.write?.ok, false);
    await view.importObserved(); await view.setTarget(id(3)); await view.setTarget(id(2));
    assert.equal(view.getState().importReceipt?.configId, dispatchedId);
    assert.equal(take((await view.queryImport())!)?.id, dispatchedId);
    assert.equal(view.getState().importReceipt?.outcome, 'committed');
    assert.equal(view.getImportReceipt(id(2))?.write?.ok, false);
    take((await view.observe())!); await view.importObserved();
    assert.equal(calls, 1); assert.equal(take(await env.listConfigs({ targetId: id(2) })).length, before + 1);
  } finally { view.dispose(); }
});

test('an import query cannot prove absence or erase a previously confirmed import on failure', async () => {
  const { env } = await setup(); let fail = false, persist = false;
  const view = createEnvExample({ ...env, listConfigs: input => fail ? Promise.resolve(unavailable) : env.listConfigs(input),
    importObserved: async input => { if (persist) await env.importObserved(input); throw new Error('lost'); } }, id(2)); await view.ready;
  try {
    await view.observe(); await view.importObserved(); await view.queryImport();
    assert.equal(view.getImportReceipt(id(2))?.outcome, 'unknown');
    persist = true; await view.importObserved(id(8)); await view.queryImport();
    assert.equal(view.getImportReceipt(id(2))?.outcome, 'committed');
    fail = true; await view.queryImport(); await view.setTarget(id(3)); await view.setTarget(id(2));
    assert.equal(view.getState().importReceipt?.outcome, 'committed'); assert.equal(view.getState().importReceipt?.query?.ok, false);
  } finally { view.dispose(); }
});

for (const phase of ['draft', 'unknown'] as const) test(`old import query preserves newer config ${phase}`, async () => {
  const { env, a } = await setup(); const release = deferred<void>(), started = deferred<void>(); let delay = false;
  const view = createEnvExample({ ...env, importObserved: async input => { await env.importObserved(input); throw new Error('lost'); },
    updateConfig: async () => { throw new Error('lost config save'); }, listConfigs: async input => {
      const result = await env.listConfigs(input); if (delay) { started.resolve(); await release.promise; } return result;
    } }, id(2)); await view.ready;
  try {
    await view.observe(); await view.importObserved(); await view.whenIdle(); delay = true;
    const pending = view.queryImport(); await started.promise; delay = false;
    view.beginDraft(a.id); view.editDraft({ text: 'X=new-draft\n' }); if (phase === 'unknown') await view.saveDraft();
    const mutation = view.getState().mutation; release.resolve(); await pending;
    assert.equal(view.getState().phase, phase); assert.equal(view.getState().draft?.text, 'X=new-draft\n');
    assert.deepEqual(view.getState().mutation, mutation); assert.equal(view.getState().importReceipt?.outcome, 'committed');
  } finally { release.resolve(); view.dispose(); }
});

test('an older import query cannot overwrite a distinct import, and new snapshots permit new IDs', async () => {
  const { env, mock } = await setup(); const release = deferred<void>(), started = deferred<void>(); let delay = false, calls = 0;
  const view = createEnvExample({ ...env, importObserved: async input => { calls++; await env.importObserved(input); throw new Error('lost'); },
    listConfigs: async input => { const result = await env.listConfigs(input); if (delay) { started.resolve(); await release.promise; } return result; }
  }, id(2)); await view.ready;
  try {
    await view.observe(); await view.importObserved(); await view.whenIdle(); delay = true;
    const oldQuery = view.queryImport(); await started.promise; delay = false;
    await view.importObserved(id(8)); release.resolve(); await oldQuery;
    assert.equal(view.getState().importReceipt?.configId, id(8)); assert.equal(view.getState().importReceipt?.outcome, 'unknown');
    await mock.setFile({ displayPath: '/mock/one', state: 'present', text: 'X=new-snapshot\n' });
    await view.observe(); await view.whenIdle(); await view.importObserved();
    assert.notEqual(view.getImportReceipt(id(2))?.configId, id(8)); assert.equal(calls, 3);
  } finally { release.resolve(); view.dispose(); }
});

for (const dispose of [false, true]) test(`late import recovery cannot publish into another pane, dispose=${dispose}`, async () => {
  const { env } = await setup(); const release = deferred<void>(), started = deferred<void>(); let delay = false;
  const view = createEnvExample({ ...env, importObserved: async input => { await env.importObserved(input); throw new Error('lost'); },
    listConfigs: async input => { const result = await env.listConfigs(input); if (delay) { started.resolve(); await release.promise; } return result; }
  }, id(2)); await view.ready;
  try {
    await view.observe(); await view.importObserved(); await view.whenIdle(); delay = true;
    const pending = view.queryImport(); await started.promise; delay = false;
    if (dispose) view.dispose(); else await view.setTarget(id(3));
    const state = view.getState(); release.resolve(); await pending; assert.deepEqual(view.getState(), state);
  } finally { release.resolve(); view.dispose(); }
});

test('repeated default imports after a lost reply never allocate or dispatch a second ID', async () => {
  const { env } = await setup(); const dispatched: string[] = [];
  const view = createEnvExample({ ...env, importObserved: async input => {
    dispatched.push(input.configId); await env.importObserved(input); throw new Error('lost');
  } }, id(2)); await view.ready;
  try {
    await view.observe(); const before = take(await env.listConfigs({ targetId: id(2) })).length;
    await view.importObserved(); await view.importObserved();
    assert.equal(dispatched.length, 1); assert.equal(take(await env.listConfigs({ targetId: id(2) })).length, before + 1);
  } finally { view.dispose(); }
});

for (const destination of ['return', 'other', 'dispose'] as const) test(`late import write retains its receipt with destination=${destination}`, async () => {
  const { env } = await setup(); const release = deferred<void>(), started = deferred<void>();
  const view = createEnvExample({ ...env, importObserved: async input => {
    const result = await env.importObserved(input); started.resolve(); await release.promise; return result;
  } }, id(2)); await view.ready;
  try {
    await view.observe(); const pending = view.importObserved(); await started.promise; const configId = view.getImportReceipt(id(2))!.configId;
    if (destination === 'dispose') view.dispose(); else { await view.setTarget(id(3)); if (destination === 'return') await view.setTarget(id(2)); }
    const state = view.getState(); release.resolve(); await pending;
    assert.equal(view.getImportReceipt(id(2))?.configId, configId); assert.equal(view.getImportReceipt(id(2))?.outcome, 'committed');
    if (destination === 'return') assert.equal(view.getState().importReceipt?.outcome, 'committed');
    else assert.deepEqual(view.getState(), state);
  } finally { release.resolve(); view.dispose(); }
});

test('overlapping import queries keep the latest result and retain confirmation after deletion', async () => {
  const { env } = await setup(); const release = deferred<void>(), started = deferred<void>(); let delay = false;
  const view = createEnvExample({ ...env, importObserved: async input => { await env.importObserved(input); throw new Error('lost'); },
    listConfigs: async input => { const result = await env.listConfigs(input); if (delay) { started.resolve(); await release.promise; return unavailable; } return result; }
  }, id(2)); await view.ready;
  try {
    await view.observe(); await view.importObserved(); await view.whenIdle(); delay = true;
    const pending = view.queryImport(); await started.promise; delay = false;
    const config = take((await view.queryImport())!)!; release.resolve(); await pending;
    assert.equal(view.getImportReceipt(id(2))?.query?.ok, true); assert.equal(view.getImportReceipt(id(2))?.outcome, 'committed');
    take(await env.deleteConfig({ id: config.id, expectedRevision: config.revision })); await view.whenIdle();
    assert.equal(take((await view.queryImport())!), null); assert.equal(view.getImportReceipt(id(2))?.outcome, 'committed');
  } finally { release.resolve(); view.dispose(); }
});

test('querying a pending import can confirm it before its lost write reply without regressing that outcome', async () => {
  const { env } = await setup(); const release = deferred<void>(), started = deferred<void>();
  const view = createEnvExample({ ...env, importObserved: async input => {
    await env.importObserved(input); started.resolve(); await release.promise; throw new Error('lost');
  } }, id(2)); await view.ready;
  try {
    await view.observe(); const pending = view.importObserved(); await started.promise;
    await view.setTarget(id(3)); await view.setTarget(id(2));
    take((await view.queryImport())!); assert.equal(view.getState().importReceipt?.outcome, 'committed');
    release.resolve(); await pending;
    assert.equal(view.getState().importReceipt?.outcome, 'committed'); assert.equal(view.getState().importReceipt?.write?.ok, false);
  } finally { release.resolve(); view.dispose(); }
});

for (const queryBeforeWrite of [false, true]) test(`matching config lookup cannot override a rejected import, queryBeforeWrite=${queryBeforeWrite}`, async () => {
  const { env, a } = await setup(); const release = deferred<void>(), started = deferred<void>();
  const view = createEnvExample({ ...env, importObserved: async input => {
    const result = await env.importObserved(input); started.resolve();
    if (queryBeforeWrite) await release.promise;
    return result;
  } }, id(2)); await view.ready;
  try {
    await view.observe(); const pending = view.importObserved(a.id); await started.promise;
    if (queryBeforeWrite) assert.equal(take((await view.queryImport())!)?.id, a.id);
    release.resolve(); const result = (await pending)!;
    assert.equal(result.ok, false);
    if (!result.ok) { assert.equal(result.error.code, 'ENV_ALREADY_EXISTS'); assert.equal(result.error.writeOutcome, 'not_committed'); }
    assert.equal(view.getImportReceipt(id(2))?.outcome, 'not_committed');
    assert.equal(take((await view.queryImport())!)?.id, a.id);
    assert.equal(view.getState().importReceipt?.outcome, 'not_committed');
    await view.setTarget(id(3)); await view.setTarget(id(2));
    assert.equal(view.getState().importReceipt?.outcome, 'not_committed');
  } finally { release.resolve(); view.dispose(); }
});
