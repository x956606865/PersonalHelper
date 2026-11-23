import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {_electron} from 'playwright-core';

const root=await mkdtemp('/private/tmp/rei-program-input-');
const profile=path.join(root,'profile'),shots=path.resolve('docs/plans/assets/macos-terminal/program-input');
await mkdir(profile);await mkdir(shots,{recursive:true});
await writeFile(path.join(profile,'navigation.json'),JSON.stringify(['today','terminal']));
await writeFile(path.join(root,'.zshrc'),"PROMPT='%~ %# '\n");
await writeFile(path.join(root,'setup.sh'),`#!/bin/sh
cd "$1"
echo started >> starts
printf '1) JavaScript\\n2) TypeScript\\n3) Python\\n选择模板：'
IFS= read -r template
printf '1) ESLint\\n2) Tests\\n3) Docs\\n选择功能（可多选，以逗号分隔）：'
IFS= read -r features
printf '覆盖已有配置？ [y/N] '
IFS= read -r overwrite
printf '项目名称：'
IFS= read -r name
printf 'Password: '
stty -echo
IFS= read -r secret
stty echo
printf '\\n%s\\n' 完成
printf '%s\\n' "$template" "$features" "$overwrite" "$name" > answers
`);
await writeFile(path.join(root,'raw.mjs'),`import {emitKeypressEvents} from 'node:readline';
import {writeFileSync} from 'node:fs';
const opts=['Lint','Tests','Docs'], checked=new Set();let i=0;
process.stdout.write('? Select features (space to toggle)\\r\\n');
function draw(){process.stdout.write(opts.map((v,n)=>(n===i?'❯ ':'  ')+(checked.has(n)?'◉ ':'◯ ')+v).join('\\r\\n'));}
draw();emitKeypressEvents(process.stdin);process.stdin.setRawMode(true);process.stdin.resume();
process.stdin.on('keypress',(_,key)=>{
  if(key.name==='return'){writeFileSync(process.argv[2],JSON.stringify([...checked].map(n=>opts[n])));process.exit(0);}
  if(key.name==='down')i=(i+1)%3;if(key.name==='up')i=(i+2)%3;
  if(key.name==='space'){if(checked.has(i))checked.delete(i);else checked.add(i);}
  process.stdout.write('\\r\\x1b[2A');draw();
});`);
const app=await _electron.launch({executablePath:path.resolve('out/Rei 工作台-darwin-'+process.arch+'/Rei 工作台.app/Contents/MacOS/reiPanel'),args:['--core-user-data='+profile,'--use-mock-keychain'],env:{...process.env,HOME:root,ZDOTDIR:root}});
const page=await app.firstWindow();page.setDefaultTimeout(10000);
try {
  await page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name:'终端',exact:true}).click();
  if (!await page.getByRole('tab').count()) await page.getByRole('button',{name:'新建终端'}).first().click();
  const pane=page.locator('.terminal-pane[data-focused=true]'),editor=pane.getByRole('textbox',{name:'命令编辑器'});
  const run=async cmd=>{await editor.fill(cmd);await editor.press('Enter');};
  const panel=pane.getByRole('group',{name:'交互式输入',exact:true});
  const opt=name=>panel.getByRole('option',{name,exact:true});
  await run('sh '+root+'/setup.sh '+root);
  const list=panel.getByRole('listbox');
  await opt('TypeScript').waitFor();
  const key=k=>page.keyboard.press(k);
  const focused=async locator=>{
    await locator.waitFor();
    assert.ok(await locator.evaluate(el=>el===document.activeElement),'prompt automatically owns keyboard focus');
  };
  const active=async label=>{
    await opt(label).waitFor();
    assert.equal(await list.getAttribute('aria-activedescendant'),await opt(label).getAttribute('id'));
  };
  await focused(list);
  await key('ArrowDown');await active('TypeScript');await key('Enter');
  await opt('ESLint').waitFor();await focused(list);
  await key('Space');await key('ArrowDown');await key('Space');
  await key('ArrowDown');await active('Docs');
  assert.equal(await opt('Tests').getAttribute('aria-selected'),'true');
  assert.equal(await opt('Docs').getAttribute('aria-selected'),'false');
  await page.screenshot({path:path.join(shots,'multiple.png')});
  await key('Enter');
  await opt('否').waitFor();await focused(list);await active('否');
  await key('ArrowLeft');await active('是');await key('ArrowRight');await active('否');
  await key('y');await active('是');await key('n');await active('否');
  await page.screenshot({path:path.join(shots,'confirm.png')});
  await key('Enter');
  const name=panel.getByRole('textbox',{name:'项目名称：'});
  await focused(name);await page.keyboard.insertText('中文 示例');await page.screenshot({path:path.join(shots,'text.png')});await key('Enter');
  await pane.locator('.xterm-rows').getByText('Password:',{exact:false}).last().waitFor();
  assert.equal(await panel.count(),0);
  const native=pane.getByRole('textbox',{name:'终端输入'});
  await focused(native);await key('Enter');await editor.waitFor();
  assert.equal(await readFile(path.join(root,'answers'),'utf8'),'2\n1,2\nn\n中文 示例\n');
  assert.equal(await readFile(path.join(root,'starts'),'utf8'),'started\n');
  await run('sh '+root+'/setup.sh '+root);
  await opt('Python').click();
  await opt('Docs').click();await focused(list);await active('Docs');
  await key('Tab');await focused(panel.getByRole('button',{name:/确认选择/}));
  await key('ArrowUp');await focused(list);await active('Tests');await key('Space');
  await panel.getByRole('button',{name:/确认选择/}).click();
  await opt('是').click();await focused(name);
  await name.fill('鼠标');await panel.getByRole('button',{name:/提交/}).click();
  await pane.locator('.xterm-rows').getByText('Password:',{exact:false}).last().waitFor();
  await focused(native);await key('Enter');await editor.waitFor();
  assert.equal(await readFile(path.join(root,'answers'),'utf8'),'3\n2,3\ny\n鼠标\n');
  await run(`sh -c 'for i in 1 2; do printf "Name: "; read -r x; echo "$x" >> "$1"; done' -- `+root+'/repeated');
  for(const value of ['first','second']){
    await focused(panel.getByRole('textbox',{name:'Name:'}));
    await page.keyboard.type(value);await key('Enter');
  }
  await editor.waitFor();
  assert.equal(await readFile(path.join(root,'repeated'),'utf8'),'first\nsecond\n');
  await run(process.execPath+' '+root+'/raw.mjs '+root+'/raw-result');
  await opt('Docs').click();
  await page.waitForFunction(()=>document.querySelector('[role=option][aria-selected=true]')?.textContent.includes('Docs'));
  await focused(list);await key('ArrowUp');await key('Space');await key('Enter');
  await editor.waitFor();
  assert.deepEqual(JSON.parse(await readFile(path.join(root,'raw-result'),'utf8')),['Docs','Tests']);
  await run('sh '+root+'/setup.sh '+root);
  await opt('JavaScript').waitFor();await key('Escape');assert.equal(await panel.count(),0);
  await key('Control+c');await editor.waitFor();
  console.log('Verified numbered choice, checkbox keyboard/mouse, default No, Chinese text, sensitive native input, raw checklist, Esc and Ctrl+C.');
} catch(e) {console.error((await page.locator('body').innerText()).slice(-1800));throw e;}
finally {
  const closing=app.close();await page.getByRole('button',{name:'停止并退出',exact:true}).click({timeout:3000}).catch(()=>{});await closing;
}
