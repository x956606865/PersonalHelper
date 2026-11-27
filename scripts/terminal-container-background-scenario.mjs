import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {mkdir,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {openTerminalTool} from './terminal-tool-picker.mjs';

export async function checkContainerBackground({page,editor,sourceTab,containerTab,container,cwd,docker}) {
  const shots=process.env.REI_TEST_SCREENSHOTS ?? path.resolve('docs/plans/assets/macos-terminal/container-background');
  await mkdir(shots,{recursive:true});
  const inside=(...args)=>docker('exec',container,...args);
  // The same path exists on both machines. A misrouted launch leaves distinct evidence.
  await writeFile(path.join(cwd,'monitor.sh'),'echo mac >> starts; echo MAC_ONLY; exit 9\n');
  const script=[
    'trap "" INT TERM HUP','echo $$ >> starts','pwd','echo "monitor pid=$$"','echo "stderr ready" >&2',
    'i=0; while :; do i=$((i+1)); echo "sample $i"; sleep 0.2; done',
  ].join('\n');
  inside('mkdir','-p',cwd);
  inside('sh','-c','printf "%s\\n" "$1" > "$2/monitor.sh"','sh',script,cwd);
  const cd='cd '+cwd;
  await editor.fill(cd);await editor.press('Enter');
  await page.getByRole('group',{name:cd,exact:true}).getByLabel('退出 0').waitFor();
  const draft='echo container-draft';
  await editor.fill(draft);
  const dialog=page.getByRole('dialog',{name:'后台任务中心'});
  const open=()=>openTerminalTool(page,'后台任务中心');
  const close=()=>dialog.getByRole('button',{name:'关闭',exact:true}).click();
  const run=async(command)=>{
    await dialog.getByLabel('后台命令').fill(command);
    await dialog.getByRole('button',{name:'在后台运行'}).click();
  };
  const output=dialog.locator('.background-detail pre');
  await open();
  const source=await dialog.locator('.background-source').innerText();
  assert.ok(source.includes(container) && source.includes('workbench-test') && source.includes(cwd),source);
  await run('exec sh monitor.sh');
  await output.filter({hasText:'sample 2'}).waitFor();
  const first=await output.innerText();
  assert.ok(first.includes(cwd) && first.includes('stderr ready'),first);
  const pid=first.match(/monitor pid=(\d+)/)[1];
  const sample=Number([...first.matchAll(/sample (\d+)/g)].at(-1)[1]);
  await dialog.screenshot({path:path.join(shots,'running.png')});
  await close();
  assert.equal(await editor.inputValue(),draft);
  await page.getByRole('button',{name:'今日',exact:true}).click();
  await page.getByRole('button',{name:'终端',exact:true}).click();
  await page.locator('[id="'+sourceTab+'"]').click();
  await open();
  assert.ok((await dialog.locator('.background-source').innerText()).includes('本机 Mac'));
  assert.ok((await dialog.locator('.background-detail small').first().innerText()).includes('容器 '+container));
  await output.filter({hasText:'sample '+(sample+1)}).waitFor();
  assert.equal(inside('cat',cwd+'/starts'),pid);
  assert.ok(!existsSync(path.join(cwd,'starts')));
  inside('kill','-0',pid);
  await dialog.getByRole('button',{name:'停止任务'}).click();
  await dialog.getByText('已停止',{exact:true}).waitFor();
  assert.equal(inside('sh','-c','if kill -0 "$1" 2>/dev/null; then echo live; else echo stopped; fi','sh',pid),'stopped');
  await dialog.screenshot({path:path.join(shots,'stopped.png')});
  await close();
  assert.equal(await page.getByRole('textbox',{name:'命令编辑器',exact:true}).inputValue(),'echo original-draft');
  await containerTab.click();assert.equal(await editor.inputValue(),draft);
  await open();await run('echo container-failure >&2; exit 7');
  await dialog.getByText('退出码 7',{exact:true}).waitFor();
  assert.match(await output.innerText(),/container-failure/);
  await close();assert.equal(await editor.inputValue(),draft);
  console.log('PASS: container cwd, stdout and stderr, one persistent PID, cross-tab stop, exit 7 and both drafts');
}
