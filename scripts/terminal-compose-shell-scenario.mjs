import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';

export const fixture=project=>`name: ${project}
services:
  api:
    image: reipanel-ssh-smoke:local
    pull_policy: never
    command: ["sleep", "600"]
`;

export async function verify({page,panel,button,docker,inventory,before,file,shots}) {
  const original=await readFile(file,'utf8');
  const sourceId=await page.getByRole('tab',{selected:true}).getAttribute('id');
  const originalTabCount=await page.getByRole('tab').count();
  const markers={},names={};
  for(const [number,instance] of Object.entries(before)){
    names[number]=docker('inspect','--format','{{.Name}}',instance.id).slice(1);
    markers[number]='REPLICA_'+number+'_'+instance.id.slice(0,8);
    docker('exec',instance.id,'sh','-c','echo "$1" > /tmp/instance','sh',markers[number]);
    assert.equal(docker('exec',instance.id,'cat','/tmp/instance'),markers[number]);
  }
  const apiNode=button(panel,'查看 api 运行详情');
  await apiNode.click();
  const tag=panel.getByLabel('api 镜像标签',{exact:true});
  await tag.fill('next-rc');
  const rows=panel.getByRole('region',{name:'api 运行详情'}).getByRole('article');
  assert.equal(await rows.count(),2);
  assert.equal(await rows.nth(1).getAttribute('aria-label'),names[2]);
  const second=panel.getByRole('article',{name:names[2],exact:true});
  await panel.getByRole('region',{name:'api 运行详情'}).scrollIntoViewIfNeeded();
  await panel.screenshot({path:shots+'/replicas.png'});
  await button(second,'打开 Shell 标签').click();
  await panel.waitFor({state:'hidden'});
  const containerTab=page.getByRole('tab',{name:names[2],exact:true});
  assert.equal(await containerTab.getAttribute('aria-selected'),'true');
  assert.equal(await page.getByRole('tab').count(),originalTabCount+1);
  const pane=page.locator('.terminal-pane[data-focused=true]:visible');
  const editor=pane.getByLabel('命令编辑器',{exact:true});
  const command='cat /tmp/instance';
  await editor.fill(command);await editor.press('Enter');
  await pane.getByRole('group',{name:command,exact:true}).getByLabel('退出 0').waitFor();
  const output=pane.locator('.xterm-rows > div').filter({hasText:markers[2]});
  await output.waitFor();
  const actual=(await output.innerText()).trim();
  assert.equal(actual,markers[2]);
  assert.ok(!(await pane.locator('.xterm-rows').innerText()).includes(markers[1]));
  await page.locator('.terminal-page').screenshot({path:shots+'/shell.png'});
  await pane.getByRole('button',{name:'终端 Agent',exact:true}).click();
  const agent=page.getByRole('dialog',{name:'终端 Agent',exact:true});
  await agent.waitFor();await page.keyboard.press('Escape');await agent.waitFor({state:'hidden',timeout:3000});
  await page.locator('[id="'+sourceId+'"]').click();
  await panel.waitFor();
  assert.equal(await apiNode.getAttribute('aria-pressed'),'true');
  assert.equal(await tag.inputValue(),'next-rc');
  assert.ok(await button(panel,'保存').isEnabled());
  await tag.scrollIntoViewIfNeeded();await panel.screenshot({path:shots+'/returned.png'});
  assert.equal(await readFile(file,'utf8'),original);
  const after=inventory('com.docker.compose.container-number');
  assert.deepEqual(after,before);
  await writeFile(shots+'/verification.json',JSON.stringify({names,markers,command,actual,opened:names[2],draft:await tag.inputValue(),before,after},null,2)+'\n');
  console.log('PASS: second replica Shell returned its own marker in a new tab; source canvas retained selection and unsaved tag; both instances unchanged.');
}
