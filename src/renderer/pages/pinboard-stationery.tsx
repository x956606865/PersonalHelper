import { PrintPhoto, finishLabels } from './pinboard-print';
import type { WallPalette } from '../../contracts/pinboard';
import { PaperLayers, PhotoTrim } from './pinboard-papers';
import { useCallback, useState, type ReactNode } from 'react';
import { type NoteFont, type WallPin, type WallMark, type Stationery, wallMarkSchema } from '../../contracts/pinboard';
import { currentZone, todayIn } from '../lib/time';
import { Dialog, useToast } from '../components/ui';
import { noteFontFamily } from './pinboard-fonts';

export type MarkKind = 'label' | 'stamp';
export function isStamp(style: WallPin['markStyle']) { return style === 'date' || style === 'phrase'; }
const markLabels = { torn: '撕边纸签', embossed: '压字带', date: '日期章', phrase: '短语章' };
const colors = { auto: '原色', cream: '奶油', blue: '雾蓝', sage: '鼠尾草', rose: '蔷薇' };
const patterns = { plain: '素面', ruled: '横线', grid: '方格' };
const edges = {straight:'平边',punched:'活页孔',torn:'手撕边'};
const tapes = { auto: '原样', frost: '雾面', check: '细格纹', stripe: '斜纹' };

export function MarkFace({ mark, font }: { mark: WallMark; font?: NoteFont }) {
  return <span className="mark-face" data-style={mark.style} style={{ fontFamily: font ? noteFontFamily(font) : undefined }}>
    {mark.style === 'date' ? mark.text.replaceAll('-', ' · ') : mark.text}
  </span>;
}

function Choices<T extends string>({ title, labels, selected, change, swatch }: {
  title: string; labels: Record<T, string>; selected: T; change: (value: T) => void; swatch?: (value: T) => ReactNode;
}) {
  return <fieldset className="stationery-choices"><legend>{title}</legend>
    {(Object.keys(labels) as T[]).map(value => <button key={value} type="button" aria-pressed={selected === value}
      className="btn btn-sm btn-secondary" onClick={() => change(value)}>{swatch?.(value)}{labels[value]}</button>)}
  </fieldset>;
}

export function MarkDialog({ kind, initial, font, textFont, photo, close, save }: {
  kind: MarkKind; initial?: WallMark; font: NoteFont; textFont?: NoteFont | null; photo?: boolean; close: () => void; save: (mark: WallMark | null) => Promise<void>;
}) {
  const [style, setStyle] = useState<WallMark['style']>(initial?.style ?? (kind === 'label' ? 'torn' : 'date'));
  const [text, setText] = useState(initial && initial.style !== 'date' ? initial.text : '');
  const [date, setDate] = useState(initial?.style === 'date' ? initial.text : todayIn(currentZone()));
  const [busy, setBusy] = useState(false);
  const onClose = useCallback(() => { if (!busy) close(); }, [busy, close]);
  const toast = useToast();
  const draft = { style, text: style === 'date' ? date : text.trim() };
  const parsed = wallMarkSchema.safeParse(draft);
  const labels = kind === 'label' ? { torn: markLabels.torn, embossed: markLabels.embossed } : { date: markLabels.date, phrase: markLabels.phrase };
  async function apply(mark: WallMark | null) {
    setBusy(true);
    try { await save(mark); close(); } catch { toast('error', '保存失败，请重试'); setBusy(false); }
  }
  return <Dialog title={photo ? '照片印章' : kind === 'label' ? '题签纸条' : '手账印章'} onClose={onClose} footer={<>
    {photo && initial && <button disabled={busy} className="btn btn-ghost stamp-remove" onClick={() => void apply(null)}>移除印章</button>}
    <button disabled={busy} className="btn btn-secondary" onClick={close}>取消</button>
    <button disabled={busy || !parsed.success} className="btn btn-primary" onClick={() => parsed.success && void apply(parsed.data)}>{initial ? '保存' : photo ? '盖章' : '钉上'}</button>
  </>}>
    <div className="mark-preview"><MarkFace mark={{ style, text: draft.text || (kind === 'label' ? '题签纸条' : markLabels[style]) }}
      font={kind === 'label' ? textFont ?? (style === 'torn' ? font : undefined) : undefined} /></div>
    <div className="stationery-choices" role="group" aria-label="样式">{Object.entries(labels).map(([value, label]) =>
      <button key={value} className="btn btn-sm btn-secondary" aria-pressed={value === style} onClick={() => setStyle(value as WallMark['style'])}>{label}</button>)}</div>
    {style === 'date' ? <label className="mark-field">日期<input className="input" type="date" value={date} onChange={e => setDate(e.target.value)} /></label>
      : <label className="mark-field">{kind === 'label' ? '题签文字' : '印章文字'}<input className="input" maxLength={48} value={text}
        placeholder={kind === 'label' ? '周末取景' : '已归档'} onChange={e => setText(e.target.value)} /></label>}
  </Dialog>;
}

