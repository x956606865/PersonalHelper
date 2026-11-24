import { RemoteShell } from './terminal-remote-shell';
import { tunnelRequestSchema, type SshTunnel, type TunnelRequest } from '../contracts/ssh-tunnel';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { once } from 'node:events';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { sshHostSchema, sshLabel, type SshHost } from '../contracts/ssh';

const run = promisify(execFile);
const quote = (s:string) => "'" + s.replaceAll("'", "'\\''") + "'";
export class SshConnection extends RemoteShell {
  private readonly dir:string;
  private readonly socket:string;
  private readonly options:string[];
  private readonly tunnels=new Map<number,SshTunnel>();
  private readonly changingPorts=new Set<number>();
  private passwordServer?:Server;
  constructor(private readonly host:SshHost, hook:string) {
    super(sshLabel(host),hook,'/usr/bin/ssh',process.env,'ssh');
    sshHostSchema.parse(host);
    this.dir=mkdtempSync('/tmp/reipanel-ssh-');
    this.socket=join(this.dir,'mux');
    this.options=[...(host.config ? ['-F',host.config] : []),...(host.port ? ['-p',String(host.port)] : [])];
    if (host.auth?.method === 'key') {
      this.options.push('-o','PreferredAuthentications=publickey','-o','IdentitiesOnly=yes','-i',host.auth.identity);
      if (host.auth.certificate) this.options.push('-o','CertificateFile="'+host.auth.certificate.replaceAll('%','%%').replace(/["\\]/g,'\\$&')+'"');
    } else if (host.auth?.method === 'password') {
      this.options.push('-o','PreferredAuthentications=password','-o','PasswordAuthentication=yes','-o','NumberOfPasswordPrompts=1','-o','BatchMode=no');
    }
  }
  async passwordEnvironment(secret:string) {
    const server = createServer(socket => {
      socket.on('error',() => {});
      socket.end(secret+'\n');
      secret = '';
      server.close();
    });
    this.passwordServer = server;
    server.listen(join(this.dir,'password'));
    await once(server,'listening');
    return {SSH_ASKPASS:join(dirname(this.hook),'ssh-askpass'),SSH_ASKPASS_REQUIRE:'force',REIPANEL_SSH_AUTH_DIR:this.dir};
  }
  bindPasswordProcess(pid:number) {
    if (this.passwordServer) writeFileSync(join(this.dir,'pid'),String(pid),{mode:0o600});
  }
  close() { if (this.passwordServer?.listening) this.passwordServer.close(); rmSync(this.dir,{force:true,recursive:true}); }
  args(cwd?:string) {
    const script=this.integration(cwd);
    return [...this.options,'-M','-S',this.socket,'-o','ControlPersist=no','-o','ServerAliveInterval=30','-o','ServerAliveCountMax=3','-tt','--',this.host.target,'sh -c '+quote(script)];
  }
  databaseForward(host:string,port:number) {
    const destination=host.includes(':') ? '['+host+']' : host;
    const socket=join(this.dir,'.s.PGSQL.'+port);
    const args=[...this.options,'-N','-T','-S','none','-o','ExitOnForwardFailure=yes','-o','StrictHostKeyChecking=yes',
      '-o','ConnectTimeout=8','-o','ServerAliveInterval=5','-o','ServerAliveCountMax=2'];
    if(this.host.auth?.method!=='password') args.push('-o','BatchMode=yes');
    return {directory:this.dir,socket,args:[...args,'-L',socket+':'+destination+':'+port,'--',this.host.target]};
  }
  async tunnelRequest(input:TunnelRequest):Promise<SshTunnel[]> {
    const parsed=tunnelRequestSchema.safeParse(input);
    if(!parsed.success) throw new Error('请输入有效的目标主机和 1 到 65535 之间的端口。');
    const request=parsed.data;
    const list=()=>[...this.tunnels.values()].sort((a,b)=>a.localPort-b.localPort);
    if(request.action==='list') return list();
    const port=request.action==='start' ? request.rule.localPort : request.localPort;
    const existing=this.tunnels.get(port);
    if(this.changingPorts.has(port)) throw new Error('此端口的操作正在进行。');
    if(request.action==='remove') {
      if(existing?.running) throw new Error('请先停止隧道。');
      this.tunnels.delete(port);
      return list();
    }
    const starting=request.action==='start';
    const rule=starting ? request.rule : existing;
    if(!rule || (!starting && !existing?.running)) return list();
    if(starting && existing?.running) throw new Error('该端口已有转发。');
    const host=rule.host.includes(':') ? '['+rule.host+']' : rule.host;
    const spec='127.0.0.1:'+port+':'+host+':'+rule.remotePort;
    this.changingPorts.add(port);
    try {
      await run('/usr/bin/ssh',['-F','/dev/null','-S',this.socket,'-O',starting?'forward':'cancel','-L',spec,'--',this.host.target],{timeout:10000});
      this.tunnels.set(port,{...rule,running:starting});
    } catch (error) {
      const diagnostic=(error as {stderr?:string}).stderr?.trim();
      throw new Error((starting?'启动转发失败':'停止转发失败')+(diagnostic?' · '+diagnostic:'，请检查 SSH 连接。'));
    } finally { this.changingPorts.delete(port); }
    return list();
  }
  protected channel(command:string,tty=false) {
    // A missing master must fail, never reconnect to a different endpoint.
    return ['-F','/dev/null','-S',this.socket,'-o','ProxyCommand=/usr/bin/false','-o','BatchMode=yes',tty ? '-tt' : '-T','--',this.host.target,command];
  }
}
