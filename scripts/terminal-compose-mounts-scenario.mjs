import assert from 'node:assert/strict';
import path from 'node:path';
import {mkdir,writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';

const dataDir='/var/lib/postgresql/data';
const configDir='/etc/orders';

export async function fixture({cwd,project,image}){
  await mkdir(path.join(cwd,'config'));
  await writeFile(path.join(cwd,'config','service.conf'),'service=orders\n');
  return `name: ${project}
services:
  api:
    image: ${image}
    command: ["sleep", "600"]
    volumes: ["./config:/etc/orders:ro"]
  db:
    image: postgres:17-alpine
    environment:
      POSTGRES_PASSWORD: "${randomUUID()}"
    volumes: ["orders:${dataDir}"]
    healthcheck:
      test: ["CMD", "pg_isready", "-h", "127.0.0.1", "-U", "postgres"]
      interval: 1s
      timeout: 3s
      retries: 30
volumes:
  orders: {}
`;
}

export async function verify({panel,button,docker,compose,inventory,before,project,cwd,shots}){
  const configured=JSON.parse(compose('config','--format','json'));
  const mount=(id,target)=>JSON.parse(docker('inspect','--format','{{json .Mounts}}',id)).find(m=>m.Destination===target);
  const sql=statement=>compose('exec','-T','db','psql','-XAt','-U','postgres','-v','ON_ERROR_STOP=1','-c',statement);
  async function checkTable(service,target,expectedConfig,expectedActual,mode){
    await button(panel,'查看 '+service+' 运行详情').click();
    const region=panel.getByRole('region',{name:service+' 数据挂载'});
    const table=region.getByRole('table',{name:'挂载 '+target,exact:true});
    await table.scrollIntoViewIfNeeded();
    const row=label=>table.getByRole('row').filter({has:table.page().getByRole('rowheader',{name:label,exact:true})});
    for(const [label,source] of [['配置',expectedConfig],['实际',expectedActual]]){
      const item=row(label);
      await item.getByText(source,{exact:true}).waitFor();
      await item.getByRole('cell',{name:mode,exact:true}).waitFor();
    }
    await region.getByText('主机 本机 Mac',{exact:true}).waitFor();
    return region;
  }
  const api=mount(before.api.id,configDir);
  const configApi=configured.services.api.volumes[0];
  assert.equal(configApi.source,path.join(cwd,'config'));
  assert.equal(api.RW,false);assert.equal(api.Type,'bind');
  assert.equal(compose('exec','-T','api','cat',configDir+'/service.conf'),'service=orders');
  assert.throws(()=>compose('exec','-T','api','touch',configDir+'/probe'),/Read-only file system/i);
  await checkTable('api',configDir,configApi.source,api.Source,'只读');
  await panel.screenshot({path:shots+'/api.png'});
  const db=mount(before.db.id,dataDir),configDb=configured.services.db.volumes[0];
  assert.equal(db.Name,configured.volumes.orders.name);assert.equal(db.RW,true);
  assert.equal(configDb.source,'orders');
  await checkTable('db',dataDir,configDb.source,db.Name,'读写');
  assert.deepEqual(inventory(),before);
  const query='SELECT id, value FROM mount_check ORDER BY id';
  sql("CREATE TABLE mount_check (id integer PRIMARY KEY, value text); INSERT INTO mount_check VALUES (42,'persisted')");
  const savedRow=sql(query);
  assert.equal(savedRow,'42|persisted');
  compose('up','--wait','-d','--force-recreate','--no-deps','db');
  const after=inventory(),newMount=mount(after.db.id,dataDir);
  assert.notEqual(after.db.id,before.db.id);assert.deepEqual(after.api,before.api);
  assert.equal(newMount.Name,db.Name);assert.equal(newMount.Source,db.Source);
  const restoredRow=sql(query);assert.equal(restoredRow,savedRow);
  await button(panel,'刷新运行状态').click();
  await button(panel,'刷新运行状态').and(panel.locator('button:enabled')).waitFor();
  await checkTable('db',dataDir,configDb.source,newMount.Name,'读写');
  await panel.screenshot({path:shots+'/db.png'});
  await writeFile(shots+'/verification.json',JSON.stringify({project,before,after,api,db,newMount,savedRow,restoredRow},null,2)+'\n');
  console.log('PASS: packaged Compose mount comparison, read-only bind, new db container with same named volume and persisted SQL row.');
}
