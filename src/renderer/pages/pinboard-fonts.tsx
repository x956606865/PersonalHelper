import { useCallback, useState } from 'react';
import { noteFontPresets, noteFontSchema, type NoteFont, type WallPin } from '../../contracts/pinboard';
import { Dialog, useToast } from '../components/ui';
import { Icon } from '../components/icon';

export const defaultFontKey = 'reipanel.pinboard.defaultTextFont';
export function readDefaultFont(): NoteFont {
  const parsed = noteFontSchema.safeParse(localStorage.getItem(defaultFontKey));
  return parsed.success ? parsed.data : 'book';
}

export const fontPresets = {
  book: { label: '书页宋体', family: 'Charter, Georgia, "Songti SC", "Songti TC", "Noto Serif CJK SC", SimSun, serif' },
  sans: { label: '清晰黑体', family: 'var(--font-sans)' },
  mono: { label: '打字机', family: 'Menlo, Consolas, "PingFang SC", monospace' },
};
type Preset = typeof noteFontPresets[number];
type FontChoice = Preset | 'local' | null;
function isPreset(font: NoteFont): font is Preset { return Object.hasOwn(fontPresets, font); }
function localFamily(name: string) { return '"' + CSS.escape(name) + '"'; }
export function noteFontFamily(font: NoteFont): string {
  if (isPreset(font)) return fontPresets[font].family;
  return localFamily(font.slice(6)) + ', ' + fontPresets.book.family;
}

// A missing family renders with the fallback. Two different fallbacks distinguish
// installed proportional and fixed-width faces without enumerating system fonts.
export function hasLocalFamily(name: string) {
  const ctx = document.createElement('canvas').getContext('2d')!;
  const probe = 'WiIl 019 纸上日記';
  return ['serif', 'monospace'].some(fallback => {
    ctx.font = '36px ' + fallback;
    const baseline = ctx.measureText(probe).width;
    ctx.font = '36px ' + localFamily(name) + ', ' + fallback;
    return ctx.measureText(probe).width !== baseline;
  });
}

export function FontDialog({ pin, defaultFont, onSave, onClose }: {
  pin?: WallPin; defaultFont: NoteFont; onSave: (font: NoteFont | null) => Promise<void>; onClose: () => void;
}) {
  const initial = pin ? pin.textFont : defaultFont;
  const [choice, setChoice] = useState<FontChoice>(initial && !isPreset(initial) ? 'local' : initial);
  const [name, setName] = useState(initial?.startsWith('local:') ? initial.slice(6) : '');
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const close = useCallback(() => { if (!busy) onClose(); }, [busy, onClose]);
  const toast = useToast();
  const font: NoteFont | null = choice === 'local' ? `local:${name.trim()}` : choice;
  const options: { value: FontChoice; label: string }[] = [...(pin ? [{ value: null, label: '跟随默认字体' }] : []),
    ...noteFontPresets.map(value => ({ value, label: fontPresets[value].label })), { value: 'local', label: '本机字体' }];
  async function save() {
    if (choice === 'local' && !hasLocalFamily(name.trim())) { setMissing(true); return; }
    setBusy(true);
    try { await onSave(font); onClose(); }
    catch { toast('error', '字体保存失败，请重试'); setBusy(false); }
  }
  return <Dialog title={pin ? '这张文字贴的字体' : '所有墙的默认字体'} onClose={close} footer={<>
    <button className="btn btn-secondary" disabled={busy} onClick={onClose}>取消</button>
    <button className="btn btn-primary" disabled={busy || (choice === 'local' && !name.trim())} onClick={save}>应用</button>
  </>}>
    <div className="note-font-sample" style={{ fontFamily: noteFontFamily(font ?? defaultFont) }}>
      {pin?.text ?? '把今天的灵感，留在纸上。\nNotes for tomorrow.'}
    </div>
    <div className="note-font-choices" role="group" aria-label="文字贴字体">
      {options.map(({ value, label }) => <button key={value ?? 'inherit'} type="button" disabled={busy}
        data-inherit={value === null || undefined} aria-pressed={choice === value} onClick={() => { setChoice(value); setMissing(false); }}>
        <span style={value && value !== 'local' ? { fontFamily: fontPresets[value].family } : undefined}>{label}</span>{choice === value && <Icon name="check" size={14} />}
      </button>)}
    </div>
    {choice === 'local' && <label className="note-font-local">本机已安装的字体名称
      <input className="input" value={name} maxLength={128} disabled={busy} placeholder="例如 Baskerville"
        onChange={event => { setName(event.target.value); setMissing(false); }} />
      {missing && <span role="alert">找不到该字体，请核对字体名称。</span>}
    </label>}
  </Dialog>;
}
