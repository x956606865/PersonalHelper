import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';

export async function prepare({compose,docker,project,image,file}){
  await writeFile(file,`name: ${project}
services:
  migration:
    image: ${image}
    command: ["sh", "-c", "while [ ! -f /tmp/finish ]; do sleep .1; done; exit $$(cat /tmp/finish)"]
  api:
    image: ${image}
    command: ["sleep", "600"]
    depends_on:
      migration:
        condition: service_completed_successfully
    ports: ["127.0.0.1:28321:80"]
    volumes:
      - type: tmpfs
        target: /data/
`);
  compose('create','--scale','migration=2');
  const ids=compose('ps','-a','-q','migration').split('\n');assert.equal(ids.length,2);
  docker('start',...ids);
  for(const [code,id] of ids.entries())docker('exec',id,'sh','-c','echo "$1" >/tmp/finish','--',String(code));
  for(const [code,id] of ids.entries())assert.equal(docker('wait',id),String(code));
}
export async function verify({panel,button,shots}){
  const api=button(panel,'查看 api 运行详情');
  await api.click();const detail=panel.getByLabel('api 运行详情',{exact:true});
  await detail.getByText(/migration · 副本结果不一致 · .*退出码 1/).waitFor();
  const port=panel.getByLabel('api 宿主机端口 1',{exact:true}),tag=panel.getByLabel('api 镜像标签',{exact:true});
  await port.fill('99999');await tag.fill('v2');
  await panel.getByText('宿主机端口须为 1 至 65535 的整数。',{exact:true}).waitFor();
  assert.ok(await button(panel,'保存').isDisabled());
  await panel.locator('.compose-hint').scrollIntoViewIfNeeded();
  await panel.screenshot({path:shots+'/compose-invalid.png',animations:'disabled'});
  await port.fill('28321');assert.ok(await button(panel,'保存').isEnabled());
  const mounts=panel.getByLabel('api 数据挂载');
  const mount=mounts.getByRole('table',{name:'挂载 /data',exact:true});
  await mount.waitFor();assert.equal(await mounts.getByRole('table').count(),1);
  await mount.scrollIntoViewIfNeeded();
  await mount.screenshot({path:shots+'/compose-mount.png',animations:'disabled'});
  console.log(JSON.stringify({mixed:await detail.innerText(),mount:await mount.innerText(),saveAfterCorrection:true}));
}
