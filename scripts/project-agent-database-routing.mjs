import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

// Optional --postgres acceptance uses a disposable cluster and never connects to a configured database.
export async function startRoutingFixture(root) {
  const cluster = path.join(root,'pg');
  const socket = await mkdtemp('/tmp/rei-agent-db-');
  const env = {...process.env,LC_ALL:'C'};
  const probe = createServer();
  await new Promise(resolve=>probe.listen(0,'127.0.0.1',resolve));
  const {port} = probe.address();
  await new Promise(resolve=>probe.close(resolve));
  const password = randomUUID();
  let started = false;
  const close = async () => {
    if (started) execFileSync('pg_ctl',['-D',cluster,'-m','fast','-w','stop'],{env});
    await rm(socket,{recursive:true,force:true});
  };
  const sql = (database,input) => execFileSync('psql',['-Xq','-v','ON_ERROR_STOP=1','-h',socket,'-p',String(port),'-U','fixture_admin',database],{input,env});
  try {
    execFileSync('initdb',['-D',cluster,'-U','fixture_admin','--encoding=UTF8','--auth-local=trust','--auth-host=scram-sha-256'],{env});
    execFileSync('pg_ctl',['-D',cluster,'-l',path.join(root,'pg.log'),'-o','-h 127.0.0.1 -p '+port+' -k '+socket,'-w','start'],{env});
    started = true;
    sql('postgres',"CREATE ROLE reviewer LOGIN PASSWORD '"+password+"'; CREATE DATABASE orders_qa; CREATE DATABASE orders_dev;");
    for (const database of ['orders_qa','orders_dev']) {
      sql(database,"CREATE TABLE public.environment_marker(label text); INSERT INTO public.environment_marker VALUES ('"+database+"'); GRANT SELECT ON public.environment_marker TO reviewer;");
    }
    return {port,password,close};
  } catch (error) { await close(); throw error; }
}

export async function verifyDatabaseRouting(page, app, directory, projectId, profiles) {
  await symlink(path.resolve('node_modules'),path.join(directory,'node_modules'),'dir');
  await writeFile(path.join(directory,'check-environment.mjs'),[
    "import pg from 'pg';",
    "const client = new pg.Client({connectionString:process.env.DATABASE_URL});",
    "await client.connect();",
    "try { console.log((await client.query('SELECT label FROM public.environment_marker')).rows[0].label); } finally { await client.end(); }",
  ].join('\n'));
  const ipc = operation=>page.evaluate(op=>window.reiPanel.database.request({kind:'agentAccess',operation:op}),operation);
  const mcp = new Client({name:'environment-routing-acceptance',version:'1'});
  await ipc({action:'start',profiles:[profiles[0].id,profiles[1].id,profiles[3].id]});
  try {
    await ipc({action:'copyConfig'});
    const config = await app.evaluate(({clipboard})=>JSON.parse(clipboard.readText()).mcpServers['rei-database']);
    await mcp.connect(new StreamableHTTPClientTransport(new URL(config.url),{requestInit:{headers:config.headers}}));
    const call = async (name,args) => {
      const reply=await mcp.callTool({name,arguments:args});
      assert.ok(!reply.isError,reply.content[0].text);
      return JSON.parse(reply.content[0].text);
    };
    const {connections} = await call('list_connections',{projectId});
    assert.deepEqual(new Set(connections.map(c=>c.connectionId)),new Set(profiles.slice(0,2).map(c=>c.id)));
    const rules=await readFile(path.join(directory,'AGENTS.md'),'utf8');
    const routes=rules.split(/\r?\n/).filter(line=>line.startsWith('- {"name":')).map(line=>JSON.parse(line.slice(2)));
    for (const db of ['orders_qa','orders_dev']) {
      const route=routes.find(r=>r.database===db);
      const matches=connections.filter(c=>c.name===route.name && c.database===db && c.connectionId===route.connectionId);
      assert.equal(matches.length,1);
      const {id}=await call('request_access',{connectionId:matches[0].connectionId,purpose:'核对 '+db+' 环境标记'});
      assert.equal((await call('access_status',{id})).status,'pending');
      await ipc({action:'approveAccount',id,minutes:15});
      const {run}=await call('request_script_run',{id,cwd:directory,script:'check-environment.mjs',args:[]});
      assert.equal((await call('script_run_status',{id,run})).status,'pending');
      await ipc({action:'approveScript',id:run,revision:1});
      let result;
      for (let i=0;i<120;i++) {
        result=await call('script_run_status',{id,run});
        if (!['running','pending'].includes(result.status)) break;
        await new Promise(resolve=>setTimeout(resolve,100));
      }
      assert.equal(result.exitCode,0,result.stderr);
      assert.equal(result.stdout.trim(),db);
      assert.equal((await call('release_access',{id})).status,'released');
    }
    console.log('PASS PostgreSQL QA and Dev: independent approved grants and script runs, distinct database markers, both grants released.');
  } finally { await mcp.close(); await ipc({action:'stop'}); }
}
