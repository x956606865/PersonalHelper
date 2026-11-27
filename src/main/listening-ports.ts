import {isIPv4} from 'node:net';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import type {ListeningPort} from '../contracts/listening-port';
import type {RemoteShell} from './terminal-remote-shell';

function endpoint(value:string) {
  const split=value.lastIndexOf(':');
  if(split<1)return;
  const port=Number(value.slice(split+1));
  if(!Number.isInteger(port) || port<1 || port>65535)return;
  const address=value.slice(0,split).replace(/^\[(.*)\]$/,'$1');
  const [ip,scope]=address.split('%');
  return {address:scope && ip && isIPv4(ip)?ip:address,port};
}

export function parseLsofSockets(output:string) {
  const rows:{address:string;port:number;pid:number;process:string;user:string}[]=[];
  let pid=0,process='',user='',family='';
  for(const line of output.split('\n')){
    const value=line.slice(1);
    switch(line[0]){
      case 'p': pid=Number(value);process='';user='';family='';break;
      case 'c': process=value;break;
      case 'L': user=value;break;
      case 't': family=value;break;
      case 'n': {
        const socket=endpoint(value);
        if(!socket || !Number.isInteger(pid) || pid<1)break;
        if(socket.address==='*' && family==='IPv4')socket.address='0.0.0.0';
        if(socket.address==='*' && family==='IPv6')socket.address='::';
        rows.push({...socket,pid,process,user});
        break;
      }
    }
  }
  return rows;
}

function linuxSockets(output:string,format:'ss'|'netstat') {
  const rows:ListeningPort[]=[];
  for(const line of output.split('\n')){
    const fields=line.trim().split(/\s+/);
    if(format==='ss' ? fields[0]!=='LISTEN' : fields[5]!=='LISTEN')continue;
    const socket=endpoint(fields[3] ?? '');
    if(!socket)continue;
    if(format==='ss'){
      const owners=[...line.matchAll(/\("([^"]+)",pid=(\d+)/g)];
      if(owners.length){
        for(const owner of owners)rows.push({...socket,process:owner[1]!,pid:Number(owner[2])});
        continue;
      }
    }else{
      const owner=/^\s*\S+\s+\d+\s+\d+\s+\S+\s+\S+\s+LISTEN\s+(\d+)\/(\S+)/.exec(line);
      if(owner){rows.push({...socket,pid:Number(owner[1]),process:owner[2]!.split('/').pop()!});continue;}
    }
    rows.push({...socket,process:null,pid:null});
  }
  return rows;
}

const run=promisify(execFile);
const inspectRemote=`
export LC_ALL=C
if command -v ss >/dev/null; then
  echo ss
  exec ss -Hltnp
elif [ "$(uname -s)" = Linux ] && command -v netstat >/dev/null; then
  echo netstat
  exec netstat -lntp
elif command -v lsof >/dev/null; then
  echo lsof
  exec lsof -nP -iTCP -sTCP:LISTEN -FpcLtn
fi
echo '主机缺少 ss、netstat 或 lsof。' >&2
exit 2`;

export async function listListeningPorts(remote?:Pick<RemoteShell,'readFileNames'>):Promise<ListeningPort[]> {
  let output:string;
  try {
    output=remote ? await remote.readFileNames(inspectRemote,[])
      : 'lsof\n'+(await run('/usr/sbin/lsof',['-nP','-iTCP','-sTCP:LISTEN','-FpcLtn'],{timeout:10000,maxBuffer:4*1024*1024})).stdout;
  } catch(reason){
    const err=reason as {code?:number;stdout?:string;stderr?:string};
    if(err.code!==1 || err.stderr?.trim() || (remote && !err.stdout?.startsWith('lsof\n')))
      throw new Error(err.stderr?.trim().slice(-500) || '读取监听端口失败，请检查当前主机后重试。');
    output=(remote?'':'lsof\n')+(err.stdout ?? '');
  }
  const split=output.indexOf('\n'), format=output.slice(0,split), data=output.slice(split+1);
  let rows:ListeningPort[];
  if(format==='lsof')rows=parseLsofSockets(data).map(({address,port,process,pid})=>({address,port,process,pid}));
  else if(format==='ss' || format==='netstat')rows=linuxSockets(data,format);
  else throw new Error('无法识别主机返回的监听端口列表。');
  const unique=new Map(rows.map(row=>[JSON.stringify([row.port,row.address,row.pid]),row]));
  return [...unique.values()].sort((a,b)=>a.port-b.port || a.address.localeCompare(b.address) || (a.pid ?? 0)-(b.pid ?? 0));
}
