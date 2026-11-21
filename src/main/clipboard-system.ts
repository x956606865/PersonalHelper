import { clipboard, ClipboardItem, nativeImage } from 'electron';
import { clipBytes } from '../contracts/shared-clipboard';
import type { Clip } from './clipboard-store';

export interface ClipSystem {
  read(): Promise<Clip | null>;
  write(clip: Clip): Promise<void>;
  preview(clip: Clip): string;
}

function imageFrom(bytes: Buffer) {
  // Check dimensions before asking Chromium to allocate a decoded bitmap.
  if (bytes.length < 33 || bytes.readUInt32BE(0) !== 0x89504e47 || bytes.readUInt32BE(4) !== 0x0d0a1a0a ||
      bytes.toString('ascii',12,16) !== 'IHDR' || bytes.readUInt32BE(16) * bytes.readUInt32BE(20) > 64 * 1024 ** 2)
    throw new Error('图片无效或像素尺寸过大');
  const image = nativeImage.createFromBuffer(bytes);
  if (image.isEmpty()) throw new Error('无法读取图片');
  return image;
}

export const systemClipboard: ClipSystem = {
  async read() {
    const items = await clipboard.read();
    for (const item of items) {
      const format = (['image/png','image/jpeg'] as const).find(type => item.types.includes(type));
      if (!format) continue;
      const blob = await item.getType(format);
      if (blob.size > clipBytes.png) throw new Error('图片超过 16 MiB');
      let bytes: Buffer = Buffer.from(await blob.arrayBuffer());
      if (format !== 'image/png') {
        const image = nativeImage.createFromBuffer(bytes);
        if (image.isEmpty()) throw new Error('无法读取图片');
        bytes = image.toPNG();
      }
      if (bytes.length > clipBytes.png) throw new Error('图片超过 16 MiB');
      return {kind:'png',bytes};
    }
    const text = items.find(item => item.types.includes('text/plain'));
    if (!text) return null;
    const blob = await text.getType('text/plain');
    if (blob.size > clipBytes.text) throw new Error('文字超过 1 MiB');
    return blob.size ? {kind:'text',bytes:Buffer.from(await blob.arrayBuffer())} : null;
  },
  async write({kind, bytes}) {
    if (kind === 'text') await clipboard.writeText(bytes.toString('utf8'));
    else await clipboard.write([new ClipboardItem({'image/png':new Blob([Uint8Array.from(bytes)],{type:'image/png'})})]);
  },
  preview({kind, bytes}) {
    if (kind === 'text') return bytes.toString('utf8',0,2048);
    const image = imageFrom(bytes), {width,height} = image.getSize();
    return Math.max(width,height) > 144 ? image.resize(width > height ? {width:144} : {height:144}).toDataURL() : image.toDataURL();
  },
};
