import { useState } from 'react';
import { capabilityDefaults, capabilityNames, capabilityProviders, type AiAction, type CapabilityProvider, type ModelBinding, type ModelCapability } from '../../contracts/ai';

type BindingAction = Extract<AiAction,{capability:ModelCapability}>;
export function CapabilityBinding({capability, saved, busy, run, clearFeedback}: {
  capability:ModelCapability; saved?:ModelBinding; busy:boolean;
  run:(action:BindingAction) => Promise<boolean>; clearFeedback:() => void;
}) {
  const choices = capabilityProviders[capability];
  const defaults:Partial<Record<CapabilityProvider,string>> = capabilityDefaults[capability];
  const [editing, setEditing] = useState(false);
  const [provider, setProvider] = useState<CapabilityProvider>(choices[0]);
  const [model, setModel] = useState('');
  const [key, setKey] = useState('');
  const keepKey = saved?.provider === provider;

  function edit() {
    const selected = saved?.provider ?? choices[0];
    setProvider(selected);
    setModel(saved?.model ?? defaults[selected]!);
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
      if (await run({kind:'bindCapability', capability, provider, model, key})) close();
    }}>
      <div className="binding-fields">
        <label>提供商<select aria-label="提供商" className="input" value={provider} disabled={busy} onChange={event => {
          const next = event.target.value as CapabilityProvider;
          setProvider(next); setKey(''); clearFeedback();
          setModel(saved?.provider === next ? saved.model : defaults[next]!);
        }}>{choices.map(choice => <option key={choice}>{choice}</option>)}</select></label>
        <label>模型 ID<input className="input mono" disabled={busy} value={model} required spellCheck={false}
          onChange={event => { setModel(event.target.value); clearFeedback(); }}/></label>
      </div>
      <label>提供商密钥<input className="input" type="password" disabled={busy} value={key} autoComplete="new-password"
        placeholder={keepKey ? '已保存，留空保留原密钥' : provider + ' API Key'} required={!keepKey}
        onChange={event => { setKey(event.target.value); clearFeedback(); }}/></label>
      <div className="ai-actions">
        <button className="btn btn-primary" disabled={busy || !model.trim() || (!key.trim() && !keepKey)}>保存绑定</button>
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => { close(); clearFeedback(); }}>取消</button>
        {saved && <button type="button" className="btn btn-ghost binding-remove" disabled={busy} onClick={async () => {
          if (await run({kind:'unbindCapability',capability})) close();
        }}>解除绑定</button>}
      </div>
    </form>}
  </>;
}
