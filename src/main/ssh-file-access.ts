import {createHash} from 'node:crypto';
import {access,mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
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
