import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';

export async function focusCheck(page,control,view,name){
  const dir=path.resolve('docs/plans/assets/review-2026-11-27/database');
  await mkdir(dir,{recursive:true});
  await control.focus();await page.keyboard.press('Shift+Tab');await page.keyboard.press('Tab');
  const metrics=await control.evaluate(async el=>{
    await Promise.allSettled(el.getAnimations().map(animation=>animation.finished));
    const s=getComputedStyle(el),r=el.getBoundingClientRect();
    const spread=Number(s.boxShadow.match(/0px 0px 0px (\d+)px/)?.[1]??0);
    const ring=Math.max(spread,s.outlineStyle==='none'?0:parseFloat(s.outlineWidth)+parseFloat(s.outlineOffset));
    const clips=[];
    for(let node=el.parentElement;node;node=node.parentElement){
      const css=getComputedStyle(node);
      if(![css.overflowX,css.overflowY].some(o=>['hidden','scroll','auto'].includes(o)))continue;
      const b=node.getBoundingClientRect(),x=b.x+node.clientLeft,y=b.y+node.clientTop;
      clips.push({box:node.className,space:Math.min(r.left-x,r.top-y,x+node.clientWidth-r.right,y+node.clientHeight-r.bottom)});
    }
    return {focused:el===document.activeElement,visible:el.matches(':focus-visible'),ring,shadow:s.boxShadow,border:s.borderColor,outline:s.outline,clips};
  });
  assert.ok(metrics.focused && metrics.visible && metrics.ring>0,JSON.stringify(metrics));
  await view.screenshot({path:path.join(dir,'focus-'+name+'.png')});
  await writeFile(path.join(dir,'focus-'+name+'.json'),JSON.stringify(metrics,null,2)+'\n');
  console.log('Keyboard focus '+name,JSON.stringify(metrics));
  assert.ok(metrics.clips.every(({space})=>space>=metrics.ring),JSON.stringify(metrics));
}
