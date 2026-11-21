import type { ClipboardPage, HistoryQuery, SharedClipboardClient } from '../contracts/shared-clipboard';

const sessionKey = 'rei.web.access';

export function remember(code: string) { sessionStorage.setItem(sessionKey,code); }
export function accessCode() { return sessionStorage.getItem(sessionKey) ?? ''; }
export async function request(route: string, options?: RequestInit) {
  const headers = new Headers(options?.headers);
  const code = accessCode();
  if (code) headers.set('Authorization','Bearer ' + code);
  const res = await fetch('/api/' + route,{ ...options, headers, cache: 'no-store' });
  if (res.status === 401) {
    sessionStorage.removeItem(sessionKey);
    window.dispatchEvent(new Event('rei-access-expired'));
    throw new Error('请重新输入桌面端显示的访问码');
  }
  if (res.status === 422) throw new Error(await res.text());
  if (res.status === 409) throw new Error('便利贴已锁定或已移除');
  if (!res.ok) throw new Error(res.status === 404 ? '这条内容已移除或过期' : '请求失败，请确认工作台仍在运行');
  return res;
}
async function historyPage(query: HistoryQuery): Promise<ClipboardPage> {
  const params = new URLSearchParams();
  for (const [key,value] of Object.entries(query)) if (value !== undefined) params.set(key,String(value));
  return (await request('history?' + params)).json();
}

export function changeSubscription(route: string) {
  const listeners = new Set<() => void>();
  let stream: AbortController | undefined;

  // The desktop pushes invalidations over IPC. A single HTTP stream delivers them to this tab.
  async function watchChanges(signal: AbortSignal) {
    while (!signal.aborted) {
      try {
        const res = await request(route, {signal});
        const reader = res.body!.getReader();
        while (!signal.aborted) {
          const {done} = await reader.read();
          if (done) break;
          for (const load of listeners) load();
        }
      } catch {
        if (!signal.aborted) for (const load of listeners) load();
      }
      if (!signal.aborted) await new Promise(resolve => setTimeout(resolve,1000));
    }
  }
  return (load: () => void) => {
    listeners.add(load);
    if (!stream) {
      stream = new AbortController();
      void watchChanges(stream.signal);
    }
    return () => {
      listeners.delete(load);
      if (!listeners.size) { stream?.abort(); stream = undefined; }
    };
  };
}
export const webClipboard: Omit<SharedClipboardClient,'restore'> = {
  list: query => historyPage(typeof query === 'number' ? {limit:query} : query),
  state: async () => (await request('clipboard/state')).json(),
  send: async () => (await request('clipboard/send',{method:'POST'})).json(),
  setAuto: async enabled => { await request('clipboard/auto?enabled='+enabled,{method:'PUT'}); },
  clear: async () => { await request('history',{method:'DELETE'}); },
  remove: async id => { await request('history/'+id,{method:'DELETE'}); },
  subscribe: changeSubscription('clipboard/changes'),
};
