// Normalize the provider raster before it can be persisted as a wall sticker.
export async function stickerCutout(source:string):Promise<string> {
  const image = new Image();
  image.src = source;
  await image.decode().catch(() => { throw new Error('生图服务返回的图片无法解码。'); });
  const scale = Math.min(1, 500 / Math.max(image.naturalWidth,image.naturalHeight));
  const canvas = document.createElement('canvas');
  const w = canvas.width = Math.max(1,Math.round(image.naturalWidth * scale));
  const h = canvas.height = Math.max(1,Math.round(image.naturalHeight * scale));
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(image,0,0,w,h);
  const pixels = ctx.getImageData(0,0,w,h);
  const data = pixels.data;
  const edges = [];
  for (let x = 0; x < w; x++) edges.push(x,(h-1)*w+x);
  for (let y = 1; y < h-1; y++) edges.push(y*w,(y+1)*w-1);
  const isMatte = (i:number) => data[i]! > 195 && data[i+2]! > 195 && data[i+1]! < 65;
  if (edges.filter(p => data[p*4+3]! < 16).length < edges.length * 0.95) {
    if (edges.filter(p => isMatte(p*4)).length < edges.length * 0.95)
      throw new Error('这张图的背景不够干净，无法裁成贴纸。可以重新生成。');
    // The generation brief reserves this colour for the backing, including openings such as cup handles.
    for (let i=0; i<data.length; i+=4) if (isMatte(i)) data[i+3] = 0;
    ctx.putImageData(pixels,0,0);
  }
  let left=w, top=h, right=-1, bottom=-1;
  for (let y=0; y<h; y++) for (let x=0; x<w; x++) {
    if (data[(y*w+x)*4+3]! < 16) continue;
    left=Math.min(left,x); right=Math.max(right,x);
    top=Math.min(top,y); bottom=Math.max(bottom,y);
  }
  if (right <= left || bottom <= top) throw new Error('没有找到可裁切的主体，请重新生成。');
  const width=right-left+1, height=bottom-top+1;
  const rim = Math.max(1,Math.round(Math.max(width,height)*0.008)), pad=rim+2;
  const sticker = document.createElement('canvas');
  sticker.width=width+2*pad; sticker.height=height+2*pad;
  const paper = sticker.getContext('2d')!;
  function draw(x:number,y:number) { paper.drawImage(canvas,left,top,width,height,x,y,width,height); }
  for (let angle=0; angle<2*Math.PI; angle+=Math.PI/8) draw(pad+rim*Math.cos(angle),pad+rim*Math.sin(angle));
  paper.globalCompositeOperation='source-in';
  paper.fillStyle='white';
  paper.fillRect(0,0,sticker.width,sticker.height);
  paper.globalCompositeOperation='source-over';
  draw(pad,pad);
  return sticker.toDataURL('image/png');
}
