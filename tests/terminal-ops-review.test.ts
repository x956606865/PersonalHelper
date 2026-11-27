import assert from 'node:assert/strict';
import test from 'node:test';
import {nextCronRuns} from '../src/contracts/terminal-cron';
import {tunnelRuleSchema} from '../src/contracts/ssh-tunnel';
import {listListeningPorts} from '../src/main/listening-ports';
import {diskMounts} from '../src/main/terminal-disk';
import type {RemoteShell} from '../src/main/terminal-remote-shell';
import type {ComposeInstance,ComposeDependency} from '../src/contracts/terminal-docker';
import {waitingLinks,nodeStatus} from '../src/renderer/pages/terminal-compose-health';
import {screenPrompt} from '../src/renderer/pages/terminal-program-prompt';
import type {Terminal} from '@xterm/xterm';

test('unknown cron timezone permits valid syntax and still rejects an invalid minute',()=>{
  assert.equal(nextCronRuns('0 5 * * *','UTC-8',0),null);
  assert.throws(()=>nextCronRuns('80 5 * * *','UTC-8',0),/执行计划/);
  assert.deepEqual(nextCronRuns(' @reboot ','',0),[]);
  assert.equal(nextCronRuns(' @daily ','UTC',0)?.length,3);
});
test('scoped ss listeners retain a usable tunnel destination',async()=>{
  const rows=await listListeningPorts({readFileNames:async()=>'ss\nLISTEN 0 128 127.0.0.53%lo:53 0.0.0.0:*\nLISTEN 0 16 [fe80::1%eth0]:80 [::]:*\n'});
  assert.deepEqual(rows.map(r=>r.address),['127.0.0.53','fe80::1%eth0']);
  for(const row of rows)tunnelRuleSchema.parse({host:row.address,localPort:10000,remotePort:row.port});
  assert.equal(tunnelRuleSchema.safeParse({host:'fe80::1%eth0:80',localPort:10000,remotePort:80}).success,false);
});
test('partial df output still reports available mounts, transport errors do not',async()=>{
  function remote(code:number){return {readFileNames:async()=>{throw Object.assign(new Error('df'),{code,stdout:'disk 100 40 60 40% /\n',stderr:'Permission denied'});}} as unknown as RemoteShell;}
  assert.deepEqual(await diskMounts(remote(1)),{mounts:[{path:'/',total:102400,available:61440}],partial:true});
  await assert.rejects(diskMounts(remote(255)));
});
test('completed dependency with mixed exit codes explains why the child is blocked',()=>{
  const link:ComposeDependency={from:'api',to:'migration',condition:'service_completed_successfully',required:true};
  const rows=[{service:'api',state:'created'},{service:'migration',state:'exited',exitCode:0},{service:'migration',state:'exited',exitCode:1}] as ComposeInstance[];
  assert.match(nodeStatus([rows[0]!],waitingLinks([link],rows)),/migration.*副本结果不一致.*退出码 1/);
  assert.deepEqual(waitingLinks([link],rows.slice(0,2)),[]);
});
test('interactive prompt retains the space on a soft line break',()=>{
  const rows=['Install ','tools? [y/N]'];
  const terminal={modes:{mouseTrackingMode:'none'},buffer:{active:{type:'normal',baseY:0,cursorY:1,length:2,getLine:(i:number)=>i>=rows.length?undefined:{
    isWrapped:i===1,getCell:()=>undefined,translateToString:(trim:boolean)=>trim?rows[i]!.trimEnd():rows[i]!
  }}}} as unknown as Terminal;
  assert.equal(screenPrompt(terminal,0)?.title,'Install tools?');
});
