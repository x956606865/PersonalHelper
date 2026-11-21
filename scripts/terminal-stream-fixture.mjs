export const waitFor = async check => {
  const end = Date.now() + 8000;
  while (!await check()) {
    if (Date.now() >= end) throw new Error('Timed out waiting for ' + check);
    await new Promise(resolve => setTimeout(resolve, 100));
  }
};

export const alive = pid => {
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code === 'ESRCH') return false; throw error; }
};

export function streamingTerminal(page) {
  const nav = page.getByRole('navigation', { name: '主导航' });
  const terminal = nav.getByRole('button', { name: '终端', exact: true });
  const pane = page.locator('.terminal-pane[data-focused=true]:visible');
  const rows = pane.locator('.xterm-rows > div');
  const send = async text => {
    await pane.locator('textarea:focus').waitFor();
    await page.keyboard.type(text);
    await page.keyboard.press('Enter');
  };
  const tick = async () => {
    const row = rows.filter({ hasText: /^tick-\d+-\d+\s*$/ }).last();
    await row.waitFor();
    return (await row.textContent()).trim().split('-').slice(1).map(Number);
  };
  const startJob = async () => {
    await terminal.click();
    await send(" printf 'shell-%d\\n' $$");
    const shellRow = rows.filter({ hasText: /^shell-\d+\s*$/ });
    await shellRow.waitFor();
    const shell = Number((await shellRow.textContent()).trim().slice(6));
    await send(" /usr/bin/perl -MIO::Select -e '$|=1; $s=IO::Select->new(\\*STDIN); while (1) { printf \"tick-%d-%d\\n\", $$, ++$n; if ($s->can_read(0.3)) { chomp($line=<STDIN>); print \"ack-$$-$line\\n\"; } }'");
    const [job] = await tick();
    return { shell, job, session: await pane.getAttribute('data-session-id') };
  };
  return { pane, rows, send, tick, startJob };
}