export function StationeryDialog({ palette, pin, defaultFont, close, save }: {
  palette:WallPalette; pin: WallPin; defaultFont: NoteFont; close: () => void; save: (style: Stationery) => Promise<void>;
}) {
  const [style, setStyle] = useState(pin.stationery);
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const onClose = useCallback(() => { if (!busy) close(); }, [busy, close]);
  async function apply() {
    setBusy(true);
    try { await save(style); close(); } catch { toast('error', '外观保存失败，请重试'); setBusy(false); }
  }
  return <Dialog title={pin.preview ? '照片印刷与胶带' : '纸张与胶带'} onClose={onClose} footer={<>
    <button disabled={busy} className="btn btn-secondary" onClick={close}>取消</button>
    <button disabled={busy} className="btn btn-primary" onClick={apply}>应用</button>
  </>}>
    <div className="stationery-preview">
      <div className={'wall-note tint-' + (pin.id % 3) + (pin.preview ? ' wall-photo' : '')}
        style={{'--picked-paper': style.paperColor, '--picked-tape': style.tapeColor} as import('react').CSSProperties}
        data-sheet={!pin.preview && (style.stacked || (style.edge && style.edge!=='straight')) || undefined}
        data-custom-paper={style.paperColor ? true : undefined} data-custom-tape={style.tapeColor ? true : undefined} data-photo-style={pin.preview ? pin.photoStyle : undefined} data-paper={style.color} data-pattern={style.pattern} data-tape={style.tape}>
        {pin.preview ? <PhotoTrim style={pin.photoStyle}/> : <PaperLayers style={style}/>}
        <i className="wall-tape" aria-hidden />
        {pin.preview ? <PrintPhoto src={pin.preview} palette={palette} finish={style.finish} alt="印刷预览"/> :
          <p className="wall-text" style={{ fontFamily: noteFontFamily(pin.textFont ?? defaultFont) }}>{pin.text}</p>}
      </div>
    </div>
    {!pin.preview && <><Choices title="纸色" labels={colors} selected={style.color} change={color => setStyle({ ...style, color, paperColor: undefined })}
      swatch={value => <i className={'paper-swatch tint-' + (pin.id % 3)} data-paper={value} />} />
      {!pin.markStyle && <><Choices title="纸边" labels={edges} selected={style.edge ?? 'straight'} change={edge=>setStyle({...style,edge})}/>
        <label className="paper-stack-toggle"><input type="checkbox" checked={!!style.stacked} onChange={e=>setStyle({...style,stacked:e.target.checked})}/>叠一层衬纸</label></>}
      <Choices title="底纹" labels={patterns} selected={style.pattern} change={pattern => setStyle({ ...style, pattern })} /></>}
    {pin.preview && <Choices title="印刷质感" labels={finishLabels} selected={style.finish ?? 'original'} change={finish=>setStyle({...style,finish})}/>}
    <Choices title="胶带" labels={tapes} selected={style.tape} change={tape => setStyle({ ...style, tape, tapeColor: undefined })} />
  </Dialog>;
}
