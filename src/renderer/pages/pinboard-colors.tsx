import { useState } from 'react';
import type { WallPalette } from '../../contracts/pinboard';

const palettes = {
  '山野手记': ['#384b47','#627763','#8fa18b','#a9c2b0','#dfc786','#bb8659','#805d50','#eee5d0'],
  '海边散步': ['#29445c','#567d97','#87adbb','#add1cd','#d4decb','#f0cea8','#cc866e','#746472'],
  '花店日记': ['#534459','#88657d','#b98299','#deb0b4','#e6c8aa','#a7b18a','#718a78','#eee3d8'],
  '旧书咖啡': ['#423a38','#705246','#a17359','#c49773','#d5bc91','#8b9790','#65798a','#ede2c9'],
};

export function SceneColors({ color, choose, wall }: { color: string; choose: (color: string) => void; wall?: WallPalette }) {
  const choices: Record<string,string[]> = wall?.length ? {'当前墙面': wall, ...palettes} : palettes;
  const [scene, setScene] = useState(wall?.length ? '当前墙面' : '山野手记');
  const active = choices[scene] ? scene : '山野手记';
  return <div className="scene-colors">
    <select aria-label="场景色卡" value={active} onChange={e => setScene(e.target.value)}>
      {Object.keys(choices).map(name => <option key={name}>{name}</option>)}
    </select>
    <div className="scene-chips" role="group" aria-label={active + '色样'}>
      {choices[active]!.map((c,i) => <button type="button" key={i} aria-label={'选用 '+c} title={c} aria-pressed={color === c}
        style={{backgroundColor:c}} onClick={() => choose(c)}/>)}
    </div>
    <input type="color" aria-label="自定义颜色" value={color} onChange={e => choose(e.target.value)}/>
  </div>;
}
