import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {createRequire} from 'node:module';
import {cp,mkdir,mkdtemp,readFile,realpath,rm,symlink,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {extractFile,listPackage} from '@electron/asar';
import {build} from 'esbuild';
import {_electron} from 'playwright-core';

const repo=process.cwd(),require=createRequire(import.meta.url);
const root=await mkdtemp(path.join(tmpdir(),'rei-offline-slot-'));
const base=path.join(root,'base'),unpacked=base+'.unpacked',profile=path.join(root,'profile');
const oldAsar=process.argv[2]||path.resolve('out/Rei 工作台-win32-x64/resources/app.asar');
const notices=['mcp-sdk','pg-gateway','pgsql-ast-parser','cron-parser','luxon','diff','hono-node-server','ajv','ajv-formats','content-type','fast-deep-equal','fast-uri','hono','json-schema-traverse','moo','nearley','zod','zod-to-json-schema'].map(n=>'third-party/'+n+'-LICENSE');
let app;
try{
  // Reuse the immutable launcher from a real earlier Windows distribution.
  const prior=JSON.parse(extractFile(oldAsar,'package.json'));
  assert.ok(!listPackage(oldAsar).some(name=>name.includes('/node_modules/@modelcontextprotocol/sdk')));
  const pkg=JSON.parse(await readFile('package.json','utf8'));
  await mkdir(path.join(base,'dist/portable'),{recursive:true});
  await writeFile(path.join(base,'dist/portable/launcher.cjs'),extractFile(oldAsar,'dist/portable/launcher.cjs'));
  await writeFile(path.join(base,'package.json'),JSON.stringify(prior));
  await writeFile(path.join(root,'package.json'),JSON.stringify(pkg));
  await cp('dist',path.join(root,'dist'),{recursive:true,filter:file=>!file.endsWith('.map')});
  await mkdir(path.join(root,'node_modules'));
  await symlink(path.join(repo,'node_modules/better-sqlite3'),path.join(root,'node_modules/better-sqlite3'));
  await symlink(path.join(repo,'src'),path.join(root,'src'));
  await symlink(path.join(repo,'build'),path.join(base,'build'));
  process.chdir(root);
  process.env.REIPANEL_UPDATE_KEY=path.join(root,'test-only.pem');
  await writeFile(process.env.REIPANEL_UPDATE_KEY,generateKeyPairSync('ed25519').privateKey.export({format:'pem',type:'pkcs8'}),{mode:0o600});
  const {configurePortableBase,packagePortableUpdate}=await import('./portable-package.mjs');
  await configurePortableBase({buildPath:base});
  const {buildWinShelf}=await import('./build-win-shelf.mjs');
  buildWinShelf();
  await packagePortableUpdate();
  const check=path.join(root,'apply.cjs');
  await build({entryPoints:[path.join(repo,'src/main/portable-update.ts')],outfile:check,bundle:true,platform:'node',format:'cjs'});
  const prepared=await require(check).preparePortableUpdate(base,path.join(root,'out','reiPanel-'+pkg.version+'-win64.reiupdate'));
  prepared.activate();
  const slot=path.join(unpacked,'rei-updates','a','dist');
  const main=await readFile(path.join(slot,'main/index.cjs'),'utf8');
  assert.ok(!/require\(["']@modelcontextprotocol\/sdk\//.test(main));
  for(const file of notices)assert.match(await readFile(path.join(slot,file),'utf8'),/permission|license/i);
  const gatewayNotice=await readFile(path.join(slot,'third-party/pg-gateway-LICENSE'),'utf8');
  for(const author of ['Supabase','Deno authors','Go Authors'])assert.ok(gatewayNotice.includes(author));
  // Exercise the slot's actual JS on the local architecture with the matching SQLite binary.
  assert.throws(()=>createRequire(path.join(slot,'main/index.cjs')).resolve('@modelcontextprotocol/sdk/server/mcp.js'));
  app=await _electron.launch({executablePath:require('electron'),args:[base,'--core-user-data='+profile,'--use-mock-keychain']});
  const page=await app.firstWindow();await page.getByRole('button',{name:'数据库',exact:true}).click();
  assert.equal(page.url(),pathToFileURL(await realpath(path.join(slot,'renderer/index.html'))).href);
  console.log(JSON.stringify({base:prior.version,update:pkg.version,slot:'a',nativeHost:process.platform,externalSdk:false,notices:notices.length,window:'数据库'}));
}finally{
  try{await app?.close();}finally{process.chdir(repo);await rm(root,{recursive:true,force:true});}
}
