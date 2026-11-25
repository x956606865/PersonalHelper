import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { sshEndpoint, sshHostSchema, type SshHost } from '../contracts/ssh';

class ChangedEndpoint extends Error {}

export class SshPasswords {
  constructor(private readonly directory:string) {}
  private file(id:string) { return join(this.directory,z.uuid().parse(id)); }
  async save(profile:SshHost,password:string) {
    const host = sshHostSchema.parse(profile);
    if (typeof password !== 'string' || !password || /[\r\n\0]/.test(password) || Buffer.byteLength(password)>1022)
      throw new Error('请输入有效的 SSH 密码。');
    const {safeStorage} = require('electron') as typeof import('electron');
    const encrypted = await safeStorage.encryptStringAsync(JSON.stringify({endpoint:sshEndpoint(host),password}));
    await mkdir(this.directory,{recursive:true,mode:0o700});
    const id = randomUUID();
    await writeFile(this.file(id),encrypted,{flag:'wx',mode:0o600});
    if (host.auth?.method !== 'password') return id;
    // Open panes and saved layouts keep referring to the same credential after rotation.
    const existing = host.auth.credential;
    try {
      await this.read(host,existing);
    }catch(error){
      // A gateway address can change after the target password was saved.
      // Keep that old credential scoped to its route and return the newly entered one.
      if(error instanceof ChangedEndpoint)return id;
      if((error as NodeJS.ErrnoException).code!=='ENOENT'){await this.forget(id);throw error;}
    }
    try{await rename(this.file(id),this.file(existing));return existing;}
    finally{await this.forget(id);}
  }
  async load(host:SshHost,id:string):Promise<string> {
    try { return await this.read(host,id); }
    catch(error) {
      if ((error as NodeJS.ErrnoException).code==='ENOENT') throw new Error('找不到保存的密码，请编辑 SSH 连接并重新输入。');
      throw error;
    }
  }
  private async read(host:SshHost,id:string):Promise<string> {
    const {safeStorage} = require('electron') as typeof import('electron');
    const bytes = await readFile(this.file(id));
    const decrypted = await safeStorage.decryptStringAsync(bytes);
    const secret = JSON.parse(decrypted.result);
    if (secret.endpoint !== sshEndpoint(host) || typeof secret.password !== 'string') throw new ChangedEndpoint('连接地址已改变，请重新保存密码。');
    return secret.password;
  }
  async forget(id:string) { await rm(this.file(id),{force:true}); }
}
