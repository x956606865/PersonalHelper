import { createContext, useContext, useEffect, useState } from 'react';
import type { PrintFinish, WallPalette } from '../../contracts/pinboard';

export const PrintPalette = createContext<WallPalette>(null);
export const finishLabels: Record<PrintFinish,string> = {original:'原色',matte:'暖白哑光',silver:'黑白冲印',risograph:'双色网点'};

function channels(hex:string) {
  return [1,3,5].map(start=>parseInt(hex.slice(start,start+2),16));
}

function dots(x:number,y:number,density:number,period:number) {
  const scale=Math.PI*2/period;
  const screen=(Math.cos(x*scale)+Math.cos(y*scale))*.25+.5;
  return (Math.min(1,Math.max(0,(density-screen)*5+.5))*.76+density*.24);
}

// Bake into the thumbnail so both PNG exporters reproduce the same ink and grain.
function printThumbnail(img:HTMLImageElement, finish:PrintFinish, ink:string, paper:string) {
  const canvas=document.createElement('canvas');
  canvas.width=img.naturalWidth; canvas.height=img.naturalHeight;
  const ctx=canvas.getContext('2d')!;
  ctx.drawImage(img,0,0);
  const pixels=ctx.getImageData(0,0,canvas.width,canvas.height);
  const data=pixels.data;
  const darkInk=channels(ink).map(c=>Math.min(210,c*.74));
  const lightInk=channels(paper).map(c=>Math.min(224,c*.85));
  const sheet=[250,246,232];
  let noise=21;
  for (let y=0,i=0; y<canvas.height; y++) for(let x=0;x<canvas.width;x++,i+=4) {
    const luma=data[i]!*.299+data[i+1]!*.587+data[i+2]!*.114;
    noise=(Math.imul(noise,1664525)+1013904223)>>>0;
    const grain=noise/4294967296-.5;
    if(finish==='risograph') {
      // Two screens at different angles lay a colored midtone under the dark key ink.
      const darkness=1-luma/255;
      const key=dots(x*.94+y*.342,y*.94-x*.342,Math.max(0,(darkness-.23)/.77),6);
      const tint=dots(x*.707-y*.707,y*.707+x*.707,Math.min(1,darkness*1.55),6.7);
      for (let c=0;c<3;c++) {
        const ground=sheet[c]!;
        const underprint=ground+(lightInk[c]!-ground)*tint;
        data[i+c]=underprint*(1-key+key*darkInk[c]!/255)+grain*7;
      }
    } else if(finish==='silver') {
      const silver=16+Math.pow(luma/255,.94)*224+grain*23;
      data[i]=silver+2;data[i+1]=silver+1;data[i+2]=silver;
    } else {
      data[i]=23+data[i]!*.89+grain*6;
      data[i+1]=20+data[i+1]!*.87+grain*6;
      data[i+2]=20+data[i+2]!*.81+grain*6;
    }
  }
  ctx.putImageData(pixels,0,0);
  return canvas.toDataURL();
}

export function PrintPhoto({src,finish='original',alt,palette}: {src:string;finish?:PrintFinish;alt:string;palette?:WallPalette}) {
  const inherited=useContext(PrintPalette), colors=palette===undefined?inherited:palette;
  const ink=finish==='risograph' ? colors?.at(-1) ?? '#456680' : '';
  const paper=finish==='risograph' ? colors?.[0] ?? '#e6bd90' : '';
  const [proof,setProof]=useState<{src:string;url:string;finish:PrintFinish;ink:string;paper:string}>();
  useEffect(()=>{
    if(finish==='original') return;
    let current=true;
    const image=new Image();
    image.onload=()=>{if(current)setProof({src,finish,ink,paper,url:printThumbnail(image,finish,ink,paper)});};
    image.src=src;
    return ()=>{current=false;};
  },[src,finish,ink,paper]);
  const ready=proof?.src===src && proof.finish===finish && proof.ink===ink && proof.paper===paper;
  return <img className="wall-image" draggable={false} alt={alt} data-finish={finish}
    src={ready?proof.url:src}/>;
}
