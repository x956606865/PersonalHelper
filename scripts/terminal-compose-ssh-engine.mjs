import {execFileSync} from 'node:child_process';
import http from 'node:http';
import path from 'node:path';

export function installComposeCli({docker,container,root,remoteExec}){
  const cliImage=docker('create','docker:29-cli');
  try {
    remoteExec('mkdir','-p','/usr/local/libexec/docker/cli-plugins');
    for(const binary of ['/usr/local/bin/docker','/usr/local/libexec/docker/cli-plugins/docker-compose']){
      const copy=path.join(root,path.basename(binary));
      docker('cp',cliImage+':'+binary,copy);
      docker('cp',copy,container+':'+binary);
    }
  }finally{docker('rm',cliImage);}
}

export function sshEngine({docker,root,port,config,remoteExec},ids,label,fixtureAccess){
  const socketPath=docker('context','inspect','--format','{{.Endpoints.docker.Host}}').replace(/^unix:\/\//,'');

  // By default only fixture reads and setup starts are forwarded. A scenario can allow its own fixture operations.
  const denied=[];
  let starting=false;
  const relay=http.createServer(async(req,res)=>{
    const url=new URL(req.url,'http://docker');
    const route=url.pathname.replace(/^\/v[\d.]+/,'');
    if(route==='/containers/json'){
      const filters=JSON.parse(url.searchParams.get('filters') ?? '{}');
      const labels=Array.isArray(filters.label)?filters.label:Object.keys(filters.label ?? {});
      filters.label=[...new Set([...labels,label])];
      url.searchParams.set('filters',JSON.stringify(filters));
    }
    const containerId=/^\/containers\/([0-9a-f]+)\/(?:json|logs)$/.exec(route)?.[1];
    const read=['GET','HEAD'].includes(req.method) && (['/_ping','/version','/info','/containers/json'].includes(route) || ids.has(containerId));
    const start=starting && req.method==='POST' && ids.has(/^\/containers\/([0-9a-f]+)\/start$/.exec(route)?.[1]);
    const extra=!read && !start && await fixtureAccess?.(req,url,route);
    if(!read && !start && !extra){
      denied.push([req.method,route]);res.writeHead(403);res.end();return;
    }
    const body=extra?.body,headers={...req.headers};
    if(body){delete headers['transfer-encoding'];headers['content-length']=String(Buffer.byteLength(body));}
    const upstream=http.request({socketPath,path:url.pathname+url.search,method:req.method,headers},reply=>{
      res.writeHead(reply.statusCode,reply.headers);reply.pipe(res);
    });
    upstream.on('error',()=>{res.writeHead(502);res.end();});upstream.end(body);
  });
  const socket=path.join(root,'docker.sock'),control=path.join(root,'ssh-control');
  const ssh=(...args)=>execFileSync('ssh',['-F',config,'-p',String(port),'-S',control,...args],{stdio:['ignore','ignore','inherit']});
  return {
    denied,
    async startFixtures(fn){starting=true;try{await fn();}finally{starting=false;}},
    async start(){
      await new Promise((resolve,reject)=>relay.once('error',reject).listen(socket,resolve));
      ssh('-fNT','-M','-o','ExitOnForwardFailure=yes','-R','127.0.0.1:23750:'+socket,'fixture');
      remoteExec('su','tester','-c','docker context create ssh-qa --docker host=tcp://127.0.0.1:23750 && docker context use ssh-qa');
    },
    close(){
      try{ssh('-O','exit','fixture');}finally{relay.close();}
    }
  };
}
