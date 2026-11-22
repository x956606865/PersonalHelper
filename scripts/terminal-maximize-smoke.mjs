import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { waitFor } from './terminal-stream-fixture.mjs';

export async function verifyPaneMaximize(page, profile) {
  const script = path.join(profile, 'counter.pl');
  await writeFile(script, [
    'use IO::Handle;',
    'STDOUT->autoflush(1);',
    'open my $log, ">", "$0.log" or die $!;',
    '$log->autoflush(1);',
    'while (1) {',
    '  my $line = sprintf("PID %d | tick %d\\n", $$, ++$n);',
    '  print $line; print {$log} $line;',
    '  select undef, undef, undef, 0.3;',
    '}',
  ].join('\n'));
  const tick = async () => {
    const data = await readFile(script + '.log', 'utf8');
    const match = [...data.matchAll(/^PID (\d+) \| tick (\d+)\n/gm)].at(-1);
    return {pid:Number(match[1]), count:Number(match[2])};
  };
  await page.getByRole('navigation').getByRole('button', {name:'终端',exact:true}).click();
  const workspace = page.getByRole('tabpanel');
  const panes = workspace.getByRole('region', {name:/窗格 \d$/});
  const left = workspace.getByRole('region', {name:'终端 1 窗格 1',exact:true});
  const right = workspace.getByRole('region', {name:'终端 1 窗格 2',exact:true});
  const leftEditor = left.getByRole('textbox', {name:'命令编辑器'});
  const rightEditor = right.getByRole('textbox', {name:'命令编辑器'});
  await leftEditor.fill('perl "$ZDOTDIR/counter.pl"');
  await leftEditor.press('Enter');
  await left.locator('.xterm-rows').filter({hasText:/PID \d+ \| tick 1/}).waitFor();
  await page.keyboard.press('Meta+d');
  await rightEditor.waitFor();
  const divider = workspace.getByRole('separator', {name:'调整窗格宽度'});
  for (let i = 0; i < 3; i++) await divider.press('ArrowRight');
  assert.equal(await divider.getAttribute('aria-valuenow'), '65');
  const beforeDivider = await divider.boundingBox();
  const beforeRight = await right.boundingBox();
  await rightEditor.fill('print "right tty: $TTY"');
  await rightEditor.press('Enter');
  const ttyLine = right.locator('.xterm-rows > div').filter({hasText:/^right tty: \/dev\/ttys\d+/});
  await ttyLine.waitFor();
  const tty = (await ttyLine.innerText()).trim().split(' ').at(-1);
  const columns = () => Number(execFileSync('/bin/stty', ['-f',tty,'size'], {encoding:'utf8'}).trim().split(/\s+/)[1]);

  const draft = "print -r -- '右侧'";
  await rightEditor.fill(draft);
  await page.keyboard.press('ArrowLeft');
  const checkDraft = async expected => {
    assert.deepEqual(await rightEditor.evaluate(el => [el.value, el.selectionStart, el.selectionEnd, el === document.activeElement]),
      [expected, expected.length - 1, expected.length - 1, true]);
  };
  await checkDraft(draft);
  const before = await tick();
  await page.screenshot({path:path.join(profile, 'pane-maximize-before.png')});
  // The first command mounts block controls and changes the space available to the PTY.
  await waitFor(async () => (await tick()).count > before.count);
  const beforeColumns = columns();
  const shortcut = 'Meta+Shift+Enter';
  await page.keyboard.press(shortcut);
  await left.waitFor({state:'hidden'});
  assert.equal(await panes.count(), 1);
  assert.equal(await divider.count(), 0);
  assert.deepEqual(await right.boundingBox(), await workspace.boundingBox());
  await waitFor(() => columns() > beforeColumns);
  const maxColumns = columns();
  await checkDraft(draft);
  await page.keyboard.insertText('草稿');
  await checkDraft("print -r -- '右侧草稿'");
  const firstHidden = await tick();
  await waitFor(async () => (await tick()).count >= firstHidden.count + 3);
  const lastHidden = await tick();
  assert.equal(firstHidden.pid, before.pid);
  assert.equal(lastHidden.pid, before.pid);
  await page.screenshot({path:path.join(profile, 'pane-maximized.png')});
  await page.keyboard.press(shortcut);
  await left.waitFor();
  assert.equal(await panes.count(), 2);
  assert.equal(await divider.getAttribute('aria-valuenow'), '65');
  assert.deepEqual(await divider.boundingBox(), beforeDivider);
  assert.deepEqual(await right.boundingBox(), beforeRight);
  await waitFor(() => columns() === beforeColumns);
  await checkDraft("print -r -- '右侧草稿'");
  await page.keyboard.insertText('完成');
  await page.keyboard.press('Enter');
  await right.locator('.xterm-rows > div').filter({hasText:/^右侧草稿完成\s*$/}).waitFor();
  const after = await tick();
  assert.equal(after.pid, before.pid);
  await left.locator('.xterm-rows > div').filter({hasText:'PID ' + after.pid + ' | tick ' + after.count}).waitFor();
  assert.ok(await rightEditor.evaluate(el => el === document.activeElement));
  await page.screenshot({path:path.join(profile, 'pane-maximize-restored.png')});
  await page.keyboard.press('Meta+Alt+ArrowLeft');
  await page.keyboard.press('Control+c');
  await leftEditor.waitFor();
  console.log('Pane maximization passed.', {before,firstHidden,lastHidden,after,beforeDivider,beforeColumns,maxColumns,profile});
}
