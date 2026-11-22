import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { chromium } from 'playwright-core';
import { pointInRow } from './terminal-links-smoke.mjs';
import { waitFor } from './terminal-stream-fixture.mjs';

const run = promisify(execFile);

export async function verifyDiagnosticLinks(app, page, profile, portable) {
  const file = 'src/app.ts';
  const json = 'src/app.json';
  const a = path.join(profile, 'repo-A'), b = path.join(profile, 'repo-B');
  for (const dir of [a, b]) {
    await mkdir(path.join(dir, 'src'), {recursive:true});
    await run('/usr/bin/git',['init','--quiet',dir]);
    await writeFile(path.join(dir,'tsconfig.json'), JSON.stringify({compilerOptions:{noEmit:true,types:[],skipLibCheck:true},files:[file]}));
    await writeFile(path.join(dir,json),['{','  "repo": "' + path.basename(dir) + '",','  "values": [',dir === a ? "        'wrong'" : '        "ok"', '  ]','}'].join('\n'));
    await writeFile(path.join(dir,'src/index.ts'),'import app from "./app.json";\n');
    await writeFile(path.join(dir,'json-errors.json'),JSON.stringify({extends:'./tsconfig.json',compilerOptions:{resolveJsonModule:true},files:['src/index.ts']}));
    await writeFile(path.join(dir, file), [
      '// ' + path.basename(dir), '', 'export function build() {',
      dir === a ? '  const answer: number = "repo-A";' : '  const answer: number = 42;',
      '  return answer;', '}', '',
    ].join('\n'));
  }
  const handlerFor = async file => app.evaluate(async ({app},url) => {
    const {path,name} = await app.getApplicationInfoForProtocol(url);
    return {path,name};
  },pathToFileURL(path.join(a,file)).href);
  const tsHandler = await handlerFor(file), jsonHandler = await handlerFor(json);
  const hasGoto = name => ['Visual Studio Code','Cursor'].includes(name);
  const positionFile = hasGoto(tsHandler.name) ? file : json;
  const handler = positionFile === file ? tsHandler : jsonHandler;
  assert.ok(hasGoto(handler.name), 'Exact-caret smoke requires .ts or .json associated with VS Code or Cursor');
  const data = path.join(portable,'user-data');
  await mkdir(path.join(data,'User'),{recursive:true});
  await writeFile(path.join(data,'User','settings.json'),JSON.stringify({
    'workbench.startupEditor':'none', 'workbench.tips.enabled':false, 'workbench.colorTheme':'Default Light Modern',
    'editor.fontSize':18, 'window.title':'${activeEditorLong}', 'update.mode':'none',
  }));
  const editorProcess = spawn(path.join(handler.path,'Contents/MacOS',handler.name === 'Cursor' ? 'Cursor' : 'Electron'), [
    '--remote-debugging-port=0','--disable-extensions','--disable-workspace-trust','--skip-welcome',
    '--user-data-dir=' + data, a,
  ], {env:{...process.env,VSCODE_PORTABLE:portable}, stdio:['ignore','ignore','pipe']});
  let editorErrors = '';
  editorProcess.stderr.on('data', chunk => { editorErrors = (editorErrors + chunk).slice(-1800); });
  let browser;
  try {
    const portFile = path.join(data,'DevToolsActivePort');
    await waitFor(async () => !!(await readFile(portFile,'utf8').catch(() => '')));
    const port = (await readFile(portFile,'utf8')).split('\n')[0];
    browser = await chromium.connectOverCDP('http://127.0.0.1:' + port);
    const win = await app.browserWindow(page);
    const bringBack = async () => {
      await app.evaluate(({app}) => app.focus({steal:true}));
      await win.evaluate(w => w.focus());
    };
    await bringBack();
    await page.getByRole('navigation').getByRole('button',{name:'终端',exact:true}).click();
    const pane = page.locator('.terminal-pane[data-focused=true]:visible');
    const session = await pane.getAttribute('data-session-id');
    const draft = pane.getByRole('textbox',{name:'命令编辑器'});
    const rows = pane.locator('.xterm-rows > div');
    const execute = async (command, code = 0) => {
      await draft.fill(command);
      await draft.press('Enter');
      await pane.getByRole('group',{name:command,exact:true}).getByLabel('退出 ' + code).waitFor();
    };
    // Use the real TypeScript compiler with its human-readable file:line:column output.
    await writeFile(path.join(profile,'.build-ts'),[
      '#!/bin/sh',
      'exec "' + process.execPath + '" "' + path.resolve('node_modules/typescript/bin/tsc') + '" --pretty "${1:-true}" -p "${2:-.}"',
    ].join('\n'));
    await execute('cd "' + a + '"');
    await execute('sh ../.build-ts',1);
    await execute('cd ../repo-B');
    if (positionFile !== file) {
      // Observe the real Launch Services handoff without substituting a target or changing associations.
      await app.evaluate(({shell}) => {
        const open = shell.openPath;
        shell.openPath = async file => {
          const error = await open(file);
          globalThis.openedDiagnostic = {file,error};
          shell.openPath = open;
          return error;
        };
      });
      const row = rows.filter({hasText:'src/app.ts:4:9'});
      const click = await pointInRow(row,(await row.textContent()).indexOf('src/app.ts') + 2);
      await page.keyboard.down('Meta');
      await page.mouse.click(click.x,click.y);
      await page.keyboard.up('Meta');
      await waitFor(async () => !!(await app.evaluate(() => globalThis.openedDiagnostic)));
      assert.deepEqual(await app.evaluate(() => globalThis.openedDiagnostic),{file:path.join(a,file),error:''});
      const frontApp = () => run('/usr/bin/osascript',['-l','JavaScript','-e','ObjC.import("AppKit"); $.NSWorkspace.sharedWorkspace.frontmostApplication.bundleURL.path.js']);
      await waitFor(async () => (await frontApp()).stdout.trim() === tsHandler.path);
      console.log(tsHandler.name,'opened the TypeScript diagnostic from repo-A');
      await bringBack();
      await execute('cd ../repo-A');
      await execute('sh ../.build-ts true json-errors.json',1);
      await execute('cd "../repo-B"');
    }
    await draft.fill("print -r -- 'draft");
    const token = positionFile + ':4:9';
    const diagnostic = rows.filter({hasText:token});
    await diagnostic.waitFor();
    const offset = (await diagnostic.textContent()).indexOf(token);
    const start = await pointInRow(diagnostic,offset), end = await pointInRow(diagnostic,offset + token.length);
    await page.mouse.move(start.x,start.y);
    await page.mouse.down();
    await page.mouse.move(end.x,end.y,{steps:12});
    await page.mouse.up();
    await page.keyboard.press('Meta+c');
    await waitFor(async () => (await run('/usr/bin/pbpaste')).stdout === token);
    const point = await pointInRow(diagnostic,offset + 2);
    await page.mouse.click(point.x,point.y); // clear selection; plain click must not open the file
    const workbench = () => browser.contexts()[0].pages().find(p => p.url().includes('workbench.html'));
    await waitFor(() => !!workbench());
    const code = workbench();
    await code.locator('.monaco-workbench').waitFor();
    assert.ok(!(await code.title()).includes('app.ts'));
    await page.keyboard.down('Meta');
    await page.mouse.move(point.x,point.y);
    await page.screenshot({path:path.join(profile,'diagnostic-terminal.png')});
    await page.mouse.click(point.x,point.y);
    await page.keyboard.up('Meta');
    await code.waitForFunction(file => document.title.includes('/repo-A/' + file),positionFile,{timeout:20000});
    const selection = code.locator('[id="status.editor.selection"]');
    await selection.filter({hasText:/Ln 4, Col 9/}).waitFor();
    assert.ok((await code.locator('.view-lines').allTextContents()).some(t => t.includes('repo-A')));
    console.log('Opened',await code.title(),await selection.innerText());
    await code.screenshot({path:path.join(profile,'diagnostic-editor.png')});
    await bringBack();
    assert.equal(await pane.getAttribute('data-session-id'),session);
    await page.keyboard.type("-ok'");
    assert.equal(await draft.inputValue(),"print -r -- 'draft-ok'");
    await page.keyboard.press('Enter');
    await rows.filter({hasText:/^draft-ok\s*$/}).waitFor();
    console.log('Copied',token,'and continued draft in',await realpath(b),profile);

    // A real plain-format TS diagnostic wraps in the middle of this file name.
    const wideFile = 'src/测试 目录/' + 'component-'.repeat(15) + 'wrap' + path.extname(positionFile);
    await mkdir(path.dirname(path.join(b,wideFile)),{recursive:true});
    let wideSource = wideFile;
    if (positionFile === json) {
      await writeFile(path.join(b,wideFile), "[\n      'wrong'\n]\n");
      wideSource = 'src/wide.ts';
      await writeFile(path.join(b,wideSource),'import data from ' + JSON.stringify('./' + wideFile.slice(4)) + ';');
    } else await writeFile(path.join(b,wideFile),'// wrapped file\nconst value: number = "bad";\n');
    await writeFile(path.join(b,'wide.json'),JSON.stringify({extends:'./tsconfig.json',compilerOptions:{resolveJsonModule:true},files:[wideSource]}));
    await execute('sh ../.build-ts false wide.json',1);
    const continuation = rows.filter({hasText:'wrap' + path.extname(positionFile) + '(2,7)'});
    assert.ok(!(await continuation.innerText()).includes('src/'));
    const wrappedPoint = await pointInRow(continuation,(await continuation.textContent()).indexOf('wrap' + path.extname(positionFile)) + 2);
    const clickLocation = async ({x,y}) => {
      await page.keyboard.down('Meta');
      await page.mouse.move(x,y);
      await page.mouse.click(x,y);
      await page.keyboard.up('Meta');
    };
    await clickLocation(wrappedPoint);
    await code.waitForFunction(file => document.title.includes(file),wideFile);
    await selection.filter({hasText:'Ln 2, Col 7'}).waitFor();
    await code.keyboard.press('Home');
    await selection.filter({hasText:'Ln 2, Col 1'}).waitFor();
    await bringBack();
    await page.keyboard.press('Meta+ArrowUp');
    await page.keyboard.press('Alt+Shift+KeyF');
    await pane.getByRole('textbox',{name:'过滤输出关键词'}).fill('error');
    const filtered = pane.getByRole('region',{name:'已过滤的输出'});
    const index = (await filtered.innerText()).indexOf('wrap' + path.extname(positionFile));
    assert.ok(index >= 0);
    await clickLocation(await pointInRow(filtered,index + 2));
    await selection.filter({hasText:'Ln 2, Col 7'}).waitFor();
    console.log('Wrapped and filtered diagnostics opened the target at line 2, column 7.');
  } catch (error) {
    if (!browser?.isConnected()) console.error(editorErrors);
    throw error;
  } finally {
    if (browser) await browser.close();
    editorProcess.kill();
  }
}
