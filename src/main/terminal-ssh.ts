import { RemoteShell } from './terminal-remote-shell';
import { tunnelRequestSchema, type SshTunnel, type TunnelRequest } from '../contracts/ssh-tunnel';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { once } from 'node:events';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { sshEndpoint, sshHostSchema, sshLabel, type SshHost } from '../contracts/ssh';

const run = promisify(execFile);
const quote = (s:string) => "'" + s.replaceAll("'", "'\\''") + "'";
function sshOptions(host:SshHost) {
  const options=[...(host.config ? ['-F',host.config] : []),...(host.port ? ['-p',String(host.port)] : [])];
  if (host.auth?.method === 'key') {
    options.push('-o','PreferredAuthentications=publickey','-o','IdentitiesOnly=yes','-i',host.auth.identity);
    if (host.auth.certificate) options.push('-o','CertificateFile="'+host.auth.certificate.replaceAll('%','%%').replace(/["\\]/g,'\\$&')+'"');
  } else if (host.auth?.method === 'password') {
    options.push('-o','PreferredAuthentications=password','-o','PasswordAuthentication=yes','-o','NumberOfPasswordPrompts=1','-o','BatchMode=no');
  }
  return options;
}

export class SshConnection extends RemoteShell {
  private readonly dir:string;
  private readonly socket:string;
  private readonly options:string[];
  private readonly tunnels=new Map<number,SshTunnel>();
  private readonly changingPorts=new Set<number>();
  private readonly passwordServers:Server[]=[];
  private paneClosed=false;
  private channels=0;
  constructor(private readonly host:SshHost, hook:string) {
    super(sshLabel(host),hook,'/usr/bin/ssh',process.env,'ssh');
    sshHostSchema.parse(host);
    this.dir=mkdtempSync('/tmp/reipanel-ssh-');
    this.socket=join(this.dir,'mux');
    this.options=sshOptions(host);
    if(host.jump){
      this.options.unshift('-o','ProxyCommand='+join(this.dir,'via-jump')+" '%h' '%p'");
    }
  }
  async prepareJump(password?:string) {
    const jump=this.host.jump;
    if(!jump)return;
    const directory=join(this.dir,'hop');
    mkdirSync(directory,{mode:0o700});
    const env=password===undefined ? undefined : await this.passwordEnvironment(password,directory);
    const args=sshOptions(jump).map(quote).join(' ');
    const target=quote(jump.target);
    const log=quote(join(directory,'stderr'));
    const stage=quote(join(directory,'failure'));
    // The proxy's stdin and stdout carry the target's SSH protocol, never shell input.
    // Record the actual proxy ssh PID before exec so only its askpass can use this credential.
    const execProxy=quote('printf "%s\\n" "$$" > '+quote(join(directory,'pid'))+'; exec "$@"');
    const script=[
      '#!/bin/sh',
      // The proxy carries the master's transport. Closing the original PTY sends HUP to its
      // process group; the master closes the protocol pipes itself when the last channel ends.
      "trap '' HUP",
      'unset REIPANEL_SSH_AUTH_DIR SSH_ASKPASS_REQUIRE SSH_ASKPASS',
      ...Object.entries(env ?? {}).map(([k,v])=>'export '+k+'='+quote(v)),
      'destination=$1; case "$destination" in "["*"]") destination=${destination#?}; destination=${destination%?};; esac',
      'LC_ALL=C /bin/sh -c '+execProxy+' -- /usr/bin/ssh -S none -o ConnectTimeout=10 '+args+' -W "[$destination]:$2" -- '+target+' 2>'+log,
      'status=$?',
      'if [ "$status" != 0 ]; then',
      '  if /usr/bin/grep -q "Bad stdio forwarding specification" '+log+'; then echo address > '+stage,
      '  elif /usr/bin/grep -Eq "stdio forwarding failed|open failed:" '+log+'; then echo target > '+stage+'; else echo jump > '+stage+'; fi',
      'fi',
      'cat '+log+' >&2',
      'exit "$status"',
    ];
    writeFileSync(join(this.dir,'via-jump'),script.join('\n')+'\n',{mode:0o700});
  }
  jumpFailure() {
    if(!this.host.jump)return;
    try{
      const stage=readFileSync(join(this.dir,'hop','failure'),'utf8').trim();
      const via=sshLabel(this.host.jump);
      if(stage==='address')return '目标地址或端口格式无效 · '+sshLabel(this.host);
      return stage==='jump'?'无法连接跳板机 · '+via:'跳板机 '+via+' 无法连接目标 · '+sshLabel(this.host);
    }catch{return;}
  }
  async passwordEnvironment(secret:string,directory=this.dir) {
    const server = createServer(socket => {
      socket.on('error',() => {});
      socket.end(secret+'\n');
      secret = '';
      server.close();
    });
    this.passwordServers.push(server);
    server.listen(join(directory,'password'));
    await once(server,'listening');
    return {SSH_ASKPASS:join(dirname(this.hook),'ssh-askpass'),SSH_ASKPASS_REQUIRE:'force',REIPANEL_SSH_AUTH_DIR:directory};
  }
  bindPasswordProcess(pid:number) {
    if (this.host.auth?.method==='password') writeFileSync(join(this.dir,'pid'),String(pid),{mode:0o600});
  }
  // The interactive client and background commands share authentication, but own separate channels.
  get transferEndpoint() {
    return JSON.stringify([sshEndpoint(this.host),this.host.id,this.host.auth,this.host.jump?.auth]);
  }
  async transportAvailable() {
    try {
      await run(this.binary,['-F','/dev/null','-S',this.socket,'-O','check','--',this.host.target],{timeout:3000});
      return true;
    } catch { return false; }
  }
  retainTransport() {
    this.channels++;
    return ()=>{this.channels--;if(this.paneClosed && !this.channels)this.dispose();};
  }
  private dispose() {
    this.closePersistent();
    const remove=()=>rmSync(this.dir,{force:true,recursive:true});
    if(existsSync(this.socket)) {
      execFile('/usr/bin/ssh',['-F','/dev/null','-S',this.socket,'-O','exit','--',this.host.target],{timeout:3000},remove);
    }else remove();
  }
  close() {
    this.closePersistent();
    for(const server of this.passwordServers)if(server.listening)server.close();
    if(this.paneClosed)return;
    this.paneClosed=true;
    if(!this.channels){this.dispose();return;}
    // Port forwards belong to the pane even while an independent job is still running.
    for(const rule of this.tunnels.values())if(rule.running)void this.tunnelRequest({action:'stop',localPort:rule.localPort}).catch(()=>{});
  }
  args(cwd?:string) {
    const script=this.integration(cwd);
    return [...this.options,'-M','-S',this.socket,'-o','ControlPersist=15s','-o','ServerAliveInterval=30','-o','ServerAliveCountMax=3','-tt','--',this.host.target,'sh -c '+quote(script)];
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
