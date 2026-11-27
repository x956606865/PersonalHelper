import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {writeFile} from 'node:fs/promises';
import path from 'node:path';

const originalToken=randomUUID(),replacementToken=randomUUID();
const writeEnv=(cwd,level,token)=>writeFile(path.join(cwd,'api.env'),
  'LOG_LEVEL='+level+'\nAPI_TOKEN='+token+'\nAPP_MODE=qa\n');

export async function fixture(cwd,project,image){
  await writeEnv(cwd,'info',originalToken);
  return `name: ${project}
services:
  api:
    image: ${image}
    env_file: api.env
    environment:
      APP_MODE: worker
    scale: 2
    depends_on: [db]
    command: ["sleep", "600"]
  db:
    image: ${image}
    command: ["sleep", "600"]
`;
}

export async function verify({panel,button,docker,compose,cwd,shots}){
  function inventory(){
    const ids=compose('ps','--all','-q').split('\n');
    const format='{{.Name}} {{.Id}} {{.State.StartedAt}} {{.RestartCount}}';
    return docker('inspect','--format',format,...ids).split('\n').sort();
  }
  const before=inventory(),snapshot=(name,records)=>records.find(line=>line.split(' ')[0].endsWith('-'+name));
  const env=panel.getByRole('region',{name:'api 环境变量'});
  const table=env.getByRole('table',{name:'配置与容器环境变量对照'});
  const row=name=>table.getByRole('row').filter({has:table.page().getByRole('rowheader',{name,exact:true})});
  async function check(name,expected){
    const item=row(name);
    await item.getByRole('cell',{name:expected[2],exact:true}).waitFor();
    assert.deepEqual(await item.getByRole('cell').allTextContents(),expected);
  }
  async function screenshot(filename){
    await env.evaluate(el=>el.scrollIntoView({block:'center'}));
    await panel.screenshot({path:path.join(shots,filename)});
  }
  await button(panel,'查看 api 运行详情').click();
  await check('LOG_LEVEL',['info','info','一致']);
  await writeEnv(cwd,'debug',replacementToken);
  await button(panel,'刷新运行状态').click();
  await check('LOG_LEVEL',['debug','info','有差异']);
  await check('APP_MODE',['worker','worker','一致']);
  await check('API_TOKEN',['••••','••••','有差异']);
  assert.deepEqual(inventory(),before);
  assert.ok(!(await env.innerHTML()).includes(originalToken) && !(await env.innerHTML()).includes(replacementToken));
  await screenshot('changed.png');

  compose('up','-d','--no-deps','--no-recreate','api');
  await button(panel,'刷新运行状态').click();
  const select=env.getByRole('combobox',{name:'对照副本'});
  await select.waitFor();
  const options=await select.locator('option').allTextContents();
  assert.equal(options.length,2);
  await select.selectOption(options[1]);
  await check('LOG_LEVEL',['debug','debug','一致']);
  await select.selectOption(options[0]);
  await check('LOG_LEVEL',['debug','info','有差异']);
  await screenshot('replicas.png');
  const expanded=inventory();
  await button(panel,'应用到 api').click();await button(panel,'确认应用').click();
  await panel.getByText('已应用到 api',{exact:true}).waitFor();
  for(const replica of options){
    await select.selectOption(replica);
    await check('LOG_LEVEL',['debug','debug','一致']);
    await check('API_TOKEN',['••••','••••','一致']);
    assert.equal(docker('exec',replica,'printenv','LOG_LEVEL'),'debug');
  }
  await screenshot('applied.png');
  const after=inventory();
  assert.equal(snapshot('db-1',after),snapshot('db-1',before));
  assert.notEqual(snapshot('api-1',after),snapshot('api-1',before));
  await writeFile(path.join(shots,'verification.json'),JSON.stringify({before,expanded,after,replicas:options},null,2)+'\n');
  console.log('PASS: env_file refresh, per-replica comparison, masked token change and scoped apply; db identity and uptime retained.');
}
