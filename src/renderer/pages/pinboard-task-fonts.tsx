import { useLayoutEffect, useRef, useState } from 'react';
import { noteFontPresets, taskFontParts, taskFontSize, type NoteFont, type TaskTypography } from '../../contracts/pinboard';
import { fontPresets, hasLocalFamily } from './pinboard-fonts';

const parts = {
  title: { label: '标题', size: 14 },
  count: { label: '数量', size: 14 },
  input: { label: '快速添加', size: 13 },
  task: { label: '待办正文', size: 13 },
  detail: { label: '日期与项目', size: 12 },
};
type Part = keyof typeof parts;

export function TaskFontDialog({ pinId, value, change, close, save }: {
  pinId: number; value: TaskTypography; change: (value: TaskTypography) => void; close: () => void; save: () => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [part, setPart] = useState<Part>('task');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const selected = value[part] ?? {};
  const family = selected.family;
  const local = family?.startsWith('local:');
  const size = selected.size ?? parts[part].size;

  // Put the inspector beside the real pin so that editing previews the actual text and layout.
  useLayoutEffect(() => {
    const box = dialog.current!;
    const pin = document.querySelector<HTMLElement>(`article[data-pin-id="${pinId}"]`)!;
    box.showModal();
    function position() {
      const r = pin.getBoundingClientRect(), gap = 12;
      const x = r.right + gap + box.offsetWidth <= innerWidth ? r.right + gap : r.left - box.offsetWidth - gap;
      box.style.left = Math.max(gap, Math.min(x, innerWidth - box.offsetWidth - gap)) + 'px';
      box.style.top = Math.max(gap, Math.min(r.top, innerHeight - box.offsetHeight - gap)) + 'px';
    }
    position();
    const observer = new ResizeObserver(position);
    observer.observe(pin); observer.observe(box);
    window.addEventListener('resize', position);
    return () => { observer.disconnect(); window.removeEventListener('resize', position); box.close(); };
  }, [pinId]);

  function update(patch: { size?: number; family?: NoteFont }) {
    setError('');
    change({ ...value, [part]: { ...selected, ...patch } });
  }
  async function apply() {
    for (const key of taskFontParts) {
      const font = value[key]?.family;
      if (font?.startsWith('local:') && (!font.slice(6).trim() || !hasLocalFamily(font.slice(6).trim()))) {
        setPart(key); setError('请输入本机已安装的字体名称。'); return;
      }
    }
    setBusy(true);
    try { await save(); } catch { setBusy(false); setError('保存失败，请重试。'); }
  }
  return <dialog className="task-font-dialog" ref={dialog} aria-labelledby="task-font-heading"
    onCancel={e => { e.preventDefault(); if (!busy) close(); }}>
    <h2 className="dialog-title" id="task-font-heading">待办贴字体与字号</h2>
    <div className="task-font-parts" role="group" aria-label="待办贴部件">
      {taskFontParts.map(key => <button key={key} type="button" aria-pressed={part === key} disabled={busy}
        onClick={() => { setPart(key); setError(''); }}>{parts[key].label}</button>)}
    </div>
    <label className="mark-field">字体
      <select className="input" aria-label="字体" disabled={busy} value={local ? 'local' : family ?? ''} onChange={e =>
        update({ family: e.target.value === 'local' ? 'local:' : e.target.value ? e.target.value as NoteFont : undefined })}>
        <option value="">面板默认字体</option>
        {noteFontPresets.map(font => <option key={font} value={font}>{fontPresets[font].label}</option>)}
        <option value="local">本机字体</option>
      </select>
    </label>
    {local && <label className="mark-field">本机字体名称<input className="input" disabled={busy} maxLength={128} value={family!.slice(6)}
      placeholder="例如 Baskerville" onChange={e => update({ family: `local:${e.target.value}` })}
      onBlur={e => update({ family: `local:${e.target.value.trim()}` })} /></label>}
    <label className="task-font-size"><span>字号</span><output>{size} px</output>
      <input type="range" aria-label="字号" min={taskFontSize.min} max={taskFontSize.max} step={1} disabled={busy}
        value={size} onChange={e => update({ size: Number(e.target.value) })} />
    </label>
    {error && <span role="alert" className="danger-text">{error}</span>}
    <footer className="dialog-foot"><button className="btn btn-ghost" disabled={busy || (!family && selected.size === undefined)} onClick={() => {
      const next = { ...value }; delete next[part]; change(next); setError('');
    }}>恢复此项</button>
    <button className="btn btn-secondary" disabled={busy} onClick={close}>取消</button>
    <button className="btn btn-primary" disabled={busy} onClick={() => void apply()}>应用</button></footer>
  </dialog>;
}
