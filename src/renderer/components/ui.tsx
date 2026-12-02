import { createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { Result } from '../../contracts/result';
import { errorText } from '../lib/error-text';
import { Icon } from './icon';
import type { IconName } from './icon';

type Toast = { id: number; tone: 'error' | 'success' | 'info'; text: string; action?: { label: string; run: () => void; durationMs?: number }; leaving?: boolean };
const TOAST_EXIT_MS = 220;
const ToastContext = createContext<(tone: Toast['tone'], text: string, action?: Toast['action']) => () => void>(() => () => {});
export const useToast = () => useContext(ToastContext);

export function ToastHost({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const next = useRef(1);
  const push = useCallback((tone: Toast['tone'], text: string, action?: Toast['action']) => {
    const id = next.current++;
    setToasts((list) => [...list.slice(-3), { id, tone, text, action }]);
    const dismiss = () => setToasts(list => list.filter(item => item.id !== id));
    if (action && action.durationMs === undefined) return dismiss;
    // Mark first so the exit animation can play, then drop it.
    setTimeout(() => {
      setToasts((list) => list.map((t) => t.id === id ? { ...t, leaving: true } : t));
      setTimeout(() => setToasts((list) => list.filter((t) => t.id !== id)), TOAST_EXIT_MS);
    }, action?.durationMs ?? (tone === 'error' ? 7000 : 3500));
    return dismiss;
  }, []);
  const icon: Record<Toast['tone'], IconName> = { error: 'octagonX', success: 'circleCheck', info: 'info' };
  return <ToastContext.Provider value={push}>
    {children}
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => <div key={t.id} className={`toast ${t.tone}${t.leaving ? ' leaving' : ''}`}><Icon name={icon[t.tone]} /><span>{t.text}</span>
        {t.action && <>
          <button className="toast-action" onClick={() => { setToasts(list => list.filter(item => item.id !== t.id)); t.action!.run(); }}>{t.action.label}</button>
          <button className="toast-dismiss" aria-label="关闭提醒" onClick={() => setToasts(list => list.filter(item => item.id !== t.id))}><Icon name="x" size={12}/></button>
        </>}</div>)}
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

export function topDialogBackdrop() {
  const scope = Array.from(document.querySelectorAll('dialog:modal')).at(-1) ?? document;
  return Array.from(scope.querySelectorAll<HTMLElement>('.dialog-backdrop:not(.leaving)')).reverse().find(node=>node.checkVisibility());
}

export function Dialog({ title, description, children, footer, closeLabel, onClose, onDismiss = onClose, headerAction, wide, escapeCloses=true }: {
  title: string; description?: string; children?: ReactNode; footer?: ReactNode; closeLabel?: string; onClose: () => void; onDismiss?: () => void; headerAction?: ReactNode; wide?: boolean; escapeCloses?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const backdrop = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const escapeRef=useRef(escapeCloses);
  escapeRef.current=escapeCloses;
  const dismiss = useRef(onDismiss);
  useLayoutEffect(() => { dismiss.current = onDismiss; },[onDismiss]);
  // Callers unmount dialogs directly, so the exit plays on a detached snapshot rather than delaying every close path.
  useLayoutEffect(() => () => {
    const node = backdrop.current;
    if (!node || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const ghost = node.cloneNode(true) as HTMLElement;
    ghost.classList.add('leaving');
    ghost.setAttribute('aria-hidden', 'true');
    ghost.removeAttribute('id');
    ghost.querySelectorAll('[id]').forEach((el) => el.removeAttribute('id'));
    document.body.appendChild(ghost);
    const remove = () => ghost.remove();
    ghost.addEventListener('animationend', (e) => { if (e.target === ghost) remove(); });
    setTimeout(remove, 400);
  }, []);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const first = ref.current?.querySelector<HTMLElement>('input, textarea, select, button:not([data-close])');
    first?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (!escapeRef.current || event.key !== 'Escape' || event.isComposing || event.keyCode === 229) return;
      // Dialogs can stack (the env dialog opens its own confirmations); Esc closes only the topmost.
      if (topDialogBackdrop() !== backdrop.current) return;
      event.preventDefault(); event.stopPropagation(); dismiss.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => { window.removeEventListener('keydown', onKey, true); previous?.focus?.(); };
  }, []);
  return <div ref={backdrop} className="dialog-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget) onDismiss(); }}>
    <div ref={ref} className={`dialog${wide ? ' wide' : ''}`} role="dialog" aria-modal="true" aria-labelledby={titleId}>
      <div>
        {closeLabel && <button data-close className="dialog-close btn btn-ghost btn-icon btn-sm" aria-label={closeLabel} title={closeLabel} onClick={onClose}><Icon name="x" size={16}/></button>}
        {headerAction}
        <h2 id={titleId} className="dialog-title">{title}</h2>
        {description && <p className="dialog-desc">{description}</p>}
      </div>
      {children}
      {footer && <div className="dialog-foot">{footer}</div>}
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
    <Icon name="check" size={12} strokeWidth={3} />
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
