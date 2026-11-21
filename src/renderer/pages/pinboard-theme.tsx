import { useEffect, useRef, useState, type CSSProperties } from 'react';
import type { WallPalette, WallPin } from '../../contracts/pinboard';
import { photoColors } from './pinboard-photo-tools';
import { useToast } from '../components/ui';

const presets = [
  {name:'海盐', colors:['#9bb9bc','#e4cda4','#c1816a']},
  {name:'花笺', colors:['#d8acb4','#b3bd9d','#af7185']},
  {name:'林间', colors:['#a8b59b','#ddbe88','#67837b']},
];

// Prefer lighter, more colorful samples for the wall. Deep shadows still contribute accents.
function paperScore(hex: string) {
  const channels = [1,3,5].map(i => parseInt(hex.slice(i,i+2),16));
  return Math.max(...channels) - Math.min(...channels) + .4 * (channels[0]! + channels[1]! + channels[2]!) / 3;
}

export function paletteStyle(colors:WallPalette):CSSProperties {
  if (!colors?.length) return {};
  return {'--wall-ground':colors[0], '--wall-paper-a':colors[0], '--wall-paper-b':colors[1] ?? colors[0],
    '--wall-paper-c':colors[2] ?? colors[0], '--wall-accent':colors[3] ?? colors[2] ?? colors[0]} as CSSProperties;
}

export function ThemePicker({pins,value,preview,apply,close}: {pins:WallPin[];value:WallPalette;preview:(p:WallPalette)=>void;apply:()=>Promise<void>;close:()=>void}) {
  const photos=pins.filter(p=>p.preview && p.photoStyle!=='sticker' && !p.filmSourceOnly);
  const [source,setSource]=useState<number>();
  const [reading,setReading]=useState(false), [saving,setSaving]=useState(false);
  const sequence=useRef(0);
  const toast=useToast();
  useEffect(()=>()=>{sequence.current++;},[]);
  useEffect(()=>{
    const key=(e:KeyboardEvent)=>{if(e.key==='Escape' && !saving) close();};
    window.addEventListener('keydown',key);return ()=>window.removeEventListener('keydown',key);
  },[close,saving]);
  function choose(colors:WallPalette) { sequence.current++; setReading(false);setSource(undefined);preview(colors); }
  async function sample(pin:WallPin) {
    const n=++sequence.current;
    setSource(pin.id);setReading(true);
    try {
      const img=new Image();img.src=pin.preview!;await img.decode();const colors=photoColors(img);
      if (n!==sequence.current) return;
      if (!colors.length) throw new Error();
      preview(colors.sort((a,b) => paperScore(b)-paperScore(a)));
    } catch {if(n===sequence.current){setSource(undefined);toast('error','这张照片无法取色');}}
    finally {if(n===sequence.current)setReading(false);}
  }
  return <aside inert={saving} className="wall-theme-picker" role="dialog" aria-label="整墙配色" onPointerDown={e=>e.stopPropagation()} onContextMenu={e=>e.stopPropagation()}>
    <strong>整墙配色</strong>
    <div className="theme-presets">
      <button type="button" aria-pressed={!value} onClick={()=>choose(null)}>原色</button>
      {presets.map(p=><button key={p.name} type="button" aria-pressed={String(value)===String(p.colors)} onClick={()=>choose(p.colors)}>
        <i style={{background:`linear-gradient(90deg,${p.colors[0]} 34%,${p.colors[1]} 34% 67%,${p.colors[2]} 67%)`}}/>{p.name}</button>)}
    </div>
    {!!photos.length && <><span>从照片取色</span><div className="theme-photos">{photos.map((p,i)=>
      <button key={p.id} type="button" title={p.fileName ?? '照片 '+(i+1)} aria-label={'从'+(p.fileName ?? '照片 '+(i+1))+'取色'}
        aria-pressed={source===p.id} onClick={()=>void sample(p)}><img src={p.preview!} alt=""/></button>)}</div></>}
    {value && <div className="theme-strip" aria-label="当前配色">{value.map((c,i)=><i key={i} style={{backgroundColor:c}}/>)}</div>}
    <footer><button type="button" className="btn btn-secondary" disabled={saving} onClick={close}>取消</button>
      <button type="button" className="btn btn-primary" disabled={reading || saving} onClick={async()=>{setSaving(true);try{await apply();}catch{toast('error','配色保存失败');setSaving(false);}}}>应用配色</button></footer>
  </aside>;
}
