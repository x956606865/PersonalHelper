/** Snapshot File handles and image markup during the drop event, before Chromium protects the transfer. */
export async function collectDrop(data: DataTransfer, save: (file: File) => Promise<void>,
  image?: (url: string) => Promise<void>) {
  const files = data.items.length ? Array.from(data.items)
    .filter(item => item.kind === 'file' && !item.webkitGetAsEntry?.()?.isDirectory)
    .map(item => item.getAsFile()).filter((file): file is File => !!file) : Array.from(data.files);
  if (!files.length) {
    const template = document.createElement('template');
    template.innerHTML = data.getData('text/html');
    const url = template.content.querySelector('img')?.getAttribute('src') ||
      data.getData('text/uri-list').split(/\r?\n/).find(line => line && !line.startsWith('#'));
    if (!url || !image) throw new Error('请拖入图片或文件');
    await image(url);
    return;
  }
  const failures: string[] = [];
  for (const file of files) {
    try { await save(file); }
    catch (err) { failures.push(file.name + ' · ' + (err instanceof Error ? err.message : '暂存失败')); }
  }
  if (failures.length) throw new Error(failures.join('\n'));
}
