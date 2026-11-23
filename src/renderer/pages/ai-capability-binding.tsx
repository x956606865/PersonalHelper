import { useMemo, useState } from 'react';
import { capabilityDefaults, capabilityNames, capabilityProviders, type AiAction, type CapabilityProvider, type ModelBinding, type ModelCapability } from '../../contracts/ai';

import { ModelField } from '../components/model-field';
import { CatalogFeedback, useModelCatalog } from './use-model-catalog';

type BindingAction = Extract<AiAction,{capability:ModelCapability}>;
export function CapabilityBinding({capability, saved, busy, run, clearFeedback}: {
  capability:ModelCapability; saved?:ModelBinding; busy:boolean;
  run:(action:BindingAction) => Promise<boolean>; clearFeedback:() => void;
}) {
  const choices = capabilityProviders[capability];
  const defaults:Partial<Record<CapabilityProvider,string>> = capabilityDefaults[capability];
  const [editing, setEditing] = useState(false);
  const [provider, setProvider] = useState<CapabilityProvider>(choices[0]);
  const [imageOnly,setImageOnly] = useState(true);
  const [chosen, setModel] = useState<string>();
  const [key, setKey] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const custom = provider === 'OpenAI 兼容';
  const savedUrl = saved?.provider === 'OpenAI 兼容' ? saved.baseUrl : '';
  const keepKey = saved?.provider === provider && (!custom || baseUrl.trim().replace(/\/+$/, '') === savedUrl);

  const request = useMemo(() => editing && (key.trim() || keepKey) && (!custom || URL.canParse(baseUrl))
    ? {kind:'listCapabilityModels' as const, capability,provider,baseUrl,key} : undefined,
    [editing,capability,provider,baseUrl,key,keepKey,custom]);
  const catalog = useModelCatalog(request);

  const preferred = defaults[provider] ?? '';
  const filtered = capability === 'image' && imageOnly;
  const models = filtered ? catalog.imageModels : catalog.models;
  const model = chosen ?? (models.includes(preferred) ? preferred : models[0] ?? (catalog.models.length ? '' : preferred));

  function edit() {
    const selected = saved?.provider ?? choices[0];
    setImageOnly(true);
    setProvider(selected);
    setBaseUrl(savedUrl);
    setModel(saved?.model);
    setKey('');
    clearFeedback();
    setEditing(true);
  }
  function close() { setKey(''); setEditing(false); }
  const title = capabilityNames[capability];
  return <>
    <div className="binding-heading">
      <div><h3>{title}</h3><p className="muted">{saved ? saved.provider + ' · ' + saved.model : '未绑定'}</p></div>
      {!editing && <div className="ai-actions">
        {saved && <button className="btn btn-ghost" disabled={busy} onClick={() => void run({kind:'testCapability',capability})}>测试连接</button>}
        <button className="btn btn-secondary" disabled={busy} onClick={edit}>{saved ? '管理绑定' : '绑定提供商'}</button>
      </div>}
    </div>
    {editing && <form className="binding-form" onSubmit={async event => {
      event.preventDefault();
      if (await run({kind:'bindCapability', capability, provider, model, key, ...(custom && {baseUrl})})) close();
    }}>
      <label>提供商<select aria-label="提供商" className="input" value={provider} disabled={busy} onChange={event => {
          const next = event.target.value as CapabilityProvider;
          setBaseUrl(savedUrl);
          setProvider(next); setKey(''); clearFeedback();
          setModel(saved?.provider === next ? saved.model : undefined);
        }}>{choices.map(choice => <option key={choice}>{choice}</option>)}</select></label>
      {custom && <label>API 基础地址<input className="input mono" type="url" required spellCheck={false}
        placeholder="https://api.example.com/v1" value={baseUrl} disabled={busy}
        onChange={event => { setBaseUrl(event.target.value); setModel(undefined); clearFeedback(); }}/></label>}
      <label>提供商密钥<input className="input" type="password" disabled={busy} value={key} autoComplete="new-password"
        placeholder={keepKey ? '已保存，留空保留原密钥' : provider + ' API Key'} required={!keepKey}
        onChange={event => { setKey(event.target.value); clearFeedback(); }}/></label>
      <ModelField key={custom ? baseUrl : provider} value={model} models={models} loading={catalog.loading} disabled={busy}
        filter={capability === 'image' && <label className="model-filter"><input type="checkbox" checked={imageOnly}
          disabled={busy} onChange={e => setImageOnly(e.target.checked)}/>仅显示生图模型</label>}
        emptyText={filtered && catalog.models.length ? '未识别到生图模型，可关闭筛选或输入模型 ID' : undefined}
        onChange={id => { setModel(id); clearFeedback(); }}/>
      <CatalogFeedback catalog={catalog}/>
      <div className="ai-actions">
        <button className="btn btn-primary" disabled={busy || !model.trim() || (custom && !baseUrl.trim()) || (!key.trim() && !keepKey)}>保存绑定</button>
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => { close(); clearFeedback(); }}>取消</button>
        {saved && <button type="button" className="btn btn-ghost binding-remove" disabled={busy} onClick={async () => {
          if (await run({kind:'unbindCapability',capability})) close();
        }}>解除绑定</button>}
      </div>
    </form>}
  </>;
}
