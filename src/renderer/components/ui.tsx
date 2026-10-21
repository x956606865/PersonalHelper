import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { Result } from '../../contracts/result';
import { errorText } from '../lib/bridge';
import { Icon } from './icon';
import type { IconName } from './icon';

type Toast = { id: number; tone: 'error' | 'success' | 'info'; text: string };
const ToastContext = createContext<(tone: Toast['tone'], text: string) => void>(() => undefined);
export const useToast = () => useContext(ToastContext);

export function ToastHost({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const next = useRef(1);
  const push = useCallback((tone: Toast['tone'], text: string) => {
    const id = next.current++;
    setToasts((list) => [...list.slice(-3), { id, tone, text }]);
    setTimeout(() => setToasts((list) => list.filter((t) => t.id !== id)), tone === 'error' ? 7000 : 3500);
  }, []);
  const icon: Record<Toast['tone'], IconName> = { error: 'octagonX', success: 'circleCheck', info: 'info' };
  return <ToastContext.Provider value={push}>
    {children}
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => <div key={t.id} className={`toast ${t.tone}`}><Icon name={icon[t.tone]} /><span>{t.text}</span></div>)}
    </div>
  </ToastContext.Provider>;
}

/**
 * Runs one write at a time per key. Failures surface as a toast; the caller's onFail usually reloads,
 * because conflicts and unknown outcomes must be re-read rather than replayed.
 */
export function useAction() {
  const toast = useToast();
  const [pending, setPending] = useState<Record<string, boolean>>({});
  const busy = useRef(new Set<string>());
  const run = useCallback(async <T,>(key: string, action: () => Promise<Result<T>>, opts: { success?: string; onFail?: () => void } = {}): Promise<T | undefined> => {
    if (busy.current.has(key)) return undefined;
    busy.current.add(key);
    setPending((p) => ({ ...p, [key]: true }));
    try {
      const result = await action();
      if (!result.ok) { toast('error', errorText(result.error)); opts.onFail?.(); return undefined; }
      if (opts.success) toast('success', opts.success);
      return result.value;
    } catch (reason) {
      toast('error', '操作没有完成：' + String(reason)); opts.onFail?.(); return undefined;
    } finally {
      busy.current.delete(key);
      setPending((p) => { const { [key]: _, ...rest } = p; return rest; });
    }
  }, [toast]);
  return { run, pending };
}

export function Dialog({ title, description, children, footer, onClose, wide }: {
  title: string; description?: string; children?: ReactNode; footer: ReactNode; onClose: () => void; wide?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const first = ref.current?.querySelector<HTMLElement>('input, textarea, select, button:not([data-close])');
    first?.focus();
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', onKey, true);
    return () => { window.removeEventListener('keydown', onKey, true); previous?.focus?.(); };
  }, [onClose]);
  return <div className="dialog-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <div ref={ref} className={`dialog${wide ? ' wide' : ''}`} role="dialog" aria-modal="true" aria-labelledby="dialog-title">
      <div>
        <h2 id="dialog-title" className="dialog-title">{title}</h2>
        {description && <p className="dialog-desc">{description}</p>}
      </div>
      {children}
      <div className="dialog-foot">{footer}</div>
    </div>
  </div>;
}

export function Spinner() { return <Icon name="loader" className="spin" />; }

export function Notice({ tone, children, actions }: { tone: 'warning' | 'error' | 'info'; children: ReactNode; actions?: ReactNode }) {
  return <div className={`notice notice-${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
    <Icon name={tone === 'warning' ? 'alert' : tone === 'error' ? 'octagonX' : 'info'} />
    <span className="grow">{children}</span>
    {actions}
  </div>;
}

export function CheckButton({ done, pending, label, onClick }: { done: boolean; pending?: boolean; label: string; onClick: () => void }) {
  return <button type="button" className={`check${done ? ' done' : ''}${pending ? ' pending' : ''}`} aria-label={label}
    aria-pressed={done} disabled={pending} onClick={onClick}>
    {done && <Icon name="check" size={12} strokeWidth={3} />}
  </button>;
}

export function Skeleton({ rows = 3 }: { rows?: number }) {
  return <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }} aria-label="正在读取">
    {Array.from({ length: rows }, (_, i) => <div key={i} className="skeleton" />)}
  </div>;
}

export function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return <Notice tone="error" actions={<button type="button" className="btn btn-sm btn-ghost" onClick={onRetry}>重新读取</button>}>
    读取失败：{message}
  </Notice>;
}
