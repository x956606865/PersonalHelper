import type { Ref } from 'react';
import './chat.css';

export function ChatComposer({inputRef, label, placeholder, value, onChange, onSend, enabled, onBack, sendLabel = '发送'}: {
  inputRef?: Ref<HTMLTextAreaElement>; label: string; placeholder: string; value: string;
  onChange: (value: string) => void; onSend: () => void; enabled: boolean; onBack?: () => void; sendLabel?: string;
}) {
  const canSend = enabled && !!value.trim();
  return <form className="ai-composer" onSubmit={e => {
    e.preventDefault();
    if (canSend) onSend();
  }}>
    <textarea ref={inputRef} rows={1} aria-label={label} placeholder={placeholder}
      value={value} onChange={e => onChange(e.target.value)} onKeyDown={e => {
        if (e.key !== 'Enter' || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey ||
            e.nativeEvent.isComposing || e.keyCode === 229) return;
        e.preventDefault();
        if (!e.repeat && canSend) e.currentTarget.form?.requestSubmit();
      }}/>
    <div className="ai-composer-actions">{onBack ? <button type="button" className="btn btn-ghost btn-sm" onClick={onBack}>返回</button> : <span>↵ 发送 · ⇧↵ 换行</span>}
      <button type="submit" className="btn btn-primary btn-sm" disabled={!canSend}>
        {sendLabel}<span aria-hidden="true">↵</span>
      </button>
    </div>
  </form>;
}
