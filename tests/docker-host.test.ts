import assert from 'node:assert/strict';
import test from 'node:test';
import {composeContainerImpact} from '../src/main/terminal-compose-impact';
import { DockerHost } from '../src/main/docker-host';
import type { DockerExec } from '../src/main/docker-host';

// Shapes copied from a real `docker ps -a --format json` (Docker 29); label values may contain commas.
const lines = [
  { ID: '84225ecebe12', Names: 'redis-local', Image: 'redis:8.0-alpine', State: 'running', Status: 'Up 53 minutes (healthy)', HealthStatus: 'healthy',
    Ports: '127.0.0.1:6379->6379/tcp', Labels: 'desktop.docker.io/ports.scheme=v2' },
  { ID: '1f46bec5937f', Names: 'app-postgres-1', Image: 'postgres:17-alpine', State: 'exited', Status: 'Exited (0) 4 days ago', HealthStatus: 'none', Ports: '',
    Labels: 'com.docker.compose.depends_on=a:b,c,com.docker.compose.project.working_dir=/tmp/app,com.docker.compose.project=app,com.docker.compose.service=postgres' },
].map(line => JSON.stringify(line)).join('\n') + '\nnot json\n';

test('lists containers from docker ps, runs an action with fixed arguments, and reports a missing CLI or daemon as a state', async () => {
  const calls: string[][] = [];
  let outcome: Awaited<ReturnType<DockerExec>> = { code: 0, stdout: lines, stderr: '' };
  let clock = 0;
  const host = new DockerHost({ environment: async () => ({ PATH: '/usr/local/bin' }), now: () => clock,
    exec: async (args) => { calls.push(args); return args[0] === 'ps' ? outcome : { code: 0, stdout: '', stderr: '' }; } });

  const listed = await host.request('docker.list', {});
  assert.deepEqual(listed, { ok: true, value: { state: 'ready', containers: [
    { id: '1f46bec5937f', name: 'app-postgres-1', image: 'postgres:17-alpine', state: 'exited', status: 'Exited (0) 4 days ago', health: null, ports: '',
      composeProject: 'app', composeService: 'postgres' },
    { id: '84225ecebe12', name: 'redis-local', image: 'redis:8.0-alpine', state: 'running', status: 'Up 53 minutes (healthy)', health: 'healthy',
      ports: '127.0.0.1:6379->6379/tcp', composeProject: null, composeService: null },
  ] } });
  // Cards polling together share one listing.
  await host.request('docker.list', {});
  assert.deepEqual(calls, [['ps', '-a', '--format', 'json']]);

  // An action names only an id; anything else never reaches the CLI. Afterwards the listing is read again.
  assert.equal((await host.request('docker.stop', { containerId: 'redis-local; rm -rf /' })).ok, false);
  assert.equal((await host.request('docker.stop', { containerId: '84225ecebe12' })).ok, true);
  assert.deepEqual(calls.slice(1), [['stop', '84225ecebe12'], ['ps', '-a', '--format', 'json']]);

  clock += 10_000; outcome = { code: 'missing', stdout: '', stderr: '' };
  assert.deepEqual(await host.request('docker.list', {}), { ok: true, value: { state: 'not_installed' } });
  clock += 10_000; outcome = { code: 1, stdout: '', stderr: 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock.\nmore' };
  assert.deepEqual(await host.request('docker.list', {}), { ok: true, value: { state: 'unavailable', message: 'Cannot connect to the Docker daemon at unix:///var/run/docker.sock.' } });
});

test('Compose preview ignores progress without text and preserves final container changes and warnings',()=>{
  const output=[
    {level:'info',msg:'preparing'}, {id:'Image api',status:'Working'},
    {id:'Container orders-api-1',status:'Working'}, {level:'warning',msg:'obsolete version'},
    {id:'Container orders-api-1',text:'Restarted'}, {id:'Container orders-api-1',text:'Started'},
  ].map(event=>JSON.stringify(event)).join('\n');
  assert.deepEqual(composeContainerImpact(output),{containers:[{name:'orders-api-1',action:'重启'}],warnings:['obsolete version']});
  assert.throws(()=>composeContainerImpact('{"id":"Container orders-api-1","status":"Done"}'),/缺少容器预演结果/);
  assert.throws(()=>composeContainerImpact('{"level":"error","msg":"invalid project"}'),/invalid project/);
});
