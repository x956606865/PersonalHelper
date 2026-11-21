import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';

export async function verifyTerminalEditor(app, page, profile) {
  await page.getByRole('navigation').getByRole('button', {name:'终端', exact:true}).click();
  const pane = page.locator('.terminal-pane[data-focused=true]:visible');
  const editor = pane.getByRole('textbox', {name:'命令编辑器'});
  const rows = pane.locator('.xterm-rows > div');
  const dock = pane.locator('.terminal-entry-slot');
  const ready = async () => {
    await editor.waitFor();
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === '命令编辑器');
  };
  const send = async cmd => {
    await ready(); await page.keyboard.insertText(cmd); await page.keyboard.press('Enter');
  };
  await ready();
  const shell = await pane.getAttribute('data-session-id');
  const bounds = await pane.boundingBox();
  const dockBottom = async () => { const r = await dock.boundingBox(); return Math.round(r.y + r.height); };
  const bottom = await dockBottom();
  assert.ok(Math.abs(bounds.y + bounds.height - bottom) < 15);
  const project = path.join(profile, 'editor-demo');
  await mkdir(project);
  const compiler = createRequire(import.meta.url).resolve('esbuild/bin/esbuild');
  await writeFile(path.join(project,'package.json'), JSON.stringify({
    name:'editor-demo', version:'1.0.0', scripts:{build: JSON.stringify(compiler) + ' app.ts --bundle --outfile=dist/app.js --analyze'},
  }));
  await writeFile(path.join(project,'app.ts'), "export const message: string = 'Hello';");
  await send('cd ' + JSON.stringify(project));
  await send('npm run build');
  await ready();
  assert.match(await readFile(path.join(project,'dist/app.js'),'utf8'), /Hello|app/);
  await send('ls dist');
  await ready();
  const line1 = "printf '%s\\n' '第一行' > editor-result";
  await page.keyboard.insertText(line1);
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.insertText("printf '%s\\n' '替换我' >> editor-result");
  const replacement = line1 + "\nprintf '%s\\n' '中文 edited' >> editor-result";
  const savedClipboard = await app.evaluateHandle(async ({clipboard, ClipboardItem}) => {
    const items = await clipboard.read();
    return Promise.all(items.map(async item => new ClipboardItem(Object.fromEntries(
      await Promise.all(item.types.map(async type => [type, await item.getType(type)])),
    ))));
  });
  try {
    const line = rows.filter({hasText:/^app\.js\s*$/}).last();
    const glyphs = await line.evaluate(el => {
      const text = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode();
      const r = document.createRange(); r.setStart(text, 0); r.setEnd(text, 1);
      const box = r.getBoundingClientRect();
      return { x: box.left, y: box.top + box.height / 2, width: box.width };
    });
    await page.mouse.move(glyphs.x + 1, glyphs.y);
    await page.mouse.down();
    await page.mouse.move(glyphs.x + glyphs.width * 6, glyphs.y, {steps:6});
    await page.mouse.up();
    await ready();
    await page.keyboard.press('Meta+c');
    assert.equal((await app.evaluate(({clipboard}) => clipboard.readText())).trim(), 'app.js');
    assert.ok((await editor.inputValue()).includes('替换我'));
    await editor.click();
    await page.keyboard.press('Meta+a');
    await app.evaluate(({clipboard}, text) => clipboard.writeText(text), replacement);
    await page.keyboard.press('Meta+v');
    await page.waitForFunction(text => document.activeElement.value === text, replacement);
  } finally {
    await app.evaluate(({clipboard}, items) => items.length ? clipboard.write(items) : clipboard.clear(), savedClipboard);
    await savedClipboard.dispose();
  }
  assert.equal(await editor.inputValue(), replacement);
  assert.equal(await dockBottom(), bottom);
  await assert.rejects(readFile(path.join(project,'editor-result')), {code:'ENOENT'});
  await page.screenshot({path:path.join(profile,'docked-editor.png')});
  await page.keyboard.press('Enter');
  await ready();
  assert.equal(await readFile(path.join(project,'editor-result'),'utf8'), '第一行\n中文 edited\n');

  const long = "/usr/bin/jot -w 'compile-module-%03d' 180";
  await send(long); await ready();
  await page.keyboard.insertText("printf 'saved-%s\\n' draft");
  const grid = await pane.locator('.terminal-surface').boundingBox();
  await page.mouse.move(grid.x + 120, grid.y + grid.height / 2);
  for (let i = 0; i < 4; i++) await page.mouse.wheel(0, -900);
  const sticky = pane.getByRole('button',{name:long,exact:true});
  await sticky.waitFor();
  const firstVisible = await rows.first().innerText();
  await editor.click();
  await page.keyboard.press('End');
  await page.keyboard.insertText('-ok');
  assert.equal(await rows.first().innerText(), firstVisible);
  assert.equal(await dockBottom(), bottom);
  await page.screenshot({path:path.join(profile,'editor-scrollback.png')});
  await sticky.click();
  await rows.filter({hasText:/^compile-module-001\s*$/}).waitFor();
  assert.equal(await editor.inputValue(), "printf 'saved-%s\\n' draft-ok");
  await editor.click();
  await page.keyboard.press('Enter');
  await rows.filter({hasText:/^saved-draft-ok\s*$/}).waitFor();
  await ready();

  await send("read -r response; printf 'reply-%s\\n' \"$response\"");
  await editor.waitFor({state:'detached'});
  await page.keyboard.type('from-pty');
  await page.keyboard.press('Enter');
  await rows.filter({hasText:/^reply-from-pty\s*$/}).waitFor();
  await send('vim -u NONE -n editor-result');
  await editor.waitFor({state:'detached'});
  await rows.filter({hasText:'中文 edited'}).first().waitFor();
  await page.keyboard.type(':q!'); await page.keyboard.press('Enter'); await ready();
  assert.equal(await pane.getAttribute('data-session-id'), shell);
  await send("(sleep 0.4; printf 'background-%s\\n' visible) &");
  await ready();
  await page.keyboard.insertText('retained draft');
  await rows.filter({hasText:/background-visible/}).last().waitFor();
  assert.equal(await editor.inputValue(), 'retained draft');
  console.log('Multiline input used macOS Command+V');
  console.log('Pinned editor passed: multiline draft, stable dock and scroll position, sticky command, foreground input and Vim.', profile);
}
