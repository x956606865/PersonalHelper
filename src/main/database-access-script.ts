import {execFile} from 'node:child_process';
import {realpath,stat} from 'node:fs/promises';
import path from 'node:path';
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

export async function runDatabaseScript(run:ScriptRun,uri:string,signal:AbortSignal,onStarted:()=>void){
  const location=await scriptLocation(run.cwd,run.script,run.args);
  if(location.cwd!==run.cwd||location.script!==run.script)throw new Error('脚本位置已改变，请重新申请。');
  signal.throwIfAborted();
  const password=new URL(uri).password;
  const redact=(text:string)=>text.replaceAll(uri,'[只读连接串]').replaceAll(password,'[已隐藏]');
  return new Promise<Pick<ScriptRun,'exitCode'|'stdout'|'stderr'>>((resolve,reject)=>{
    const child=execFile(process.execPath,['--',path.resolve(run.cwd,run.script),...run.args],{
      cwd:run.cwd,env:{PATH:process.env.PATH,ELECTRON_RUN_AS_NODE:'1',DATABASE_URL:uri},
      signal,encoding:'utf8',maxBuffer:1024*1024,
    },(error,stdout,stderr)=>{
      if(error && typeof error.code!=='number'){
        reject(new Error(error.code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER'?'脚本输出超过 1 MiB。':'脚本中断或无法启动。'));return;
      }
      resolve({exitCode:typeof error?.code==='number'?error.code:0,stdout:redact(stdout),stderr:redact(stderr)});
    });
    child.once('spawn',onStarted);
    child.stdin?.end();
  });
}
