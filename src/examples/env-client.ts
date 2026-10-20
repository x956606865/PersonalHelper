import type { EnvChoice, EnvClient, EnvConfig, EnvObserved, EnvOperation, EnvPreparation, EnvPreferences, EnvTarget } from '../contracts/env';
import { newTaskId } from '../contracts/result';
import type { Result } from '../contracts/result';
import { editEnvText, parseEnvText } from '../core/env-text';
import type { EnvTextEdit } from '../core/env-text';
import { createMockWorkspaceClient } from '../mocks/workspace';
import type { WorkspaceClient } from '../mocks/workspace';
import { createMockEnvWorkspace } from '../mocks/env';
import { sampleEnvFiles } from '../mocks/env-fixtures';

export interface EnvExampleSnapshot { target: EnvTarget; configs: EnvConfig[]; preferences: EnvPreferences }
export interface EnvExampleDraft { id: string; name: string; text: string; revision: number | null }
export interface EnvExampleReceipt {
  targetId: string; operationId: string; preparationId: string;
  write: Result<EnvOperation> | null; query: Result<EnvOperation> | null;
  resolvedQuery: EnvOperation | null;
}
export interface EnvExampleImportReceipt {
  targetId: string; observationRevision: number; configId: string;
  write: Result<EnvConfig> | null; query: Result<EnvConfig | null> | null;
  outcome: 'pending' | 'committed' | 'not_committed' | 'unknown';
}
export interface EnvExampleState {
  targetId: string;
  phase: 'idle' | 'loading' | 'draft' | 'ready' | 'submitting' | 'saved' | 'rejected' | 'invalidated' | 'unknown';
  loading: boolean;
  snapshot: Result<EnvExampleSnapshot> | null;
  selectedIds: string[];
  choices: EnvChoice[];
  draft: EnvExampleDraft | null;
  preparation: Result<EnvPreparation> | null;
  observed: Result<EnvObserved> | null;
  operationId: string | null;
  write: Result<EnvOperation> | null;
  query: Result<EnvOperation> | null;
  mutation: Result<unknown> | null;
  importReceipt: EnvExampleImportReceipt | null;
}
const initial = (targetId: string): EnvExampleState => ({ targetId, phase: 'idle', loading: false, snapshot: null,
  selectedIds: [], choices: [], draft: null, preparation: null, observed: null, operationId: null, write: null, query: null, mutation: null, importReceipt: null });
const fingerprint = (snapshot: EnvExampleSnapshot) => JSON.stringify([snapshot.target,
  snapshot.configs.map(config => [config.id, config.revision]), snapshot.preferences]);
const unavailable = <T>(): Result<T> => ({ ok: false, error: { code: 'CORE_UNAVAILABLE', writeOutcome: 'not_committed', message: '无法读取 Env 状态，请重新查询。' } });
async function read<T>(action: () => Promise<Result<T>>): Promise<Result<T>> { try { return await action(); } catch { return unavailable(); } }
async function write<T>(action: () => Promise<Result<T>>, operationId?: string): Promise<Result<T>> {
  try { return await action(); } catch { return { ok: false, error: { code: 'OUTCOME_UNKNOWN', writeOutcome: 'unknown',
    message: '无法确认 Env 修改结果，请查询，不要自动重发。', ...(operationId ? { operationId } : {}) } }; }
}
const operationPhase = (result: Result<EnvOperation>): EnvExampleState['phase'] => result.ok
  ? result.value.outcome === 'committed' ? 'saved' : result.value.outcome === 'not_committed' ? 'rejected' : 'unknown'
  : result.error.writeOutcome === 'unknown' ? 'unknown' : 'rejected';
const receiptPhase = (receipt: EnvExampleReceipt): EnvExampleState['phase'] => {
  if (receipt.write && operationPhase(receipt.write) !== 'unknown') return operationPhase(receipt.write);
  if (receipt.resolvedQuery) return operationPhase({ ok: true, value: receipt.resolvedQuery });
  if (receipt.query?.ok) return operationPhase(receipt.query);
  return receipt.write ? operationPhase(receipt.write) : 'submitting';
};

