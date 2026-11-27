import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFile,realpath,stat} from 'node:fs/promises';
import path from 'node:path';
import {signalProcessGroup} from './service-shell';
import type {ScriptRun} from '../contracts/database-access';

export async function scriptLocation(directory:string,script:string,args:string[]){
  if(!path.isAbsolute(directory)||path.isAbsolute(script)||[directory,script,...args].some(s=>/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(s)))
    throw new Error('请提供本机绝对工作目录、相对脚本路径和可显示的参数。');
  const cwd=await realpath(directory);
  const file=await realpath(path.resolve(cwd,script));
  const relative=path.relative(cwd,file);
  if(relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative)
    ||!['.js','.mjs','.cjs'].includes(path.extname(file))||!(await stat(file)).isFile())
    throw new Error('请选择工作目录内的 Node.js 脚本。');
  return {cwd,script:relative};
}

export async function scriptSnapshot(directory:string,script:string,args:string[]){
  const location=await scriptLocation(directory,script,args);
  const bytes=await readFile(path.join(location.cwd,location.script));
  const source=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
  return {...location,source,sourceHash:createHash('sha256').update(bytes).digest('hex')};
}

// Check the bytes Node will actually evaluate, keeping the real entry path and module resolution.
function verifyEntryModule(hash:string){
  const preload=`import {registerHooks} from 'node:module';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
const entry=pathToFileURL(process.argv[1]).href;
const hook=registerHooks({load(url,context,nextLoad){
  const loaded=nextLoad(url,context);
  if(url!==entry || !loaded.source || createHash('sha256').update(loaded.source).digest('hex')!==${JSON.stringify(hash)})
    throw new Error('入口脚本已更改，请重新申请运行。');
  hook.deregister();
  return loaded;
}});`;
  return 'data:text/javascript,'+encodeURIComponent(preload);
}

export async function runDatabaseScript(run:ScriptRun,uri:string,signal:AbortSignal,onStarted:()=>void){
  const location=await scriptLocation(run.cwd,run.script,run.args);
  if(location.cwd!==run.cwd||location.script!==run.script)throw new Error('脚本位置已改变，请重新申请。');
  signal.throwIfAborted();
  const password=new URL(uri).password;
  const redact=(text:string)=>text.replaceAll(uri,'[只读连接串]').replaceAll(password,'[已隐藏]');
  const grouped=process.platform!=='win32';
  if(!run.sourceHash)throw new Error('缺少已批准的入口脚本版本。');
  const child=spawn(process.execPath,['--import',verifyEntryModule(run.sourceHash),'--',path.resolve(run.cwd,run.script),...run.args],{
    cwd:run.cwd,env:{PATH:process.env.PATH,ELECTRON_RUN_AS_NODE:'1',DATABASE_URL:uri},
    detached:grouped,stdio:['ignore','pipe','pipe'],
  });
  child.once('spawn',onStarted);
  const kill=()=>{
    if(child.pid){
      if(grouped)signalProcessGroup(child.pid,'SIGKILL');
      else child.kill('SIGKILL');
    }
    // Detached descendants may still own their copies of these pipe descriptors.
    child.stdout.destroy();
    child.stderr.destroy();
  };
  signal.addEventListener('abort',kill,{once:true});
  let overflow=false;
  function capture(stream:typeof child.stdout){
    const chunks:Buffer[]=[];
    let size=0;
    stream.on('data',(chunk:Buffer)=>{
      if(overflow)return;
      size+=chunk.length;
      if(size>1024*1024){overflow=true;kill();return;}
      chunks.push(chunk);
    });
    return ()=>redact(Buffer.concat(chunks).toString('utf8'));
  }
  const stdout=capture(child.stdout),stderr=capture(child.stderr);
  try{
    const exitCode=await new Promise<number|null>((resolve,reject)=>{
      child.once('error',reject);
      child.once('close',resolve);
    });
    if(overflow)throw new Error('脚本输出超过 1 MiB。');
    if(exitCode===null&&!signal.aborted)throw new Error('脚本中断或无法启动。');
    return {exitCode,stdout:stdout(),stderr:stderr()};
  }finally{signal.removeEventListener('abort',kill);}
}
