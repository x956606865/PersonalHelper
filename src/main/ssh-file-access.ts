import {createHash,randomUUID} from 'node:crypto';
import {access,mkdir,readFile,rename,rm,stat,writeFile} from 'node:fs/promises';
import {dirname,join} from 'node:path';
import type {SshFileKind,SshHost} from '../contracts/ssh';

interface SshFile {kind:SshFileKind;path:string}
export class SshFileAccess {
  constructor(private readonly directory:string){}
  private marker({kind,path}:SshFile) {
    return join(this.directory,kind+'-'+createHash('sha256').update(path).digest('hex'));
  }
  async remember(file:SshFile) {
    await mkdir(this.directory,{recursive:true,mode:0o700});
    await writeFile(this.marker(file),'',{mode:0o600});
  }
  async storeKeys(host:SshHost) {
    if(host.auth?.method!=='key')return host;
    const copy=async(kind:'identity'|'certificate',source:string)=>{
      const info=await stat(source);
      if(!info.isFile())throw new Error('请选择 SSH 私钥或证书文件。');
      if(info.size>256*1024)throw new Error('SSH 私钥或证书文件不能超过 256 KiB。');
      const data=await readFile(source);
      if(!data.length)throw new Error('SSH 凭据文件为空，请重新选择。');
      const digest=createHash('sha256').update(data).digest('hex');
      const directory=join(dirname(this.directory),'ssh-key-files');
      await mkdir(directory,{recursive:true,mode:0o700});
      const destination=join(directory,digest+(kind==='identity'?'.key':'-cert.pub'));
      if(source!==destination){
        const temp=join(directory,randomUUID()+'.tmp');
        try{
          await writeFile(temp,data,{mode:0o600,flag:'wx'});
          await rename(temp,destination);
        }finally{await rm(temp,{force:true});}
      }
      await this.remember({kind,path:destination});
      return destination;
    };
    const identity=await copy('identity',host.auth.identity);
    const certificate=host.auth.certificate?await copy('certificate',host.auth.certificate):undefined;
    return {...host,auth:{method:'key' as const,identity,certificate}};
  }
  async authorize(host:SshHost,confirm:(files:SshFile[])=>Promise<boolean>) {
    const requested:SshFile[]=[];
    if(host.config)requested.push({kind:'config',path:host.config});
    if(host.auth?.method==='key'){
      requested.push({kind:'identity',path:host.auth.identity});
      if(host.auth.certificate)requested.push({kind:'certificate',path:host.auth.certificate});
    }
    const missing:SshFile[]=[];
    for(const file of requested){
      try{await access(this.marker(file));}
      catch(error){
        if((error as NodeJS.ErrnoException).code!=='ENOENT')throw error;
        missing.push(file);
      }
    }
    if(!missing.length)return;
    if(!await confirm(missing))throw new Error('已取消使用 SSH 文件。');
    await Promise.all(missing.map(file=>this.remember(file)));
  }
}
