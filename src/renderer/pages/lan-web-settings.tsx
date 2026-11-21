import { useEffect, useState } from 'react';
import type { WebAccess } from '../../contracts/lan-web';
import { api } from '../lib/bridge';
import { useToast } from '../components/ui';

export function LanWebSettings() {
  const [state,setState] = useState<WebAccess>();
  const [error,setError] = useState('');
  const [pending,setPending] = useState<boolean>();
  const toast = useToast();
  useEffect(() => {
    let active = true;
    const load = () => api.lanWeb.access().then(value => {
      if (active) { setState(value); setError(''); }
    }, () => { if (active) setError('网页服务暂不可用'); });
    void load();
    const timer = setInterval(load, 15000);
    return () => { active = false; clearInterval(timer); };
  },[]);
  return <section className="field"><div className="field-row" style={{justifyContent:'space-between'}}>
    <span className="field-label">局域网网页版</span>
    <button className="btn btn-xs btn-secondary" disabled={!state?.urls.length}
      onClick={() => api.lanWeb.open().catch(() => toast('error','未能打开网页'))}>在浏览器打开</button></div>
    {state?.urls.map(url => <code key={url} style={{userSelect:'all'}}>{url}</code>)}
    <label className="checkbox-label"><input type="checkbox" checked={pending ?? Boolean(state?.code)} disabled={!state || pending !== undefined}
      onChange={async e => {
        const enabled = e.target.checked;
        setPending(enabled);
        try { setState(await api.lanWeb.requireCode(enabled)); }
        catch { toast('error','未能保存访问码设置'); } finally { setPending(undefined); }
      }}/>需要访问码</label>
    {state?.code && <details><summary>查看访问码</summary><code style={{userSelect:'all'}}>{state.code}</code></details>}
    {(error || state?.error) && <p role="alert">{error || state?.error}</p>}
  </section>;
}
