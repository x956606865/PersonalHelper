import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';

export async function verifyQuietPrompt(page,profile,powerlevel) {
  const repo=path.join(profile,'service');
  await mkdir(repo);
  execFileSync('git',['init','-q','-b','dev',repo]);
  await writeFile(path.join(repo,'README.md'),'service ready\n');
  await page.getByRole('navigation').getByRole('button',{name:'终端',exact:true}).click();
  const pane=page.locator('.terminal-pane[data-focused=true]:visible');
  const editor=pane.getByLabel('命令编辑器');
  const screen=pane.locator('.xterm-rows');
  async function run(text,code=0) {
    await editor.fill(text);await editor.press('Enter');
    await pane.getByRole('group',{name:text,exact:true}).getByLabel('退出 '+code).waitFor();
    await editor.waitFor();
  }
  await screen.getByText(/Shell environment ready/).first().waitFor();
  await run('cd "$REI_EDITOR_FIXTURE/service"');
  await run('ls');await run('cat README.md');
  await pane.locator('.entry-directory').getByText('dev',{exact:true}).waitFor();
  assert.doesNotMatch(await screen.innerText(),/THEME_LEFT|THEME_RIGHT|THEME_ARROW|[\uE0B0-\uE0B3]/);
  await editor.fill('git status');
  const shots=path.resolve('docs/plans/assets/macos-terminal/docked-prompt');await mkdir(shots,{recursive:true});
  if(powerlevel) {
    const bounds=await pane.boundingBox();
    await page.screenshot({path:path.join(shots,'terminal.png'),clip:{x:bounds.x,y:bounds.y+bounds.height-320,width:bounds.width,height:320}});
  }
  await run('[[ -z $PROMPT && -z $RPROMPT ]]');
  await run('false',1);
  await editor.fill('vim -Nu NONE -n README.md');await editor.press('Enter');
  await editor.waitFor({state:'hidden'});await screen.getByText(/service ready/).first().waitFor();
  await page.keyboard.type(':q!');await page.keyboard.press('Enter');await editor.waitFor();
  await run('printf ready > "$REI_EDITOR_FIXTURE/after-vim"');
  assert.equal(await readFile(path.join(profile,'after-vim'),'utf8'),'ready');
  console.log('PASS: '+(powerlevel?'Powerlevel10k':'multiline precmd theme')+', banner, command blocks, branch, exit status, Vim and docked input');
}
