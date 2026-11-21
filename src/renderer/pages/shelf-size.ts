import { ATTACHMENT_MAX_BYTES } from '../../contracts/attachment-limit';

export function shelfSize(bytes: number) {
  if (bytes < 1024) return bytes + ' B';
  const scale = bytes >= 1024 ** 3 ? 3 : bytes >= 1024 ** 2 ? 2 : 1;
  const unit = ['', 'KiB', 'MiB', 'GiB'][scale];
  return (bytes / 1024 ** scale).toLocaleString('zh-CN', {maximumFractionDigits:1}) + ' ' + unit;
}

export function shelfDescription(bytes: number) {
  return shelfSize(bytes) + (bytes > ATTACHMENT_MAX_BYTES ? ' · 原文件引用' : '');
}
