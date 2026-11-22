import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { PRODUCT_NAME } from '../../contracts/product';
import { newTaskId } from '../../contracts/result';
import type { EnvClient, EnvConfig, EnvConflict, EnvPreparation, EnvPreset, EnvTarget } from '../../contracts/env';
import type { EnvApplied } from '../../contracts/env-applied';
import { api, errorText } from '../lib/bridge';
import { editVisibleSource, hiddenValue, parseEnv, serialize } from '../lib/env-display';
import type { EnvLine } from '../lib/env-display';
import { useLive } from '../lib/live';
import { Icon } from '../components/icon';
import { Dialog, LoadError, Notice, Skeleton, Spinner, useAction, useToast } from '../components/ui';
import { NameDialog } from './todo';
import { mergeEnvConfigs } from '../../core/env-merge';
import { PresetDialog, presetChoices } from './env-presets';
import type { PresetDraft } from './env-presets';

export function targetStatus(t: EnvTarget, configs?: EnvConfig[]): { tone: 'ok' | 'warn' | 'bad' | ''; text: string } {
  if (t.initialization === 'fault') return { tone: 'bad', text: '接管时出错，请重新选择文件' };
  if (t.initialization === 'pending') return { tone: '', text: '正在读取原始内容…' };
  if (t.observed.state === 'unavailable') return { tone: 'bad', text: t.observed.reason === 'permission' ? '没有读取权限' : '暂时读不到这个文件' };
  if (t.observed.state === 'missing') return { tone: '', text: '文件还不存在，应用后会创建' };
  if (t.externalChange) return { tone: 'warn', text: t.ignoredObservationRevision === t.observationRevision ? '已忽略本次改动' : '被其他工具改过，待处理' };
  return { tone: 'ok', text: configs ? `${configs.length} 套配置` : '已接管' };
}

export function useEnvApplied(targetId: string) {
  return useLive(() => api.envApplied.get({ targetId }), [(l) => api.env.subscribe(l)], [targetId]);
}

/**
 * ENV-R20: what the target holds now, judged by comparing the file with what reiPanel last wrote.
 * `active` lists the config ids still in the file; it is empty when the file has drifted or was restored.
 */
export function appliedState(target: EnvTarget, applied: EnvApplied | null, configs: EnvConfig[] | undefined): { tone: 'ok' | 'warn' | ''; text: string; active: string[] } {
  if (!applied) return { tone: '', text: `还没有通过 ${PRODUCT_NAME} 应用过`, active: [] };
  const holds = target.observed.state === 'present' && target.observed.digest === applied.digest;
  const byId = new Map((configs ?? []).map((c) => [c.id, c]));
  const names = applied.configs.map((ref) => { const c = byId.get(ref.id); return !c ? '已删除的配置' : c.revision === ref.revision ? c.name : `${c.name}（已改动）`; }).join(' + ');
  const what = applied.kind === 'restore' ? '原始内容' : names;
  if (target.observed.state === 'unavailable') return { tone: '', text: `上次应用：${what}，当前内容无法核对`, active: [] };
  if (holds) return { tone: 'ok', text: applied.kind === 'restore' ? '当前是原始内容' : `应用中：${names}`, active: applied.configs.map((ref) => ref.id) };
  return { tone: 'warn', text: `上次应用：${what}，${target.observed.state === 'missing' ? '之后文件被删除了' : '之后已被外部修改'}`, active: [] };
}

