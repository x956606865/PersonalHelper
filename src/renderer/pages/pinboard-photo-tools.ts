import type { PinPosition } from '../../contracts/pinboard';

export function cutPhoto(image: HTMLImageElement, points: PinPosition[], border: number) {
  const xs = points.map(p => p.x * image.naturalWidth);
  const ys = points.map(p => p.y * image.naturalHeight);
  const left = Math.min(...xs), top = Math.min(...ys);
  const width = Math.max(...xs) - left, height = Math.max(...ys) - top;
  if (width < 2 || height < 2) throw new Error('圈选范围太小');
  const scale = Math.min(1, (510 - border * 2) / Math.max(width, height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(width * scale) + border * 2 + 2;
  canvas.height = Math.ceil(height * scale) + border * 2 + 2;
  const ctx = canvas.getContext('2d')!;
  ctx.translate(border + 1 - left * scale, border + 1 - top * scale);
  ctx.scale(scale, scale);
  ctx.beginPath();
  points.forEach((_, i) => i ? ctx.lineTo(xs[i]!, ys[i]!) : ctx.moveTo(xs[i]!, ys[i]!));
  ctx.closePath();
  if (border) {
    ctx.strokeStyle = 'white';
    ctx.lineWidth = 2 * border / scale;
    ctx.lineJoin = 'round';
    ctx.stroke();
  }
  ctx.clip();
  ctx.drawImage(image, 0, 0);
  return canvas.toDataURL('image/png');
}

export function photoColors(image: HTMLImageElement) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 80;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(image, 0, 0, 80, 80);
  const data = ctx.getImageData(0, 0, 80, 80).data;
  const bins = new Map<number, { count: number; r: number; g: number; b: number }>();
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3]! < 128) continue;
    const r = data[i]!, g = data[i + 1]!, b = data[i + 2]!;
    const key = (r >> 5) * 64 + (g >> 5) * 8 + (b >> 5);
    const bin = bins.get(key) ?? { count: 0, r: 0, g: 0, b: 0 };
    bin.count++; bin.r += r; bin.g += g; bin.b += b;
    bins.set(key, bin);
  }
  const candidates = Array.from(bins.values()).sort((a,b) => b.count - a.count)
    .map(bin => [bin.r, bin.g, bin.b].map(channel => Math.round(channel / bin.count)));
  const selected: number[][] = [];
  for (const threshold of [60, 30, 1]) {
    for (const color of candidates) {
      if (selected.length === 5) break;
      if (selected.every(other => Math.hypot(...color.map((v,i) => v - other[i]!)) >= threshold)) selected.push(color);
    }
  }
  return selected.map(rgb => '#' + rgb.map(v => v.toString(16).padStart(2,'0')).join(''));
}
