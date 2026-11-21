import assert from 'node:assert/strict';
import path from 'node:path';
import { writeFile } from 'node:fs/promises';

export async function verifyBlockFilter(page, profile) {
  await writeFile(path.join(profile, 'watch-build.zsh'), [
    'for (( cycle = 1; ; cycle++ )); do',
    '  print "INFO starting build $cycle"',
    '  sleep 0.3',
    '  print "ERROR failed build $cycle"',
    '  sleep 0.5',
    'done',
  ].join('\n'));
  await page.getByRole('navigation').getByRole('button', {name:'终端', exact:true}).click();
  const pane = page.locator('.terminal-pane:visible').first();
  const editor = pane.getByRole('textbox', {name:'命令编辑器'});
  const keyword = pane.getByRole('textbox', {name:'过滤输出关键词'});
  const filtered = pane.getByRole('region', {name:'已过滤的输出'});
  const row = text => pane.locator('.xterm-rows > div').filter({hasText:new RegExp('^' + text + '\\s*$')}).first();
  const group = name => pane.getByRole('group', {name, exact:true});
  const run = async cmd => { await editor.fill(cmd); await editor.press('Enter'); };
  await run('cd ' + JSON.stringify(profile));
  await editor.waitFor();
  const previous = 'printf "INFO previous block\\nERROR previous block\\n"';
  await run(previous);
  await group(previous).getByLabel('退出 0', {exact:true}).waitFor();

  // Use the menu on completed output and verify changing the query is reversible.
  await page.keyboard.press('Meta+ArrowUp');
  await page.keyboard.press('Enter');
  await pane.getByRole('menuitem', {name:'过滤输出', exact:true}).click();
  await keyword.fill('absent');
  await filtered.getByText('无匹配行').waitFor();
  await keyword.fill('error');
  assert.equal(await filtered.innerText(), 'ERROR previous block');
  await keyword.press('Escape');
  await row('INFO previous block').waitFor();

  const cmd = 'zsh ./watch-build.zsh';
  await run(cmd);
  await row('ERROR failed build 1').waitFor();
  await page.keyboard.press('Meta+ArrowUp');
  assert.equal(await group(cmd).getAttribute('data-selected'), 'true');
  await page.keyboard.press('Alt+Shift+KeyF');
  await keyword.fill('ERROR');
  await filtered.getByText(/ERROR failed build/).waitFor();
  const current = await filtered.innerText();
  const initial = Number(current.trimEnd().split(' ').at(-1));
  assert.ok(initial >= 1);
  await filtered.getByText(new RegExp('ERROR failed build ' + (initial + 2) + '\\b')).waitFor();
  const lines = (await filtered.innerText()).split('\n');
  assert.ok(lines.every(line => /^ERROR failed build \d+$/.test(line)));
  for (const n of [initial + 1, initial + 2]) assert.ok(lines.includes('ERROR failed build ' + n));
  // Verify the native INFO row is visually covered only inside the selected block.
  const coveringFilter = locator => locator.evaluate(el => {
    const box = el.getBoundingClientRect();
    return !!document.elementFromPoint(box.left + 40, box.top + box.height / 2)?.closest('.block-filter-output');
  });
  assert.equal(await coveringFilter(row('INFO starting build ' + (initial + 1))), true);
  assert.equal(await coveringFilter(row('INFO previous block')), false);
  await page.screenshot({path:path.join(profile, 'block-filter-live.png')});

  await keyword.press('Escape');
  await filtered.waitFor({state:'detached'});
  for (const n of [initial + 1, initial + 2]) await row('INFO starting build ' + n).waitFor();
  await page.keyboard.press('Control+c');
  await group(cmd).getByLabel('退出 130', {exact:true}).waitFor();
  await editor.waitFor();
  assert.ok(await editor.evaluate(el => document.activeElement === el));
  await page.keyboard.type('print filter-shell-ready');
  await page.keyboard.press('Enter');
  await row('filter-shell-ready').waitFor();
  await page.screenshot({path:path.join(profile, 'block-filter-restored.png')});
  // Start the keyword two cells before the right edge and push the row into scrollback.
  const wrapped = 'zsh ./wrapped-log.zsh';
  await writeFile(path.join(profile, 'wrapped-log.zsh'), [
    'printf "%*sERROR wrapped-line\\n" $(( $(tput cols) - 2 )) ""',
    'repeat 120 print "INFO progress"',
  ].join('\n'));
  await run(wrapped);
  await editor.waitFor();
  await page.keyboard.press('Meta+ArrowUp');
  await page.keyboard.press('Alt+Shift+KeyF');
  await keyword.fill('ERROR');
  await filtered.getByText('ERROR wrapped-line', {exact:true}).waitFor();
  assert.equal((await filtered.innerText()).trim(), 'ERROR wrapped-line');
  await keyword.press('Escape');
  console.log('Block filter menu, live shortcut, INFO restoration, interrupt and input passed.', {initial, lines, profile});
}
