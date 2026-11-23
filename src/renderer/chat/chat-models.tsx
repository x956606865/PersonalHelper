import { useEffect, useState, type ReactNode } from 'react';
import type { AiSettings, AiModelChoice, ReasoningEffort } from '../../contracts/ai';
import { Icon } from '../components/icon';
import { ModelField } from '../components/model-field';
import { api } from '../lib/bridge';
import type { ChatConversation } from './conversation';
import './chat.css';

export function chatErrorText(error: unknown) { return String(error).replace(/^Error: (?:Error invoking remote method '[^']+': Error: )?/, ''); }

const effortNames: Record<ReasoningEffort, string> = {
  none:'关闭', minimal:'最低', low:'低', medium:'中', high:'高', xhigh:'很高', max:'最大', ultra:'超高',
};

// Rapidly opening another chat can reuse the same in-flight model list request.
const catalogRequests = new Map<string, Promise<AiModelChoice[]>>();
function loadChoices(key: string, service: string) {
  const existing = catalogRequests.get(key);
  if (existing) return existing;
  const request = api.ai.request(service ? {kind:'testChat', clientId:service} : {kind:'testProvider'})
    .then(reply => reply.modelChoices ?? []).finally(() => catalogRequests.delete(key));
  catalogRequests.set(key, request);
  return request;
}

export function useChatModels(conversation: ChatConversation, clearError: () => void) {
  const [settings, setSettings] = useState<AiSettings>();
  const [service, setService] = useState('');
  const [models, setModels] = useState<AiModelChoice[]>([]);
  const [model, setModel] = useState('');
  const [effort, setEffort] = useState<ReasoningEffort | ''>('');
  const [catalogError, setCatalogError] = useState('');
  const [statusAttempt, setStatusAttempt] = useState(0);
  const [reload, setReload] = useState(0);
  const serviceKey = service || settings?.provider?.baseUrl;
  // Keep the original key so existing model preferences carry over.
  const preferenceKey = serviceKey && 'reipanel.block-ai.model.' + serviceKey;
  const selectedModel = models.find(item => item.id === model);
  useEffect(() => {
    let open = true;
    setModels([]); setModel(''); setEffort(''); setCatalogError('');
    if (!preferenceKey) return;
    let saved: { model?: string; effort?: ReasoningEffort | '' } | null = null;
    try { saved = JSON.parse(localStorage.getItem(preferenceKey) ?? 'null'); } catch { /* Use the catalog default. */ }
    const previous = conversation.selection;
    if (previous?.service === service) saved = previous;
    loadChoices(preferenceKey, service).then(choices => {
      if (!open) return;
      const id = saved?.model || choices[0]?.id || '';
      const initial = choices.find(item => item.id === id);
      setModels(choices); setModel(id);
      setEffort(saved?.model === id && saved?.effort && initial?.efforts.includes(saved.effort) ? saved.effort : '');
      if (!choices.length) setCatalogError('模型列表为空，可手动输入模型 ID。');
    }, e => {
      if (open) { setCatalogError(chatErrorText(e)); setModel(saved?.model ?? ''); }
    });
    return () => { open = false; };
  }, [service, preferenceKey, reload, conversation]);
  function chooseModel(id: string, level: ReasoningEffort | '') {
    setModel(id); setEffort(level); clearError();
    if (preferenceKey) localStorage.setItem(preferenceKey, JSON.stringify({model:id, effort:level}));
  }
  useEffect(() => {
    let open = true;
    api.ai.request({kind:'status'}).then(reply => {
      if (!open) return;
      setCatalogError('');
      setSettings(reply.settings);
      const prior = conversation.selection?.service;
      const accounts = reply.settings.accounts.filter(a => a.connected);
      setService(accounts.some(a => a.clientId === prior) || (prior === '' && reply.settings.provider)
        ? prior! : reply.settings.activeClientId ?? accounts[0]?.clientId ?? '');
    }, e => { if (open) setCatalogError(chatErrorText(e)); });
    return () => { open = false; };
  }, [conversation, statusAttempt]);
  const services = (settings?.accounts ?? []).filter(a => a.connected).map(a => ({ id:a.clientId, label:'ChatGPT · ' + a.label }));
  if (settings?.provider) services.push({id:'',label:'自定义 API · ' + settings.provider.baseUrl});
  const available = services.length > 0;
  function selectService(id: string) {
    setModels([]); setService(id); clearError();
  }
  return {model, service, effort, selectedModel, models, settings, services, available, catalogError,
    chooseModel, selectService, retry: () => settings ? setReload(i => i+1) : setStatusAttempt(i => i+1),
    summary: (model || '模型') + ' · ' + (effort ? effortNames[effort] : '模型默认')};
}

export function ChatModelFields({catalog, children}: {catalog: ReturnType<typeof useChatModels>; children?: ReactNode}) {
  const {model, service, effort, selectedModel, models, settings, services, available, catalogError, chooseModel, selectService, retry} = catalog;
  return <>
    {services.length === 1 && <p>AI 服务 · {services[0]!.id ? 'ChatGPT 账号' : services[0]!.label}</p>}
    {services.length > 1 && <label>AI 服务<select className="input" value={service} disabled={!models.length && !catalogError} onChange={e => selectService(e.target.value)}>
      {services.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
    </select></label>}
    {settings && !available && <p>请先在「设置 → AI 服务」连接账号或配置 API。</p>}
    {available && <div className="chat-settings-layout"><div className="chat-model-options" data-extra={children ? true : undefined}>
      <ModelField key={service} value={model} models={models.map(item => item.id)} disabled={!models.length && !catalogError}
        loading={!models.length && !catalogError} onChange={id => chooseModel(id,'')}/>
      <label className="chat-effort">思考强度<span><select className="input" disabled={!selectedModel?.efforts.length} value={effort}
        onChange={e => chooseModel(model, e.target.value as ReasoningEffort | '')}>
        <option value="">模型默认</option>
        {selectedModel?.efforts.map(level => <option key={level} value={level}>{effortNames[level]}</option>)}
      </select><Icon name="chevronDown" size={14}/></span></label>
      {children}
    </div></div>}
    {!available && children}
    {catalogError && <div role="alert">{catalogError} <button className="btn btn-secondary" onClick={retry}>重试</button></div>}
  </>;
}
