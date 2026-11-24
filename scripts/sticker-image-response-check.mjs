import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {readFile} from 'node:fs/promises';
import {Readable} from 'node:stream';
import {build} from 'esbuild';

// Exercise the real download policy with an in-memory provider and CDN transport.
const png=await readFile('src/renderer/assets/journal/tabby.png');
const requests=[];
let resolved='8.8.8.8';
const ports={
  dns:{lookup:async()=>[{address:resolved,family:4}]},
  cdn:{get(url,options,receive){
    options.lookup(url.hostname,{},(err,address,family)=>{
      assert.ifError(err);requests.push([url.hostname,address,family]);
      const message=Readable.from([png]);
      Object.assign(message,{statusCode:200,headers:{}});receive(message);
    });
    return new EventEmitter();
  }},
  provider:{fetchHttpResponse:async()=>new Response(png)},
};
const bundle=await build({entryPoints:['src/main/sticker-image-response.ts'],bundle:true,platform:'node',format:'cjs',write:false,
  plugins:[{name:'in-memory-image-network',setup(build){
    for(const [filter,path] of [[/^node:dns\/promises$/,'dns'],[/^node:https?$/,'cdn'],[/^\.\/chatgpt-auth$/,'provider']])
      build.onResolve({filter},()=>({path:'fixture:'+path,external:true}));
  }}]});
const module={exports:{}};
const {createRequire}=await import('node:module');
const normal=createRequire(import.meta.url);
new Function('require','module','exports',bundle.outputFiles[0].text)(
  id=>id.startsWith('fixture:')?ports[id.slice(8)]:normal(id),module,module.exports);
const {downloadedSticker,boundedImageBody}=module.exports;
const provider=new URL('https://images.example.test/v1');
const cdn=new URL('https://cdn.example.test/image');
const signal=new AbortController().signal;
const expected='data:image/png;base64,'+png.toString('base64');
assert.equal(await downloadedSticker(cdn,provider,undefined,signal),expected);
assert.deepEqual(requests,[[cdn.hostname,resolved,4]]);
resolved='127.0.0.1';
await assert.rejects(downloadedSticker(cdn,provider,undefined,signal),/内网/);
assert.equal(requests.length,1);
let cancelled=false;
const stream=new ReadableStream({pull(controller){controller.enqueue(new Uint8Array(32));},cancel(){cancelled=true;}});
await assert.rejects(boundedImageBody(new Response(stream),64),/过大/);
assert.ok(cancelled);
console.log('Public CDN address bound to transport, private destination refused, image preserved, oversized stream cancelled.');