/** Browser-safe, UI-owned controller. Text is read explicitly by observe/listConfigs, never through events.
 * Preparation is disposable; each commit allocates one receipt before dispatch. Recovery only queries.
 * Receipt history is separate from the current pane so a target switch does not lose an in-flight write.
 * Imports expose their own outcome through importReceipt; recovery never changes a newer draft's phase.
 */
export function createEnvExample(client: EnvClient, initialTargetId: string,
  render: (state: EnvExampleState) => void = () => {}) {
  let state = initial(initialTargetId), disposed = false, generation = 0, refreshRequest = 0, prepareRequest = 0, observeRequest = 0, queryRequest = 0;
  let epoch = 0, preparing = false, preparedBaseline: string | null = null;
  let pendingRefresh = Promise.resolve();
  let pendingWrite: { kind: string; promise: Promise<unknown> } | undefined;
  const receipts = new Map<string, EnvExampleReceipt>();
  const importReceipts = new Map<string, EnvExampleImportReceipt>();
  const queryRequests = new WeakMap<EnvExampleReceipt | EnvExampleImportReceipt, number>();
  const getState = () => structuredClone(state);
  const current = (captured: number) => !disposed && captured === generation;
  function publish(changes: Partial<EnvExampleState>): void {
    if (disposed) return;
    state = { ...state, ...changes }; render(getState());
  }
  function invalidate(): void {
    epoch++;
    if (state.preparation || preparing) {
      if (state.phase !== 'submitting' && state.phase !== 'saved' && state.phase !== 'unknown') publish({ phase: 'invalidated' });
    }
  }
  function refresh(): Promise<void> {
    if (disposed) return Promise.resolve();
    const request = ++refreshRequest, captured = generation, targetId = state.targetId;
    publish({ loading: true, ...(state.phase === 'idle' ? { phase: 'loading' as const } : {}) });
    pendingRefresh = (async () => {
      const [target, configs, preferences] = await Promise.all([
        read(() => client.getTarget({ targetId })), read(() => client.listConfigs({ targetId })), read(() => client.getPreferences()),
      ]);
      if (!current(captured) || request !== refreshRequest) return;
      const snapshot: Result<EnvExampleSnapshot> = !target.ok ? target : !configs.ok ? configs : !preferences.ok ? preferences
        : { ok: true, value: { target: target.value, configs: configs.value, preferences: preferences.value } };
      if (snapshot.ok && preparedBaseline !== null && fingerprint(snapshot.value) !== preparedBaseline) invalidate();
      publish({ snapshot, loading: false, ...(state.phase === 'loading' && !preparing ? { phase: 'idle' as const } : {}) });
    })();
    return pendingRefresh;
  }
  async function whenIdle(): Promise<void> {
    let pending: Promise<void>; do { pending = pendingRefresh; await pending; } while (pending !== pendingRefresh);
  }
  const editable = () => !disposed && !pendingWrite && !state.loading;
  function select(ids: string[]): boolean {
    const snapshot = state.snapshot;
    if (!editable() || !snapshot?.ok || new Set(ids).size !== ids.length
      || ids.some(id => !snapshot.value.configs.some(config => config.id === id))) return false;
    invalidate(); publish({ selectedIds: [...ids], choices: [] }); return true;
  }
  async function prepare(kind: 'apply' | 'restore', choices: EnvChoice[] = [], overwriteObservationRevision?: number): Promise<Result<EnvPreparation> | undefined> {
    const snapshot = state.snapshot;
    if (!editable() || !snapshot?.ok || (kind === 'apply' && !state.selectedIds.length)) return;
    const captured = generation, request = ++prepareRequest, targetId = state.targetId;
    const configs = state.selectedIds.map(id => snapshot.value.configs.find(config => config.id === id));
    if (kind === 'apply' && configs.some(config => !config)) return;
    invalidate(); const version = epoch;
    preparedBaseline = fingerprint(snapshot.value); preparing = true;
    const selection = structuredClone(choices), preferenceRevision = snapshot.value.preferences.revision;
    publish({ phase: 'loading', preparation: null, choices: selection, operationId: null, write: null, query: null });
    const result = await read(() => kind === 'apply' ? client.prepareApply({ targetId,
      configs: configs.map(config => ({ id: config!.id, revision: config!.revision })), preferenceRevision, choices: selection,
      ...(overwriteObservationRevision === undefined ? {} : { overwriteObservationRevision }),
    }) : client.prepareRestore({ targetId, ...(overwriteObservationRevision === undefined ? {} : { overwriteObservationRevision }) }));
    if (!current(captured) || request !== prepareRequest) return result;
    preparing = false;
    if (version !== epoch) { publish({ phase: 'invalidated' }); return result; }
    publish({ preparation: result, phase: result.ok ? 'ready' : 'rejected' }); return result;
  }
  function commit(): Promise<Result<EnvOperation> | undefined> {
    if (pendingWrite?.kind === 'commit') return pendingWrite.promise as Promise<Result<EnvOperation>>;
    if (!editable() || state.phase !== 'ready' || !state.preparation?.ok || !state.preparation.value.ready) return Promise.resolve(undefined);
    const captured = generation, version = epoch, preparation = structuredClone(state.preparation.value), operationId = newTaskId();
    const receipt: EnvExampleReceipt = { targetId: state.targetId, operationId, preparationId: preparation.id, write: null, query: null, resolvedQuery: null };
    receipts.set(receipt.targetId, receipt);
    const promise = Promise.resolve().then(async () => {
      const result = await write(() => client.commit({ operationId, preparationId: preparation.id }), operationId);
      receipt.write = result;
      if (!disposed && state.targetId === receipt.targetId && state.operationId === operationId) {
        const phase = receiptPhase(receipt);
        publish({ write: result, phase: phase === 'rejected' && current(captured) && epoch !== version ? 'invalidated' : phase });
        await refresh(); await whenIdle();
      }
      return result;
    });
    pendingWrite = { kind: 'commit', promise };
    publish({ phase: 'submitting', operationId, write: null, query: null });
    void promise.finally(() => { if (pendingWrite?.promise === promise) pendingWrite = undefined; });
    return promise;
  }
  async function queryOperation(): Promise<Result<EnvOperation> | undefined> {
    const receipt = receipts.get(state.targetId);
    if (disposed || !receipt || state.operationId !== receipt.operationId) return;
    const request = ++queryRequest, operationId = receipt.operationId;
    queryRequests.set(receipt, request);
    const result = await read(() => client.getOperation({ operationId }));
    if (queryRequests.get(receipt) !== request) return result;
    receipt.query = result;
    if (result.ok && (result.value.outcome === 'committed' || result.value.outcome === 'not_committed')) receipt.resolvedQuery = result.value;
    if (!disposed && state.targetId === receipt.targetId && state.operationId === operationId) {
      publish({ query: result, ...(['submitting', 'unknown'].includes(state.phase) ? { phase: receiptPhase(receipt) } : {}) });
    }
    return result;
  }
  function publishImport(receipt: EnvExampleImportReceipt): boolean {
    if (disposed || state.targetId !== receipt.targetId || importReceipts.get(receipt.targetId) !== receipt) return false;
    publish({ importReceipt: structuredClone(receipt) }); return true;
  }
  function importObserved(configId?: string): Promise<Result<EnvConfig> | undefined> {
    const previous = importReceipts.get(state.targetId);
    if (pendingWrite?.kind === 'import' && previous?.write === null) return pendingWrite.promise as Promise<Result<EnvConfig>>;
    if (!editable() || !state.observed?.ok) return Promise.resolve(undefined);
    const { id: targetId, observationRevision } = state.observed.value.target;
    // Repeated clicks retain the original action. A different explicit ID confirms a distinct import.
    if (previous && (configId === previous.configId || (configId === undefined && previous.observationRevision === observationRevision))) {
      return Promise.resolve(previous.write ?? undefined);
    }
    const receipt: EnvExampleImportReceipt = { targetId, observationRevision, configId: configId ?? newTaskId(),
      write: null, query: null, outcome: 'pending' };
    importReceipts.set(targetId, receipt); invalidate();
    const promise = Promise.resolve().then(async () => {
      const result = await write(() => client.importObserved({ targetId, observationRevision, configId: receipt.configId }));
      receipt.write = result;
      if (result.ok) receipt.outcome = 'committed';
      else if (result.error.writeOutcome !== 'unknown') receipt.outcome = 'not_committed';
      else if (receipt.outcome !== 'committed') receipt.outcome = 'unknown';
      if (publishImport(receipt)) { await refresh(); await whenIdle(); }
      return result;
    });
    pendingWrite = { kind: 'import', promise }; publishImport(receipt);
    void promise.finally(() => { if (pendingWrite?.promise === promise) pendingWrite = undefined; });
    return promise;
  }
  async function queryImport(): Promise<Result<EnvConfig | null> | undefined> {
    const receipt = importReceipts.get(state.targetId);
    if (disposed || !receipt) return;
    const request = ++queryRequest; queryRequests.set(receipt, request);
    const configs = await read(() => client.listConfigs({ targetId: receipt.targetId }));
    const result: Result<EnvConfig | null> = configs.ok
      ? { ok: true, value: configs.value.find(config => config.id === receipt.configId && config.targetId === receipt.targetId) ?? null } : configs;
    if (queryRequests.get(receipt) !== request) return result;
    receipt.query = result;
    // Absence cannot prove rejection: the write may still run, or the config may have been deleted.
    // A matching pre-existing config cannot override an explicit rejection of this import.
    const rejected = receipt.write && !receipt.write.ok && receipt.write.error.writeOutcome !== 'unknown';
    if (result.ok && result.value && !rejected) receipt.outcome = 'committed';
    publishImport(receipt); return result;
  }
  function mutate<T>(kind: string, action: () => Promise<Result<T>>, accepted?: (value: T) => void): Promise<Result<T> | undefined> {
    if (pendingWrite?.kind === kind) return pendingWrite.promise as Promise<Result<T>>;
    if (!editable()) return Promise.resolve(undefined);
    const captured = generation; invalidate();
    const promise = Promise.resolve().then(async () => {
      const result = await write(action);
      if (current(captured)) {
        if (result.ok) accepted?.(result.value);
        publish({ mutation: result, phase: result.ok ? 'saved' : result.error.writeOutcome === 'unknown' ? 'unknown' : 'rejected' });
        await refresh(); await whenIdle();
      }
      return result;
    });
    pendingWrite = { kind, promise }; publish({ phase: 'submitting', mutation: null, operationId: null, write: null, query: null });
    void promise.finally(() => { if (pendingWrite?.promise === promise) pendingWrite = undefined; });
    return promise;
  }
  function beginDraft(configId?: string): boolean {
    if (!editable() || !state.snapshot?.ok) return false;
    const config = configId === undefined ? undefined : state.snapshot.value.configs.find(item => item.id === configId);
    if (configId !== undefined && !config) return false;
    invalidate(); publish({ phase: 'draft', preparation: null, mutation: null, operationId: null, write: null, query: null, draft: config
      ? { id: config.id, name: config.name, text: config.text, revision: config.revision }
      : { id: newTaskId(), name: 'New configuration', text: '', revision: null } }); return true;
  }
  function editDraft(changes: { name?: string; text?: string }): boolean {
    if (!editable() || !state.draft) return false;
    invalidate(); publish({ phase: 'draft', draft: { ...state.draft, ...changes } }); return true;
  }
  function saveDraft(): Promise<Result<EnvConfig> | undefined> {
    if (pendingWrite?.kind === 'save') return pendingWrite.promise as Promise<Result<EnvConfig>>;
    if (!state.draft) return Promise.resolve(undefined);
    const draft = structuredClone(state.draft), targetId = state.targetId;
    return mutate('save', () => draft.revision === null
      ? client.createConfig({ id: draft.id, targetId, name: draft.name, text: draft.text })
      : client.updateConfig({ id: draft.id, expectedRevision: draft.revision, changes: { name: draft.name, text: draft.text } }),
    config => publish({ draft: { id: config.id, name: config.name, text: config.text, revision: config.revision } }));
  }
  async function observe(): Promise<Result<EnvObserved> | undefined> {
    if (disposed) return;
    const captured = generation, request = ++observeRequest, targetId = state.targetId;
    const result = await read(() => client.observe({ targetId }));
    if (current(captured) && request === observeRequest) publish({ observed: result });
    return result;
  }
  const unsubscribe = client.subscribe(event => {
    if (disposed || (event.targetId !== null && event.targetId !== state.targetId)) return;
    invalidate(); void refresh();
  });
  return {
    getState, refresh, whenIdle, select, beginDraft, editDraft, saveDraft, commit, queryOperation, observe, importObserved, queryImport,
    ready: refresh().then(whenIdle),
    getReceipt(targetId: string): EnvExampleReceipt | null { return structuredClone(receipts.get(targetId) ?? null); },
    getImportReceipt(targetId: string): EnvExampleImportReceipt | null { return structuredClone(importReceipts.get(targetId) ?? null); },
    draftDocument() { return state.draft ? parseEnvText(state.draft.text) : null; },
    editAssignment(edit: EnvTextEdit): Result<string> | undefined {
      if (!editable() || !state.draft) return;
      const result = editEnvText(state.draft.text, edit); if (result.ok) editDraft({ text: result.value }); return result;
    },
    prepareApply: (choices: EnvChoice[] = [], overwriteObservationRevision?: number) => prepare('apply', choices, overwriteObservationRevision),
    prepareRestore: (overwriteObservationRevision?: number) => prepare('restore', [], overwriteObservationRevision),
    deleteConfig(configId: string) {
      const config = state.snapshot?.ok && state.snapshot.value.configs.find(item => item.id === configId);
      if (!config) return Promise.resolve(undefined);
      return mutate('delete', () => client.deleteConfig({ id: config.id, expectedRevision: config.revision }), () => {
        publish({ selectedIds: state.selectedIds.filter(id => id !== configId), ...(state.draft?.id === configId ? { draft: null } : {}) });
      });
    },
    setLaterWins(laterWins: boolean) {
      if (!state.snapshot?.ok) return Promise.resolve(undefined);
      const expectedRevision = state.snapshot.value.preferences.revision;
      return mutate('preferences', () => client.setPreferences({ expectedRevision, laterWins }));
    },
    ignoreObserved() {
      if (!state.observed?.ok) return Promise.resolve(undefined);
      const { id: targetId, observationRevision } = state.observed.value.target;
      return mutate('ignore', () => client.ignoreObserved({ targetId, observationRevision }));
    },
    setTarget(targetId: string): Promise<void> {
      if (disposed) return Promise.resolve();
      generation++; epoch++; prepareRequest++; observeRequest++; queryRequest++; preparing = false; preparedBaseline = null;
      state = { ...initial(targetId), importReceipt: structuredClone(importReceipts.get(targetId) ?? null) };
      const receipt = receipts.get(targetId);
      if (receipt) state = { ...state, operationId: receipt.operationId, write: receipt.write, query: receipt.query,
        phase: receiptPhase(receipt) };
      return refresh();
    },
    cancel(): boolean {
      if (disposed || pendingWrite) return false;
      epoch++; prepareRequest++; preparing = false; preparedBaseline = null;
      publish({ phase: 'idle', draft: null, preparation: null, choices: [], mutation: null }); return true;
    },
    dispose(): void { if (!disposed) { disposed = true; generation++; refreshRequest++; unsubscribe(); } },
  };
}