export function EnvPanel({ projectId }: { projectId: string }) {
  const targets = useLive(() => api.env.listTargets({ projectId }), [(l) => api.env.subscribe(l)], [projectId]);
  const [selected, setSelected] = useState<string>();
  const { run, pending } = useAction();
  const list = targets.data ?? [];
  const current = list.find((t) => t.id === selected) ?? list[0];
  const register = async (mode: 'existing' | 'new') => {
    const choice = await run('choose', () => api.env.chooseTarget({ mode, projectId }));
    if (!choice || choice.canceled || !choice.selectionId) return;
    const target = await run('register', () => api.env.registerTarget({ id: newTaskId(), projectId, selectionId: choice.selectionId! }),
      { success: '已接管，原始内容已备份', onFail: targets.reload });
    if (target) setSelected(target.id);
  };
  return <div className="columns">
    <aside aria-label="目标文件" style={{ flex: '1 1 220px', maxWidth: 260, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}>
      <h2 className="caption muted" style={{ fontWeight: 500, padding: '0 4px 6px' }}>目标文件</h2>
      {targets.error && <LoadError message={errorText(targets.error)} onRetry={targets.reload} />}
      {list.map((t) => <TargetButton key={t.id} target={t} current={current?.id === t.id} onSelect={() => setSelected(t.id)} />)}
      <button type="button" className="btn btn-sm btn-secondary" style={{ marginTop: 8 }} disabled={pending.choose || pending.register} onClick={() => void register('existing')}>
        {pending.choose || pending.register ? <Spinner /> : <Icon name="plus" size={14} />}接管已有的 .env</button>
      <button type="button" className="btn btn-sm btn-ghost subtle" disabled={pending.choose || pending.register} onClick={() => void register('new')}>选一个还没有 .env 的位置</button>
      <p className="caption muted" style={{ margin: '8px 4px 0' }}>第一次接管时会备份原始内容，之后随时可以恢复。配置和备份都是明文保存在本机。</p>
    </aside>
    <div style={{ flex: '999 1 560px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 16 }}>
      {!targets.data && !targets.error && <Skeleton rows={3} />}
      {targets.data && !current && <div className="empty card"><Icon name="key" size={40} /><p>这个项目还没有接管 env 文件</p></div>}
      {current && <div key={current.id} className="swap-in stack-16"><TargetView target={current} /></div>}
    </div>
  </div>;
}

function TargetButton({ target, current, onSelect }: { target: EnvTarget; current: boolean; onSelect: () => void }) {
  const configs = useLive(() => api.env.listConfigs({ targetId: target.id }), [(l) => api.env.subscribe(l)], [target.id]);
  const applied = useEnvApplied(target.id);
  // File problems come first; otherwise say what the file holds.
  const problem = targetStatus(target);
  const st = problem.tone === 'ok' && applied.data !== undefined ? appliedState(target, applied.data, configs.data) : problem;
  return <button type="button" className="target-btn" aria-current={current} onClick={onSelect}>
    <span className="mono ellipsis" style={{ fontSize: 13, fontWeight: 500, maxWidth: '100%' }} title={target.displayPath}>{target.displayPath}</span>
    <span className="caption muted" style={{ display: 'flex', alignItems: 'center', gap: 6, maxWidth: '100%' }}><span className={`status-dot ${st.tone}`} /><span className="ellipsis" title={st.text}>{st.text}</span></span>
  </button>;
}

type ApplyRequest = Parameters<EnvClient['prepareApply']>[0];
type Step =
  | { kind: 'conflicts'; prep: EnvPreparation; request: ApplyRequest; choices: EnvPreset['sources'] }
  | { kind: 'overwrite' | 'preview'; prep: EnvPreparation; request: ApplyRequest | null }
  | { kind: 'diagnostics'; prep: EnvPreparation };

function subscribeVisibility(listener: () => void) {
  window.addEventListener('storage', listener);
  return () => window.removeEventListener('storage', listener);
}

function useHiddenVariables(targetId: string) {
  const key = `reipanel.env.hidden.${targetId}`;
  const stored = useSyncExternalStore(subscribeVisibility, () => localStorage.getItem(key) ?? '');
  // Dotenv variable names cannot contain a newline. Store names only.
  const hidden = useMemo(() => new Set(stored.split('\n').filter(Boolean)), [stored]);
  const toast = useToast();
  const setHidden = (variable: string, hide: boolean) => {
    const next = new Set(hidden);
    if (hide) next.add(variable); else next.delete(variable);
    try {
      if (next.size) localStorage.setItem(key, [...next].join('\n')); else localStorage.removeItem(key);
      window.dispatchEvent(new StorageEvent('storage', { key }));
      return true;
    } catch { toast('error', '未能保存变量的显示设置。'); return false; }
  };
  return { hidden, setHidden };
}

/** Also shown in a dialog from the project overview (PROJECT-R44). */
export function TargetView({ target }: { target: EnvTarget }) {
  const configs = useLive(() => api.env.listConfigs({ targetId: target.id }), [(l) => api.env.subscribe(l)], [target.id]);
  const presets = useLive(() => api.env.listPresets({ targetId: target.id }), [(l) => api.env.subscribe(l)], [target.id]);
  const [presetDraft, setPresetDraft] = useState<PresetDraft>();
  const [deletingPreset, setDeletingPreset] = useState<EnvPreset>();
  const prefs = useLive(() => api.env.getPreferences(), [(l) => api.env.subscribe(l)], []);
  const applied = useEnvApplied(target.id);
  const { run, pending } = useAction();
  const toast = useToast();
  const [picked, setPicked] = useState<string[]>([]);
  const [focus, setFocus] = useState<string>();
  const [creating, setCreating] = useState(false);
  const [step, setStep] = useState<Step>();
  const [busy, setBusy] = useState(false);
  const { hidden, setHidden } = useHiddenVariables(target.id);
  const all = configs.data ?? [];
  const byId = new Map(all.map((c) => [c.id, c]));
  useEffect(() => setPicked((p) => p.filter((id) => byId.has(id))), [configs.data]);
  const ordered = [...picked.map((id) => byId.get(id)!).filter(Boolean), ...all.filter((c) => !picked.includes(c.id))];
  const focused = byId.get(focus ?? '') ?? ordered[0];
  const st = targetStatus(target, all);
  const now = applied.data !== undefined ? appliedState(target, applied.data, configs.data) : undefined;

  const move = (id: string, d: -1 | 1) => setPicked((p) => { const i = p.indexOf(id), j = i + d; if (j < 0 || j >= p.length) return p; const n = [...p]; n[i] = n[j]!; n[j] = id; return n; });
  const prepare = async (request: ApplyRequest | null, overwriteObservationRevision?: number) => {
    setBusy(true);
    const overwrite = overwriteObservationRevision === undefined ? {} : { overwriteObservationRevision };
    const r = request ? await api.env.prepareApply({ ...request, ...overwrite }) : await api.env.prepareRestore({ targetId: target.id, ...overwrite });
    setBusy(false);
    if (!r.ok) { toast('error', errorText(r.error)); configs.reload(); prefs.reload(); setStep(undefined); return; }
    const prep = r.value;
    if (prep.diagnostics.some(d => d.severity === 'error')) setStep({ kind: 'diagnostics', prep });
    else if (request && prep.text === null && prep.conflicts.length) {
      const choices = prep.conflicts.map(c => ({ key: c.key, configId: c.sources.at(-1)!.configId }));
      setStep({ kind: 'conflicts', prep, request, choices });
    } else if (prep.requiresOverwrite) setStep({ kind: 'overwrite', prep, request });
    else if (prep.ready) setStep({ kind: 'preview', prep, request });
    else { setStep(undefined); toast('error', '现在还不能写入，请重新准备。'); }
  };
  const applyConfigs = (selected: EnvConfig[], explicitChoices?: ApplyRequest['choices']) => {
    if (!prefs.data) return;
    return prepare({ targetId: target.id, configs: selected.map(({ id, revision }) => ({ id, revision })),
      preferenceRevision: prefs.data.revision, choices: explicitChoices ?? [], ...(explicitChoices && { explicitConflicts: true }) });
  };
  const chosenConfigs = picked.map(id => byId.get(id)).filter((c): c is EnvConfig => !!c);
  const configurePreset = (selected: EnvConfig[], preset?: EnvPreset, applyAfterSave = false) => {
    const merge = mergeEnvConfigs(selected, false, []);
    if (!merge.ok) { toast('error', errorText(merge.error)); return; }
    const conflicts = merge.value.conflicts;
    const sources = preset?.sources ?? (prefs.data?.laterWins ? conflicts.map(c => ({ key: c.key, configId: c.sources.at(-1)!.configId })) : []);
    const choices = presetChoices(conflicts, sources);
    if (applyAfterSave && choices.length === conflicts.length) return applyConfigs(selected, choices);
    setPresetDraft({ configs: selected, sources, existing: preset, applyAfterSave });
  };
  const openPreset = async (preset: EnvPreset, apply: boolean) => {
    setBusy(true);
    const r = await api.env.listConfigs({ targetId: target.id });
    setBusy(false);
    if (!r.ok) { toast('error', errorText(r.error)); return; }
    const current = new Map(r.value.map(c => [c.id, c]));
    const selected = preset.configIds.flatMap(id => current.get(id) ?? []);
    if (!apply) { setPresetDraft({ configs: selected, sources: preset.sources, existing: preset }); return; }
    if (selected.length !== preset.configIds.length) { toast('error', '预设中的配置已删除，请编辑预设并替换或移除它。'); return; }
    setPicked(preset.configIds);
    await configurePreset(selected, preset, apply);
  };
  const commit = async (prep: EnvPreparation, restore: boolean) => {
    setBusy(true);
    const operationId = newTaskId();
    let r = await api.env.commit({ operationId, preparationId: prep.id });
    // An unknown outcome is checked by its receipt, never replayed.
    if (!r.ok && r.error.code === 'OUTCOME_UNKNOWN') r = await api.env.getOperation({ operationId });
    setBusy(false);
    setStep(undefined);
    if (!r.ok) { toast('error', errorText(r.error)); return; }
    const op = r.value;
    if (op.outcome === 'committed') toast('success', op.changed ? (restore ? '已恢复为原始内容' : '已写入 .env') : '内容本来就一样，没有改动');
    else if (op.outcome === 'not_committed') toast('error', '没有写入，请重新准备后再试。');
    else toast('info', '还不能确认是否写入成功，请稍后查看文件状态。');
  };
  const doImport = () => void run('import', () => api.env.importObserved({ targetId: target.id, observationRevision: target.observationRevision, configId: newTaskId() }),
    { success: '已导入为一套新配置', onFail: configs.reload }).then((c) => { if (c) setFocus(c.id); });
  const doIgnore = () => void run('ignore', () => api.env.ignoreObserved({ targetId: target.id, observationRevision: target.observationRevision }));

  const valueOf = (configId: string, key: string) => hidden.has(key) ? hiddenValue : parseEnv(byId.get(configId)?.text ?? '').filter((l) => l.key === key).at(-1)?.value;

  return <>
    {target.externalChange && target.observed.state === 'present' && target.ignoredObservationRevision !== target.observationRevision && <Notice tone="warning" actions={<>
      <button type="button" className="btn btn-sm btn-ghost" disabled={pending.ignore} onClick={doIgnore}>先不导入</button>
      <button type="button" className="btn btn-sm btn-strong" disabled={pending.import} onClick={doImport}>{pending.import && <Spinner />}导入为新配置</button>
    </>}><span className="mono" style={{ fontSize: 13 }}>{target.displayPath}</span> 被其他工具改过了。导入会新建一套配置，已有配置不变。</Notice>}
    {target.observed.state === 'unavailable' && <Notice tone="warning" actions={
      <button type="button" className="btn btn-sm btn-ghost" disabled={pending.refresh}
        onClick={() => void run('refresh', () => api.env.getTarget({ targetId: target.id }))}>重新检查</button>
    }>{{
      path_changed: '目标文件夹已移动或被替换，请检查原位置。',
      permission: '没有读取目标文件的权限，请检查文件权限。',
      unsupported: '目标必须是当前用户拥有的普通单链接文件。',
      encoding: '目标文件需要使用 UTF-8 编码，且不能包含空字符。',
      io: '暂时无法读取目标文件，请检查原位置。'
    }[target.observed.reason]}</Notice>}
    {target.observed.state !== 'unavailable' && target.observationDegraded && <Notice tone="info">暂时无法实时监视这个文件的变化，切回窗口时会重新检查。</Notice>}

    <section className="card-soft" aria-labelledby="h-cfg">
      <div className="card-head" style={{ flexWrap: 'wrap' }}>
        <div>
          <h2 id="h-cfg" className="card-title">配置</h2>
          <p className="caption muted" style={{ marginTop: 2 }}>勾选一套或多套一起应用，多套时可以调整合并顺序 · <span className={`status-dot ${st.tone}`} style={{ display: 'inline-block', verticalAlign: 'middle' }} /> {st.text}</p>
          {now && <p className="caption" style={{ marginTop: 4, display: 'flex', alignItems: 'center', gap: 6 }}><span className={`status-dot ${now.tone}`} />{now.text}</p>}
        </div>
        <button type="button" className="btn btn-sm btn-ghost subtle" onClick={() => setCreating(true)}><Icon name="plus" size={14} />新建配置</button>
      </div>
      {configs.error && <LoadError message={errorText(configs.error)} onRetry={configs.reload} />}
      <ol className="plain-list" style={{ gap: 2 }}>
        {ordered.map((c) => {
          const on = picked.includes(c.id);
          const vars = parseEnv(c.text).filter((l) => l.key).length;
          return <li key={c.id} className={`row${focused?.id === c.id ? ' selected' : ''}`}>
            <input type="checkbox" aria-label={`选中 ${c.name}`} checked={on} style={{ accentColor: 'var(--primary)', width: 16, height: 16, margin: 0 }}
              onChange={() => setPicked((p) => on ? p.filter((x) => x !== c.id) : [...p, c.id])} />
            {on && picked.length > 1 && <span className="order-num num">{picked.indexOf(c.id) + 1}</span>}
            <button type="button" className="row-button" onClick={() => setFocus(c.id)}>
              <span className="row-main"><span className="row-title" style={{ fontWeight: 500 }}>{c.name}</span><span className="caption muted num">{vars} 个变量</span>
                {now?.active.includes(c.id) && <span className="badge badge-accent" style={{ alignSelf: 'flex-start' }}>应用中</span>}</span>
            </button>
            {on && picked.length > 1 && <span style={{ display: 'flex', gap: 2 }}>
              <button type="button" className="btn btn-sm btn-ghost btn-icon" aria-label={`${c.name} 往前排`} onClick={() => move(c.id, -1)}><Icon name="chevronUp" size={14} /></button>
              <button type="button" className="btn btn-sm btn-ghost btn-icon" aria-label={`${c.name} 往后排`} onClick={() => move(c.id, 1)}><Icon name="chevronDown" size={14} /></button>
            </span>}
          </li>;
        })}
      </ol>
      {configs.data && !all.length && <p className="empty-inline">还没有配置。新建一套，或者等文件被改动后导入。</p>}
      <div style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid var(--border)', display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
        <span className="caption muted num grow" style={{ flex: '1 1 240px' }}>
          {picked.length ? `将完整替换 ${target.displayPath}，只写入选中的 ${picked.length} 套配置${picked.length > 1 ? (prefs.data?.laterWins ? '；同名变量用排在后面的值' : '；同名变量会请你选值') : ''}` : '至少勾选一套配置'}
        </span>
        <button type="button" className="btn btn-secondary" disabled={busy || !chosenConfigs.length}
          onClick={() => void configurePreset(chosenConfigs)}>存为预设</button>
        <button type="button" className="btn btn-danger" disabled={busy || target.observed.state === 'unavailable' || target.original.state !== 'present'} title={target.original.state === 'present' ? undefined : '首次接管时没有原始文件，无法恢复'}
          onClick={() => void prepare(null)}><Icon name="rotate" />恢复原始内容</button>
        <button type="button" className="btn btn-primary" disabled={busy || target.observed.state === 'unavailable' || !picked.length || !prefs.data || target.initialization !== 'ready'} onClick={() => void applyConfigs(chosenConfigs)}>
          {busy && <Spinner />}{picked.length > 1 ? `组合应用 ${picked.length} 套` : '应用'}</button>
      </div>
    </section>

    {presets.error && <LoadError message={errorText(presets.error)} onRetry={presets.reload} />}
    {!!presets.data?.length && <section className="card" aria-label="预设">
      <h2 className="card-title">预设</h2>
      <ul className="plain-list">{presets.data.map(p => <li key={p.id} className="row">
        <div className="row-main grow" style={{ minWidth: 0 }}><span className="row-title ellipsis">{p.name}</span>
          <span className="caption muted ellipsis">{p.configIds.map(id => byId.get(id)?.name ?? '已删除的配置').join(' → ')}</span></div>
        <button type="button" className="btn btn-sm btn-ghost btn-icon" aria-label={`编辑预设 ${p.name}`}
          disabled={busy} onClick={() => void openPreset(p, false)}><Icon name="pencil" size={14} /></button>
        <button type="button" className="btn btn-sm btn-ghost btn-icon" aria-label={`删除预设 ${p.name}`}
          onClick={() => setDeletingPreset(p)}><Icon name="trash" size={14} /></button>
        <button type="button" className="btn btn-sm btn-secondary" aria-label={`应用预设 ${p.name}`}
          disabled={busy || !prefs.data || target.initialization !== 'ready' || target.observed.state === 'unavailable'}
          onClick={() => void openPreset(p, true)}>应用预设</button>
      </li>)}</ul>
    </section>}
    {focused && <ConfigEditor key={focused.id} config={focused} hidden={hidden} setHidden={setHidden} onDeleted={() => { setFocus(undefined); configs.reload(); }} />}

    {creating && <NameDialog title="新建配置" label="配置名称" confirm="创建" onClose={() => setCreating(false)}
      onSubmit={async (name) => { const r = await api.env.createConfig({ id: newTaskId(), targetId: target.id, name, text: '' }); if (r.ok) setFocus(r.value.id); return r; }} />}

    {step?.kind === 'conflicts' && <Dialog wide title="这些变量在多套配置里都有，用哪个值？" description="选好后会重新生成预览。也可以在设置里改成总用排在后面的值。"
      onClose={() => setStep(undefined)} footer={<>
        <button type="button" className="btn btn-ghost" data-close onClick={() => setStep(undefined)}>取消</button>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void prepare({ ...step.request, choices: presetChoices(step.prep.conflicts, step.choices) })}>{busy && <Spinner />}继续</button>
      </>}>
      {step.prep.conflicts.map((c: EnvConflict) => <fieldset key={c.key} style={{ border: 0, padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
        <legend className="mono" style={{ fontWeight: 500, marginBottom: 4 }}>{c.key}</legend>
        {c.sources.map((s) => { return <label key={s.configId} className="checkbox-label">
          <input type="radio" name={c.key} checked={step.choices.some(rule => rule.key === c.key && rule.configId === s.configId)} onChange={() => setStep({ ...step, choices: step.choices.map(rule => rule.key === c.key ? { ...rule, configId: s.configId } : rule) })} />
          <span>{byId.get(s.configId)?.name ?? '配置'}</span><span className="mono muted ellipsis" style={{ maxWidth: 300 }}>{valueOf(s.configId, c.key) ?? ''}</span>
        </label>; })}
      </fieldset>)}
    </Dialog>}
    {step?.kind === 'overwrite' && <Dialog title="文件刚被其他工具改过" description={`继续的话，${target.displayPath} 里现在的内容会被替换。没导入的外部修改会丢失。`}
      onClose={() => setStep(undefined)} footer={<>
        <button type="button" className="btn btn-ghost" data-close onClick={() => setStep(undefined)}>取消</button>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void prepare(step.request, step.prep.observationRevision)}>{busy && <Spinner />}仍然继续</button>
      </>} />}
    {step?.kind === 'diagnostics' && <Dialog title="配置里有写法错误，没法合并" onClose={() => setStep(undefined)}
      footer={<button type="button" className="btn btn-secondary" data-close onClick={() => setStep(undefined)}>知道了</button>}>
      {step.prep.diagnostics.map((d, i) => <p key={i} className={`diag-line ${d.severity === 'error' ? 'danger-text' : 'muted'}`}>第 {d.line} 行：{d.message}</p>)}
    </Dialog>}
    {step?.kind === 'preview' && <Dialog wide title={!step.request ? '恢复为首次接管时的内容？' : `写入 ${target.displayPath}？`}
      description="文件会被完整替换，只保留读写执行权限，不保留 ACL 和扩展属性。" onClose={() => setStep(undefined)} footer={<>
        <button type="button" className="btn btn-ghost" data-close onClick={() => setStep(undefined)}>取消</button>
        {step.request && <button type="button" className="btn btn-secondary" onClick={() => {
          const request = step.request!;
          const selected = request.configs.flatMap(ref => byId.get(ref.id)?.revision === ref.revision ? [byId.get(ref.id)!] : []);
          if (selected.length !== request.configs.length) { toast('error', '所选配置已改变，请重新预览。'); return; }
          const sources = step.prep.conflicts.map(c => ({ key: c.key,
            configId: request.choices.find(rule => rule.key === c.key)?.configId ?? c.sources.at(-1)!.configId }));
          setPresetDraft({ configs: selected, sources });
        }}>存为预设</button>}
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void commit(step.prep, !step.request)}>{busy && <Spinner />}{!step.request ? '恢复' : '写入'}</button>
      </>}>
      <pre className="preview" data-selectable>{step.prep.text ? serialize(parseEnv(step.prep.text), hidden) : '（空文件）'}</pre>
      {step.prep.diagnostics.length > 0 && step.prep.diagnostics.map((d, i) => <p key={i} className="diag-line muted">第 {d.line} 行：{d.message}</p>)}
    </Dialog>}
    {presetDraft && <PresetDialog draft={presetDraft} targetId={target.id} configs={all} onClose={() => setPresetDraft(undefined)} onSaved={preset => {
      setPresetDraft(undefined); presets.reload(); toast('success', '预设已保存');
      if (presetDraft.applyAfterSave) void openPreset(preset, true);
    }} />}
    {deletingPreset && <Dialog title={`删除预设「${deletingPreset.name}」？`} onClose={() => setDeletingPreset(undefined)} footer={<>
      <button type="button" className="btn btn-ghost" data-close onClick={() => setDeletingPreset(undefined)}>取消</button>
      <button type="button" className="btn btn-danger" disabled={pending.deletePreset} onClick={async () => {
        const r = await run('deletePreset', () => api.env.deletePreset({ id: deletingPreset.id, targetId: target.id, expectedRevision: deletingPreset.revision }));
        if (r) { setDeletingPreset(undefined); presets.reload(); }
      }}>删除预设</button></>} />}
  </>;
}

/** Text and table edit the same draft; the table rewrites only assignment lines and keeps comments. */
function ConfigEditor({ config, hidden, setHidden, onDeleted }: {
  config: EnvConfig; hidden: ReadonlySet<string>; setHidden: (key: string, hide: boolean) => boolean; onDeleted: () => void;
}) {
  const toast = useToast();
  const [view, setView] = useState<'table' | 'text'>('table');
  const [draft, setDraft] = useState(config.text);
  const [name, setName] = useState(config.name);
  const [renamingKey, setRenamingKey] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const { run, pending } = useAction();
  useEffect(() => { setDraft(config.text); setName(config.name); }, [config.revision]);
  const lines = useMemo(() => parseEnv(draft), [draft]);
  const dirty = draft !== config.text || name.trim() !== config.name;
  const setLine = (index: number, patch: Partial<EnvLine>) => setDraft(serialize(lines.map((l, i) => i === index ? { ...l, ...patch } : l)));
  const appendVariable = () => {
    const newline = draft.includes('\r\n') ? '\r\n' : '\n';
    setDraft(draft + (draft && !draft.endsWith('\n') ? newline : '') + 'NEW_VAR=' + newline);
  };
  const save = () => void run('save', () => api.env.updateConfig({ id: config.id, expectedRevision: config.revision,
    changes: { ...(draft !== config.text ? { text: draft } : {}), ...(name.trim() !== config.name ? { name: name.trim() } : {}) } }), { success: '配置已保存' });
  return <section className="card" aria-labelledby="h-edit">
    <div className="card-head" style={{ flexWrap: 'wrap' }}>
      <input id="h-edit" className="detail-title" style={{ fontSize: 14, lineHeight: '20px', maxWidth: 280 }} aria-label="配置名称" value={name} onChange={(e) => setName(e.target.value)} />
      <div className="head-actions">
        <div className="segmented" role="group" aria-label="编辑方式">
          <button type="button" aria-pressed={view === 'table'} onClick={() => setView('table')}>表格</button>
          <button type="button" aria-pressed={view === 'text'} onClick={() => setView('text')}>原始文本</button>
        </div>
      </div>
    </div>
    {view === 'table' ? <div style={{ overflowX: 'auto' }}>
      <table className="env-table">
        <thead><tr><th scope="col" style={{ width: '38%' }}>变量名</th><th scope="col">值</th><th scope="col" style={{ width: 36 }}><span className="sr-only">操作</span></th></tr></thead>
        <tbody>
          {lines.map((l, i) => l.key === undefined ? null : <tr key={i}>
            <td><input key={l.key} aria-label={`第 ${i + 1} 行变量名`} defaultValue={l.key} onChange={e => setRenamingKey(e.target.value !== l.key)}
              onBlur={e => {
                setRenamingKey(false);
                const key = e.currentTarget.value;
                if (key === l.key) return;
                if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) || (hidden.has(l.key!) && !setHidden(key, true))) {
                  e.currentTarget.value = l.key!; return;
                }
                setLine(i, { key });
              }} onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }} /></td>
            <td><div className="env-value">
              {l.value?.includes('\n') ? <textarea className={hidden.has(l.key) ? 'env-masked' : undefined}
                rows={2} autoComplete="off" spellCheck={false} aria-label={`${l.key} 的值`} value={l.value}
                onChange={e => setLine(i, { value: e.target.value })} /> : <input type={hidden.has(l.key) ? 'password' : 'text'} autoComplete="off" spellCheck={false}
                aria-label={`${l.key} 的值`} value={l.value ?? ''} onChange={(e) => setLine(i, { value: e.target.value })} />}
              <button type="button" className="btn btn-xs btn-ghost btn-icon"
                aria-label={`${hidden.has(l.key) ? '显示' : '隐藏'} ${l.key} 的值`} title={hidden.has(l.key) ? '显示值' : '隐藏值'}
                onClick={() => setHidden(l.key!, !hidden.has(l.key!))}><Icon name={hidden.has(l.key) ? 'eyeOff' : 'eye'} size={16} /></button>
            </div></td>
            <td><button type="button" className="btn btn-xs btn-ghost btn-icon" aria-label={`删除 ${l.key}`} onClick={() => setDraft(serialize(lines.filter((_, j) => j !== i)))}><Icon name="x" size={12} /></button></td>
          </tr>)}
        </tbody>
      </table>
      {!lines.some((l) => l.key) && <p className="empty-inline">还没有变量</p>}
      {lines.some((l) => l.key === undefined && l.raw.trim()) && <p className="caption muted" style={{ padding: '4px 8px' }}>注释和其他行在“原始文本”里，表格编辑不会改动它们。</p>}
      <button type="button" className="btn btn-sm btn-ghost subtle" style={{ marginTop: 6 }} onClick={appendVariable}>
        <Icon name="plus" size={14} />添加变量</button>
    </div> : <textarea className="textarea code-area" aria-label="原始文本" spellCheck={false} value={serialize(lines, hidden)} onChange={e => {
      const next = editVisibleSource(draft, hidden, e.target.value);
      if (next === null) toast('info', '请在表格中编辑已隐藏的变量。'); else setDraft(next);
    }} />}
    <div className="field-row" style={{ marginTop: 12 }}>
      <button type="button" className="btn btn-sm btn-primary" disabled={(!dirty && !renamingKey) || pending.save || !name.trim()} onClick={save}>{pending.save && <Spinner />}保存配置</button>
      {dirty && <button type="button" className="btn btn-sm btn-ghost" onClick={() => { setDraft(config.text); setName(config.name); }}>放弃修改</button>}
      <span className="grow" />
      <button type="button" className="btn btn-sm btn-ghost subtle" onClick={() => setConfirm(true)}><Icon name="trash" size={14} />删除配置</button>
    </div>
    {confirm && <Dialog title={`删除配置「${config.name}」？`} description="只删除工作台里的这套配置，不会改动 .env 文件和原始备份。" onClose={() => setConfirm(false)} footer={<>
      <button type="button" className="btn btn-ghost" data-close onClick={() => setConfirm(false)}>先不删</button>
      <button type="button" className="btn btn-danger" disabled={pending.delete} onClick={() => void run('delete', () => api.env.deleteConfig({ id: config.id, expectedRevision: config.revision }), { success: '配置已删除' })
        .then((r) => { setConfirm(false); if (r) onDeleted(); })}>{pending.delete && <Spinner />}删除</button>
    </>} />}
  </section>;
}
