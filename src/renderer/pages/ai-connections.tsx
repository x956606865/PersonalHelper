import { useEffect, useMemo, useRef, useState } from 'react';
import chatgptLogo from '../assets/chatgpt-logo-white.svg';
import {capabilityNames, searchProviders, type AiAction, type AiSettings, type ModelCapability, type SearchProvider} from '../../contracts/ai';
import { ModelField } from '../components/model-field';
import { useModelCatalog, CatalogFeedback } from './use-model-catalog';
import { CapabilityBinding } from './ai-capability-binding';
import { ChatMessage } from '../chat/chat-message';
import { useChatGeneration, type ChatRequest } from '../chat/use-chat-generation';
import { api } from '../lib/bridge';
import { Dialog, Notice, Spinner } from '../components/ui';

function failure(error: unknown) {
  return error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : '操作未完成，请重试。';
}

type Area = 'chat' | 'provider' | 'search' | ModelCapability;
export function AiConnections() {
  const [settings, setSettings] = useState<AiSettings>();
  const [selected, setSelected] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [key, setKey] = useState('');
  const [searchProvider, setSearchProvider] = useState<SearchProvider>('Tavily');
  const [searchKey, setSearchKey] = useState('');
  const [operation, setBusy] = useState<AiAction['kind']>();
  const [feedback, setFeedback] = useState<{ area: Area; message: string; error?: boolean }>();
  const [loadError, setLoadError] = useState('');
  const [welcome, setWelcome] = useState(false);
  const pendingLogin = useRef(false);
  const {generate, stop} = useChatGeneration();
  const [probe, setProbe] = useState<{ area: 'chat' | 'provider'; models?: string[] }>();
  const [model, setModel] = useState<string>();
  const [answer, setAnswer] = useState('');

  const dirty = baseUrl.trim() !== (settings?.provider?.baseUrl ?? '') || Boolean(key);
  const draftRequest = useMemo(() => {
    if (probe?.area === 'chat') return !probe.models && selected ? {kind:'testChat' as const,clientId:selected} : undefined;
    if (URL.canParse(baseUrl) && (dirty || (probe && !probe.models))) return {kind:'listProviderModels' as const,baseUrl,key};
  },[baseUrl,key,dirty,probe,selected]);
  const draftCatalog = useModelCatalog(draftRequest);
  const busy = operation ?? (draftRequest?.kind === 'testChat' && draftCatalog.loading ? 'testChat' : undefined);

  useEffect(() => {
    let mounted = true;
    api.ai.request({ kind: 'status' }).then(({ settings: value }) => {
      if (!mounted) return;
      setSettings(value);
      setSelected(value.activeClientId ?? value.accounts[0]?.clientId ?? '');
      setBaseUrl(value.provider?.baseUrl ?? '');
      setSearchProvider(value.searchProvider ?? 'Tavily');
    }, error => { if (mounted) setLoadError(failure(error)); });
    return () => {
      mounted = false;
      if (pendingLogin.current) void api.ai.request({ kind: 'cancel' }).catch(() => {});
    };
  }, []);

  async function run(action: Exclude<AiAction, {kind:'generateSample'}> | Extract<ChatRequest, {kind:'generateSample'}>, area: Area) {
    if (action.kind !== 'generateSample' && action.kind !== 'testProvider' && action.kind !== 'testChat') setProbe(undefined);
    setAnswer('');
    setBusy(action.kind);
    setFeedback(undefined);
    pendingLogin.current = action.kind === 'signIn';
    try {
      const reply = action.kind === 'generateSample'
        ? await generate(action, delta => setAnswer(text => text + delta))
        : await api.ai.request(action);
      setSettings(reply.settings);
      if (reply.models && (area === 'provider' || area === 'chat')) {
        setProbe({area,models:reply.models});
        setModel(previous => probe?.area === area ? previous : undefined);
      }
      if (action.kind === 'saveProvider') setProbe({area:'provider'});
      if (action.kind === 'signIn') {
        setModel(undefined); setSelected(reply.settings.activeClientId ?? ''); setProbe({area:'chat'});
      }
      if (area === 'search') setSearchKey('');
      if (action.kind === 'saveProvider' || action.kind === 'removeProvider') {
        setBaseUrl(reply.settings.provider?.baseUrl ?? '');
        setKey('');
      }
      if (reply.firstSignIn) setWelcome(true);
      if (reply.message) setFeedback({ area, message: reply.message });
      return true;
    } catch (error) {
      if (action.kind === 'testProvider' || action.kind === 'testChat') {
        setProbe({area:action.kind === 'testChat' ? 'chat' : 'provider',models:[]});
        if (probe?.area !== area) setModel(undefined);
      }
      setFeedback({area,message:failure(error),error:true}); return false;
    }
    finally { pendingLogin.current = false; setBusy(undefined); }
  }

  if (loadError) return <Notice tone="error">{loadError}</Notice>;
  if (!settings) return <Spinner />;
  const account = settings.accounts.find(a => a.clientId === selected);
  const hasSavedKey = settings.provider?.hasKey && settings.provider.baseUrl === baseUrl.trim();
  const result = (area: Area) => feedback?.area === area &&
    <p role={feedback.error ? 'alert' : 'status'} className={feedback.error ? 'danger-text' : 'success-text'}>{feedback.message}</p>;
  const generation = (area: 'chat' | 'provider') => {
    const draft = (area === 'provider' && dirty && probe?.area !== 'chat') || (probe?.area === area && !probe.models);
    if (!draft && probe?.area !== area) return null;
    const models = draft ? draftCatalog.models : probe?.models ?? [];
    const selectedModel = model ?? models[0] ?? '';
    return <div className="ai-block ai-generation">
      <ModelField key={area === 'provider' ? baseUrl : selected} label="测试模型" models={models} value={selectedModel} disabled={!!busy} loading={draft && draftCatalog.loading}
        onChange={id => { setModel(id); setAnswer(''); setFeedback(undefined); }}/>
      {draft && <CatalogFeedback catalog={draftCatalog}/>}
      <div className="ai-actions">{busy === 'generateSample'
        ? <button className="btn btn-secondary" onClick={stop}>停止生成</button>
        : <button className="btn btn-secondary" disabled={!!busy || !selectedModel.trim() || (area === 'provider' && dirty)} onClick={() => void run({
          kind: 'generateSample', model:selectedModel, clientId: area === 'chat' ? selected : undefined,
        }, area)}>用示例日志测试生成</button>}</div>
      {answer && <div className="ai-sample-answer" aria-label="示例回答"><ChatMessage text={answer} complete={busy !== 'generateSample'}/></div>}
    </div>;
  };
  return <>
    <section className="ai-block">
      <h3>ChatGPT 账号</h3>
      <p className="muted">通过 ChatGPT 套餐授权。连接测试仅读取可用模型。</p>
      {settings.accounts.length > 0 && <label>选择账号<select className="input" value={selected} disabled={Boolean(busy)}
        onChange={event => { setSelected(event.target.value); setModel(undefined); setProbe(settings.accounts.some(a => a.clientId === event.target.value && a.connected) ? {area:'chat'} : undefined); setFeedback(undefined); }}>
        {settings.accounts.map(a => <option key={a.clientId} value={a.clientId}>{a.label}（{a.connected ? '已绑定' : '已退出'}）</option>)}
        <option value="">绑定其他账号或工作区</option>
      </select></label>}
      <div className="ai-actions">
        <button className="btn chatgpt-login" data-oai-siwc-button="" disabled={Boolean(busy)} onClick={() => void run({ kind: 'signIn', clientId: selected || undefined }, 'chat')}>
          {busy !== 'signIn' && <img src={chatgptLogo} width={18} height={18} alt="" />}
          {busy === 'signIn' ? <><Spinner />等待浏览器授权</> : account?.connected ? '重新授权' : 'Continue with ChatGPT'}
        </button>
        {busy === 'signIn' && <button className="btn btn-secondary" onClick={() => void api.ai.request({ kind: 'cancel' })}>取消登录</button>}
        {account?.connected && <>
          <button className="btn btn-secondary" disabled={Boolean(busy)} onClick={() => void run({ kind: 'testChat', clientId: selected }, 'chat')}>测试账号连接</button>
          <button className="btn btn-ghost" disabled={Boolean(busy)} onClick={() => void run({ kind: 'usage' }, 'chat')}>管理用量</button>
          <button className="btn btn-ghost" disabled={Boolean(busy)} onClick={() => void run({ kind: 'signOut', clientId: selected }, 'chat')}>退出账号</button>
        </>}
      </div>
      {generation('chat')}
      {result('chat')}
    </section>
    <section className="ai-block">
      <h3>自定义 API 服务商</h3>
      <p className="muted">支持提供 OpenAI 兼容模型列表的服务。</p>
      <label>API 基础地址<input type="url" className="input mono" placeholder="https://api.example.com/v1" spellCheck={false}
        value={baseUrl} disabled={Boolean(busy)} onChange={e => { setBaseUrl(e.target.value); setProbe(undefined); setModel(undefined); setFeedback(undefined); }} /></label>
      <label>API 密钥<input type="password" className="input" autoComplete="new-password" spellCheck={false}
        placeholder={hasSavedKey ? '已保存，留空保留原密钥' : '无需鉴权的服务可留空'} disabled={Boolean(busy)}
        value={key} onChange={e => { setKey(e.target.value); setProbe(undefined); setModel(undefined); setFeedback(undefined); }} /></label>
      <div className="ai-actions">
        <button className="btn btn-primary" disabled={Boolean(busy) || !baseUrl.trim() || !dirty}
          onClick={() => void run({ kind: 'saveProvider', baseUrl, key }, 'provider')}>保存服务商</button>
        <button className="btn btn-secondary" disabled={Boolean(busy) || !settings.provider || dirty}
          onClick={() => void run({ kind: 'testProvider' }, 'provider')}>{busy === 'testProvider' && <Spinner />}测试连接</button>
        {settings.provider && <button className="btn btn-ghost" disabled={Boolean(busy)}
          onClick={() => void run({ kind: 'removeProvider' }, 'provider')}>移除服务商</button>}
      </div>
      {generation('provider')}
      {result('provider')}
    </section>
    <section className="ai-block">
      <h3>联网搜索</h3>
      <label>搜索服务<select className="input" value={searchProvider} disabled={!!busy}
        onChange={event => {setSearchProvider(event.target.value as SearchProvider); setSearchKey(''); setFeedback(undefined);}}>
        {searchProviders.map(provider => <option key={provider}>{provider}</option>)}
      </select></label>
      <label>搜索密钥<input className="input" type="password" autoComplete="new-password" value={searchKey} disabled={!!busy}
        placeholder={settings.searchProvider === searchProvider ? '已保存，可输入新密钥' : searchProvider + ' API Key'}
        onChange={event => setSearchKey(event.target.value)}/></label>
      <div className="ai-actions">
        <button className="btn btn-primary" disabled={!!busy || !searchKey.trim()}
          onClick={() => void run({kind:'saveSearch', provider:searchProvider, key:searchKey}, 'search')}>
          {settings.searchProvider === searchProvider ? '更新密钥' : '启用搜索'}
        </button>
        {settings.searchProvider && <button className="btn btn-ghost" disabled={!!busy}
          onClick={() => void run({kind:'disableSearch'}, 'search')}>关闭 {settings.searchProvider} 搜索</button>}
      </div>
      {result('search')}
    </section>
    {(['image','decision'] as const).map(capability => <section className="ai-block" aria-label={capabilityNames[capability]} key={capability}>
      <CapabilityBinding capability={capability} saved={settings[capability]} busy={!!busy}
        clearFeedback={() => setFeedback(undefined)} run={action => run(action,capability)}/>
      {result(capability)}
    </section>)}
    {welcome && <Dialog title="已连接 ChatGPT 套餐" onClose={() => setWelcome(false)} footer={
      <button className="btn btn-primary" onClick={() => setWelcome(false)}>知道了</button>}>
      符合条件的 AI 请求将使用你的 ChatGPT 套餐。你可以在 ChatGPT 设置中管理用量。
    </Dialog>}
  </>;
}
