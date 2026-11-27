import assert from 'node:assert/strict';
import {openTerminalTool} from './terminal-tool-picker.mjs';

// The SSH fixture exposes a read-only CLI snapshot. The persistence scenario uses a real engine.
export async function verify({page,put,remoteExec,cwd,port,shots}){
  const service={image:'debian:bookworm-slim',volumes:[{type:'bind',source:'/srv/qa/config',target:'/etc/orders',read_only:true}]};
  put(cwd+'/compose.yaml','name: mount-ssh\nservices:\n  api:\n    image: debian:bookworm-slim\n    volumes: ["/srv/qa/config:/etc/orders:ro"]\n');
  const inspected=['0123456789ab','api','/mount-ssh-api-1','running',0,'False',null,{},service.image,'sha256:'+'a'.repeat(64),
    [{Type:'bind',Source:'/srv/qa/previous',Destination:'/etc/orders',RW:true}]].map(v=>JSON.stringify(v)).join('\t');
  put('/usr/local/bin/docker',`#!/bin/sh
if [ "$*" = "context show" ]; then echo ssh-fixture; exit; fi
[ "$1 $2" = "--context ssh-fixture" ] || exit 14
shift 2
case "$*" in
  "info --format "*) printf 'ssh-engine\\t29.0\\n';;
  "ps -a --format json") exit 0;;
  "compose --project-directory ${cwd} config --services") echo api;;
  "compose --project-directory ${cwd} ps --all --format json") echo '{"Project":"mount-ssh","Service":"api","Status":"Up"}';;
  "compose --project-directory ${cwd} config --environment") exit 0;;
  "compose --project-directory ${cwd} config --format json") echo '${JSON.stringify({name:'mount-ssh',services:{api:service}})}';;
  "ps --all --quiet --no-trunc --filter label=com.docker.compose.project=mount-ssh") echo 0123456789ab;;
  "container inspect --format "*'{{json .Mounts}} 0123456789ab') printf '%s\\n' '${inspected}';;
  *) exit 12;;
esac
`);
  remoteExec('chmod','755','/usr/local/bin/docker');
  await openTerminalTool(page,'容器工作区');
  const panel=page.getByRole('dialog',{name:'容器工作区'});
  const button=name=>panel.getByRole('button',{name,exact:true});
  await button('Compose').click();await button('可视化编排').click();await button('查看 api 运行详情').click();
  const region=panel.getByRole('region',{name:'api 数据挂载'});
  const host=await panel.locator('.docker-environment strong').innerText();
  assert.ok(host.includes('tester@fixture') && host.includes(String(port)),host);
  await region.getByText('主机 '+host,{exact:true}).waitFor();
  const table=region.getByRole('table',{name:'挂载 /etc/orders'});
  for(const [label,source,mode] of [['配置','/srv/qa/config','只读'],['实际','/srv/qa/previous','读写']]){
    const row=table.getByRole('row').filter({has:page.getByRole('rowheader',{name:label,exact:true})});
    await row.getByText(source,{exact:true}).waitFor();
    await row.getByText(mode,{exact:true}).waitFor();
  }
  await region.scrollIntoViewIfNeeded();
  await panel.screenshot({path:shots+'/ssh.png'});
  console.log('PASS: packaged SSH pane shows its actual connection label and separates configured vs reported mount source and mode.');
}
