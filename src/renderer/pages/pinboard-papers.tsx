import type { PhotoStyle, Stationery } from '../../contracts/pinboard';

export function PhotoTrim({style}: {style:PhotoStyle|'sticker'}) {
  if (style==='corners') return <i aria-hidden className="photo-corners"><i/><i/><i/><i/></i>;
  if (style==='sketch') return <svg aria-hidden className="photo-sketch" viewBox="0 0 100 100" preserveAspectRatio="none">
    <path d="M2 2.2 Q23 1.3 51 2.1 T97.6 1.7 Q98.7 21 97.9 48 T98.2 97.5 Q72 98.3 48 97.7 T1.9 98 Q1.2 79 2.1 57 T2 2.2Z"
      fill="none" stroke="#524d46" strokeWidth="1.75" vectorEffect="non-scaling-stroke"/>
    <path d="M1.1 23 Q1.8 13 1.1 1.2 Q18 .5 35 1.2 T67 1.1 M99 61 Q98.5 82 99.1 98.9 Q80 98.1 60 99.1 M1.1 95 L8.1 98.8"
      fill="none" stroke="#80786c" strokeWidth=".75" vectorEffect="non-scaling-stroke"/>
  </svg>;
  return null;
}

export function PaperLayers({style}: {style:Stationery}) {
  if ((!style.edge || style.edge==='straight') && !style.stacked) return null;
  return <>{style.stacked && <i className="wall-sheet-back" aria-hidden/>}
    <i className="wall-sheet-front" data-edge={style.edge} data-pattern={style.pattern} aria-hidden/></>;
}
