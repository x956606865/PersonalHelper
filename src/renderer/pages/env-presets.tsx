import { useMemo, useState } from 'react';
import type { EnvChoice, EnvConfig, EnvConflict, EnvPreset } from '../../contracts/env';
import { mergeEnvConfigs } from '../../core/env-merge';
import { Icon } from '../components/icon';
import { newTaskId } from '../../contracts/result';
import { api, errorText } from '../lib/bridge';
import { Dialog, Notice } from '../components/ui';

export interface PresetDraft {
  configs: EnvConfig[];
  sources: EnvPreset['sources'];
  existing?: EnvPreset;
  applyAfterSave?: boolean;
}

/** Resolve each saved config ID to the current effective occurrence of the key. */
export function presetChoices(conflicts: EnvConflict[], rules: EnvPreset['sources']): EnvChoice[] {
  const winners = new Map(rules.map(rule => [rule.key, rule.configId]));
  return conflicts.flatMap(({ key, sources }) => {
    const source = sources.find(s => s.configId === winners.get(key));
    return source ? [{ key, ...source }] : [];
  });
}

export function PresetDialog({ draft, targetId, configs, onClose, onSaved }: {
  draft: PresetDraft; targetId: string; configs: EnvConfig[]; onClose: () => void; onSaved: (preset: EnvPreset) => void;
}) {
  const [id] = useState(() => draft.existing?.id ?? newTaskId());
  const [name, setName] = useState(draft.existing?.name ?? '');
  const [configIds, setConfigIds] = useState(draft.existing?.configIds ?? draft.configs.map(c => c.id));
  const [sources, setSources] = useState(() => new Map(draft.sources.map(s => [s.key, s.configId])));
  const byId = useMemo(() => new Map(configs.map(c => [c.id, c])), [configs]);
  const selected = useMemo(() => configIds.flatMap(id => byId.get(id) ?? []), [configIds, byId]);
  const merge = useMemo(() => selected.length ? mergeEnvConfigs(selected, false, []) : undefined, [selected]);
  const conflicts = merge?.ok ? merge.value.conflicts : [];
  const complete = selected.length === configIds.length && !!merge?.ok && conflicts.every(c => c.sources.some(s => s.configId === sources.get(c.key)));
  const move = (i: number, delta: number) => {
    const ids = [...configIds]; ids.splice(i + delta, 0, ids.splice(i, 1)[0]!); setConfigIds(ids);
  };
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const save = async () => {
    if (!complete || !name.trim() || busy) return;
    setBusy(true);
    // Keep dormant rules if a key temporarily ceased to conflict.
    const rules = [...sources].filter(([, configId]) => configIds.includes(configId)).map(([key, configId]) => ({ key, configId }));
    const r = await api.env.savePreset({ targetId, id, name: name.trim(), configIds,
      sources: rules, expectedRevision: draft.existing?.revision ?? null });
    setBusy(false);
    if (r.ok) onSaved(r.value); else setError(errorText(r.error));
  };
  return <Dialog title={draft.applyAfterSave ? '选择预设的冲突来源' : '保存预设'} onClose={onClose} footer={<>
    <button type="button" className="btn btn-ghost" data-close onClick={onClose}>取消</button>
    <button type="submit" form="env-preset-form" className="btn btn-primary" disabled={busy || !name.trim() || !complete}>
      {draft.applyAfterSave ? '保存并预览' : '保存预设'}</button></>}>
    <form id="env-preset-form" className="stack-16" onSubmit={e => { e.preventDefault(); void save(); }}>
      <label className="field"><span className="field-label">预设名称</span>
        <input className="input" value={name} maxLength={200} autoFocus onChange={e => setName(e.target.value)} /></label>
      <div className="field"><span className="field-label">应用顺序</span>
        {draft.existing && !draft.applyAfterSave ? <>
          <ol className="plain-list">{configIds.map((id, i) => <li className="field-row" key={id}>
            <span className="order-num num">{i + 1}</span><span className="grow">{byId.get(id)?.name ?? '已删除的配置'}</span>
            <button type="button" className="btn btn-xs btn-ghost btn-icon" aria-label={`前移第 ${i + 1} 套配置`} disabled={!i} onClick={() => move(i, -1)}><Icon name="chevronUp" size={14}/></button>
            <button type="button" className="btn btn-xs btn-ghost btn-icon" aria-label={`后移第 ${i + 1} 套配置`} disabled={i === configIds.length - 1} onClick={() => move(i, 1)}><Icon name="chevronDown" size={14}/></button>
            <button type="button" className="btn btn-xs btn-ghost btn-icon" aria-label={`移除第 ${i + 1} 套配置`} onClick={() => setConfigIds(configIds.filter(c => c !== id))}><Icon name="x" size={14}/></button>
          </li>)}</ol>
          {configs.some(c => !configIds.includes(c.id)) && <select className="select" aria-label="加入配置" value="" onChange={e => setConfigIds([...configIds, e.target.value])}>
            <option value="" disabled>加入配置</option>{configs.filter(c => !configIds.includes(c.id)).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>}
        </> : <span>{selected.map(c => c.name).join(' → ')}</span>}
      </div>
      {merge && !merge.ok && <Notice tone="error">{errorText(merge.error)}</Notice>}
      {conflicts.length > 0 && <div className="field"><span className="field-label">同名变量取值来源</span>
        {conflicts.map(c => <label key={c.key} className="field-row">
          <span className="mono grow">{c.key}</span>
          <select className="select" value={c.sources.find(s => s.configId === sources.get(c.key))?.configId ?? ''} onChange={e => setSources(new Map(sources).set(c.key, e.target.value))}>
            <option value="" disabled>选择配置</option>
            {c.sources.map(s => <option value={s.configId} key={s.configId}>{byId.get(s.configId)?.name}</option>)}
          </select></label>)}</div>}
      {error && <Notice tone="error">{error}</Notice>}
    </form>
  </Dialog>;
}
