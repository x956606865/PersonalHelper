import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
import {setTimeout as sleep} from 'node:timers/promises';

export const fixture=(project,image)=>`name: ${project}
services:
  api:
    image: ${image}
    pull_policy: never
    command: ["sleep", "600"]
    depends_on:
      db:
        condition: service_healthy
  db:
    image: ${image}
    pull_policy: never
    command: ["sleep", "600"]
    healthcheck:
      test: ["CMD-SHELL", "if test -f /tmp/db-ready; then echo database ready; else echo database not ready; exit 7; fi"]
      interval: 1s
      timeout: 1s
      retries: 1
`;

export async function verify({panel,button,docker,compose,inventory,before,project,shots}){
  const db=panel.locator('[data-service-node="db"]'),api=panel.locator('[data-service-node="api"]');
  const health=()=>JSON.parse(docker('inspect','--format','{{json .State.Health}}',before.db.id));
  assert.equal(health().Status,'unhealthy');assert.ok(before.db.running);assert.equal(before.api.running,false);
  await db.getByText('运行中 · 不健康',{exact:true}).waitFor();
  await api.getByText('等待 db 健康',{exact:true}).waitFor();
  assert.equal(await panel.locator('.compose-wires text').textContent(),'等待健康');
  await button(panel,'查看 db 运行详情').click();
  const detail=panel.getByRole('region',{name:'db 运行详情',exact:true}),output=detail.getByLabel('健康检查输出');
  await detail.getByText('退出码 7',{exact:true}).waitFor();
  const failure=health().Log.at(-1);
  assert.equal(await output.textContent(),failure.Output);assert.equal(failure.Output,'database not ready\n');
  assert.equal(failure.ExitCode,7);
  await panel.screenshot({path:shots+'/blocked.png'});
  async function refresh(){await button(panel,'刷新运行状态').click();}
  await refresh();await detail.getByText('退出码 7',{exact:true}).waitFor();
  assert.deepEqual(inventory(),before);
  // Repair the probe's input, leaving the healthcheck, config and processes intact.
  docker('exec',before.db.id,'touch','/tmp/db-ready');
  const deadline=Date.now()+12000;
  while(health().Status!=='healthy'){
    if(Date.now()>deadline)throw Error('db did not recover');
    await sleep(150);
  }
  await refresh();await db.getByText('运行中 · 健康',{exact:true}).waitFor();
  await api.getByText('尚未启动',{exact:true}).waitFor();
  assert.equal(await panel.locator('.compose-wires text').count(),0);
  await detail.getByText('退出码 0',{exact:true}).waitFor();
  const success=health().Log.at(-1);assert.equal(await output.textContent(),success.Output);
  const afterRepair=inventory();assert.deepEqual(afterRepair,before);
  await panel.screenshot({path:shots+'/ready.png'});
  // Compose's failed up already exited. Resume only through an explicit fixture command.
  compose('up','--no-recreate','-d','api');
  const resumed=inventory();
  assert.ok(resumed.api.running);assert.equal(resumed.api.id,before.api.id);
  assert.deepEqual(resumed.db,before.db);
  assert.equal(resumed.api.restarts,before.api.restarts);assert.notEqual(resumed.api.started,before.api.started);
  await refresh();await api.getByText('运行中',{exact:true}).waitFor();
  await button(panel,'查看 api 运行详情').click();
  await panel.getByRole('region',{name:'api 运行详情',exact:true}).waitFor();
  await panel.screenshot({path:shots+'/running.png'});
  assert.deepEqual(inventory(),resumed);
  await writeFile(shots+'/verification.json',JSON.stringify({project,before,failure,afterRepair,success,resumed,afterFinalRefresh:inventory()},null,2)+'\n');
  console.log('PASS: real blocked Compose startup, exact health output and exit code, recovered health before first api start; viewing and refreshing preserved IDs, start times and restart counts.');
}
