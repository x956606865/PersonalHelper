import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import tls from 'node:tls';
import {fileURLToPath} from 'node:url';

// A TLS front end on the remote Docker network requires SNI before forwarding to PostgreSQL.
if(process.argv[2]==='serve'){
  const context=tls.createSecureContext({key:await readFile('/tmp/key'),cert:await readFile('/tmp/cert')});
  const server=net.createServer(socket=>{
    socket.on('error',()=>{});
    socket.once('data',preface=>{
      if(preface.toString('hex')!=='0000000804d2162f'){console.log('plaintext');socket.destroy();return;}
      socket.write('S');
      const secure=new tls.TLSSocket(socket,{isServer:true,secureContext:context,
        SNICallback:(name,done)=>{console.log('sni '+name);done(null,context);}});
      secure.on('error',()=>socket.destroy());
      secure.on('secure',()=>{
        if(!secure.servername){socket.destroy();return;}
        if(secure.servername==='auth-db'){
          secure.once('data',()=>{
            const fields=Buffer.from('SFATAL\0C28000\0Mfixture authentication refused\0\0');
            const header=Buffer.alloc(5);header.write('E');header.writeInt32BE(fields.length+4,1);
            secure.end(Buffer.concat([header,fields]));
          });
          return;
        }
        const pg=net.connect(5432,'db-internal');pg.on('error',()=>secure.destroy());
        secure.on('close',()=>pg.destroy());secure.pipe(pg).pipe(secure);
      });
    });
  });
  server.listen(5432,'0.0.0.0',()=>console.log('ready'));
}

export function start(root,network,container,docker){
  const pem=path.join(root,'db-test.crt'),key=path.join(root,'db-test.key');
  execFileSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=tls-db',
    '-addext','subjectAltName=DNS:tls-db','-keyout',key,'-out',pem],{stdio:'ignore'});
  const proxy=container('tls',['--network',network,...['tls-db','wrong-db','auth-db'].flatMap(name=>['--network-alias',name]),
    'reipanel-ssh-draft-smoke:local','sh','-c','while [ ! -s /tmp/proxy.mjs ]; do sleep 0.1; done; exec node /tmp/proxy.mjs serve']);
  for(const [file,dest] of [[pem,'cert'],[key,'key'],[fileURLToPath(import.meta.url),'proxy.mjs']])docker('cp',file,proxy+':/tmp/'+dest);
  return {proxy,pem};
}
export async function exercise(page,proxy,docker,password){
  const run=(host,tls)=>page.evaluate(async ({host,tls,password})=>{
    const api=window.reiPanel.database;
    const remote=(await api.request({kind:'list'})).profiles.find(p=>p.ssh);
    try{return (await api.request({kind:'test',profile:{...remote,host,tls},password})).kind;}
    catch(error){return error.message;}
  },{host,tls,password});
  assert.equal(await run('tls-db',true),'ok');
  assert.match(await run('wrong-db',true),/does not match|altnames/);
  assert.match(await run('auth-db','prefer'),/fixture authentication refused/);
  assert.deepEqual(docker('logs',proxy).trim().split('\n'),['ready','sni tls-db','sni wrong-db','sni auth-db']);
  console.log('PASS SSH + TLS: remote proxy observed all three DNS names, bad certificate rejected, authentication refusal had zero plaintext retries.');
}