const take = <T>(result: Result<T> | undefined): T => {
  if (!result?.ok) throw new Error(result ? result.error.code : 'Example action unavailable'); return result.value;
};
export interface EnvExampleFixture {
  clients: Pick<WorkspaceClient, 'projects' | 'env'>;
  /** Optional synthetic external-file actor, never a filesystem or transport bypass in the controller. */
  changeExternal?: () => Promise<void>;
}
function defaultFixture(): EnvExampleFixture {
  const workspace = createMockWorkspaceClient(), projects = new Map<string, unknown>();
  const envWorkspace = createMockEnvWorkspace({ files: sampleEnvFiles(), selections: ['/mock/project/.env'],
    getProject: id => projects.has(id) ? { ok: true, value: projects.get(id) } : unavailable() });
  return { clients: { env: envWorkspace.createClient(), projects: { ...workspace.projects,
    create: async input => { const result = await workspace.projects.create(input); if (result.ok) projects.set(result.value.id, result.value); return result; },
  } }, changeExternal: () => envWorkspace.setFile({ displayPath: '/mock/project/.env', state: 'present', text: 'APP_MODE=external-demo\n' }) };
}
/** All values are generated samples. Logs contain only IDs, revisions and outcomes, never env text. */
export async function runEnvExample(fixture: EnvExampleFixture = defaultFixture(),
  log: (message: string, metadata?: unknown) => void = console.log): Promise<void> {
  const { projects, env } = fixture.clients;
  const project = take(await projects.create({ id: newTaskId(), name: 'Env workflow example' }));
  const selection = take(await env.chooseTarget({ mode: 'existing' }));
  if (selection.canceled) { log('Target selection canceled'); return; }
  const target = take(await env.registerTarget({ id: newTaskId(), projectId: project.id, selectionId: selection.selectionId! }));
  const view = createEnvExample(env, target.id);
  try {
    await view.ready;
    const configs: EnvConfig[] = [];
    for (const [name, text] of [['A', 'APP_MODE=demo-a\n'], ['B', 'APP_MODE=demo-b\n']]) {
      view.beginDraft(); view.editDraft({ name: name!, text: text! }); configs.push(take(await view.saveDraft())); await view.whenIdle();
    }
    view.select(configs.map(config => config.id));
    const conflict = take(await view.prepareApply());
    const choices = conflict.conflicts.map(item => ({ key: item.key, ...item.sources[0]! }));
    take(await view.prepareApply(choices)); view.cancel();
    take(await view.prepareApply(choices));
    const applied = take(await view.commit()); await view.whenIdle();
    log('Env apply committed', { targetId: target.id, operationId: applied.id, outcome: applied.outcome });
    take(await view.queryOperation());
    if (fixture.changeExternal) {
      await fixture.changeExternal(); take(await view.observe()); await view.whenIdle();
      const imported = take(await view.importObserved()); await view.whenIdle();
      log('External snapshot imported as new configuration', { configId: imported.id, revision: imported.revision });
    }
    await view.refresh();
    let restore = take(await view.prepareRestore());
    if (restore.requiresOverwrite) { await view.whenIdle(); restore = take(await view.prepareRestore(restore.observationRevision)); }
    if (!restore.ready) throw new Error('Restore preparation unavailable');
    const restored = take(await view.commit()); await view.whenIdle();
    log('First original restored', { targetId: target.id, operationId: restored.id, outcome: restored.outcome });
  } finally { view.dispose(); }
}
