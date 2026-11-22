import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { waitFor } from './terminal-stream-fixture.mjs';

const run = promisify(execFile);

// Use the rendered glyph positions so the click lands on a continuation row after reflow.
export async function pointInRow(row, column) {
  return row.evaluate((element, offset) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      if (offset < text.length) {
        const range = document.createRange();
        range.setStart(text, offset);
        range.setEnd(text, offset + 1);
        const box = range.getBoundingClientRect();
        return { x: box.x + box.width * .2, y: box.y + box.height / 2 };
      }
      offset -= text.length;
    }
    throw new Error('Terminal cell not found');
  }, column);
}

export async function verifyTerminalLinks(app, page, profile) {
  const expected = '/preview/wrapped-link?project=reiPanel&label=two%20words&tag=one&tag=two&tail=click-here';
  const secure = 'https://localhost/preview';
  const service = path.join(profile, 'preview.cjs');
  const result = path.join(profile, 'requests');
  await writeFile(service, `
    const http = require('node:http'), fs = require('node:fs');
    const server = http.createServer((req, res) => {
      if (req.url === '/favicon.ico') { res.writeHead(204).end(); return; }
      fs.appendFileSync(${JSON.stringify(result)}, JSON.stringify({ url: req.url, agent: req.headers['user-agent'] }) + '\\n');
      console.log('GET ' + req.url);
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }).end('ReiPanel 终端链接验收通过。');
    });
    server.listen(0, '127.0.0.1', () => {
      console.log(${JSON.stringify(secure)});
      console.log('http://127.0.0.1:' + server.address().port + ${JSON.stringify(expected)});
    });`);
  const quote = s => "'" + s.replaceAll("'", "'\\''") + "'";
  await appendFile(path.join(profile, '.zshrc'), 'preview() { ' + quote(process.execPath) + ' ' + quote(service) + '; }\n');
  await page.getByRole('navigation').getByRole('button', { name: '终端', exact: true }).click();
  const pane = page.locator('.terminal-pane[data-focused=true]:visible');
  const rows = pane.locator('.xterm-rows > div');
  await pane.locator('textarea:focus').waitFor();
  await page.keyboard.press('Meta+d');
  await pane.locator('textarea:focus').waitFor();
  const session = await pane.getAttribute('data-session-id');
  await page.keyboard.type("printf 'shell=%s\\n' $$");
  await page.keyboard.press('Enter');
  const shellRow = rows.filter({ hasText: /^shell=\d+\s*$/ });
  await shellRow.waitFor();
  const pid = (await shellRow.innerText()).trim().slice(6);
  await page.keyboard.type('preview');
  await page.keyboard.press('Enter');
  const first = rows.filter({ hasText: /^http:\/\/127\.0\.0\.1:/ });
  await first.waitFor();
  const fragment = rows.filter({ hasText: 'click-here' });
  await fragment.waitFor();
  assert.ok(!(await fragment.textContent()).includes('http://'));
  const continuation = await pointInRow(fragment, 2);
  const origin = (await first.textContent()).match(/^http:\/\/127\.0\.0\.1:\d+/)[0];
  const start = await pointInRow(first, 0), end = await pointInRow(first, origin.length);
  assert.ok(continuation.y > start.y);

  // Copy a substring with a plain drag from inside the link, and check the native pasteboard.
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(end.x, end.y, { steps: 12 });
  await page.mouse.up();
  await page.keyboard.press('Meta+c');
  await waitFor(async () => (await run('/usr/bin/pbpaste')).stdout === origin);
  await page.mouse.click(continuation.x, continuation.y);
  await assert.rejects(readFile(result), { code: 'ENOENT' });

  // Exercise HTTPS recognition up to the OS handoff, without requiring a trusted local TLS certificate.
  await app.evaluate(({ shell }) => {
    const open = shell.openExternal;
    shell.openExternal = async target => {
      globalThis.terminalSmokeUrl = target;
      shell.openExternal = open;
    };
  });
  const securePoint = await pointInRow(rows.filter({ hasText: secure }), 3);
  await page.keyboard.down('Meta');
  await page.mouse.click(securePoint.x, securePoint.y);
  await page.keyboard.up('Meta');
  await waitFor(async () => (await app.evaluate(() => globalThis.terminalSmokeUrl)) === secure);
  await page.keyboard.down('Meta');
  await page.mouse.click(continuation.x, continuation.y);
  await page.keyboard.up('Meta');
  await waitFor(async () => Boolean(await readFile(result, 'utf8').catch(() => '')));
  const req = JSON.parse((await readFile(result, 'utf8')).trim().split('\n')[0]);
  assert.equal(req.url, expected);
  const url = new URL(req.url, 'http://localhost');
  assert.deepEqual([...url.searchParams], [['project','reiPanel'], ['label','two words'], ['tag','one'], ['tag','two'], ['tail','click-here']]);
  // Bring back the window, without clicking or refocusing the pane.
  const win = await app.browserWindow(page);
  await app.evaluate(({ app }) => app.focus({ steal: true }));
  await win.evaluate(w => w.focus());
  await pane.locator('textarea:focus').waitFor();
  assert.equal(await pane.getAttribute('data-session-id'), session);
  await page.keyboard.press('Control+c');
  await rows.filter({ hasText: /^~\s+[%#]\s*$/ }).last().waitFor();
  await page.keyboard.type("printf 'back=%s\\n' $$");
  await page.keyboard.press('Enter');
  await rows.filter({ hasText: new RegExp('^back=' + pid + '\\s*$') }).waitFor();
  await page.mouse.move(start.x, start.y);
  await page.mouse.move(continuation.x, continuation.y);
  await page.screenshot({ path: path.join(profile, 'terminal-web-links.png'), animations: 'disabled' });
  console.log('Wrapped HTTP link passed:', { ...req, pid, profile });
}
