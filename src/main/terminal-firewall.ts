import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {firewallRequestSchema, type FirewallRequest, type FirewallSnapshot} from '../contracts/terminal-firewall';
import type {RemoteShell} from './terminal-remote-shell';

const execute = promisify(execFile);

// All rule arguments are positional parameters on the remote host. Delete by
// specification, so another administrator reordering the list cannot retarget it.
const inspect = String.raw`
set -eu
export PATH=/usr/sbin:/usr/bin:/sbin:/bin LC_ALL=C
action=$1 port=$2 protocol=$3 source=$4 sshport=$5
installed=''
have() { command -v "$1" >/dev/null 2>&1; }
fail() { echo "$1" >&2; exit 1; }
ufw_status='' zones='' added=''
if have ufw; then installed=UFW; ufw_status=$(ufw status verbose); fi
if have firewall-cmd; then
  installed="$installed firewalld"
  if firewall-cmd --state >/dev/null 2>&1; then
    default_zone=$(firewall-cmd --get-default-zone)
    active_zones=$(firewall-cmd --get-active-zones)
    names=$(printf '%s\n' "$default_zone" "$active_zones" | awk '/^[^[:space:]]/ && !seen[$1]++ {print $1}')
    zones="默认区域 · $default_zone"
    for name in $names; do
      zone=$(firewall-cmd --zone="$name" --list-all)
      zones="$zones

$zone"
    done
    if policies=$(firewall-cmd --get-active-policies 2>/dev/null); then
      names=$(printf '%s\n' "$policies" | awk '/^[^[:space:]]/ {print $1}')
      for name in $names; do
        policy=$(firewall-cmd --info-policy="$name")
        zones="$zones

$policy"
      done
    fi
    direct=$(firewall-cmd --direct --get-all-rules)
    if [ -n "$direct" ]; then zones="$zones

$direct"; fi
  else
    rc=$?
    [ "$rc" -eq 252 ] || fail '无法确定 firewalld 的运行状态，请检查 D-Bus 和服务。'
  fi
fi
if have nft; then installed="$installed nftables"; fi
active=no
case "$ufw_status" in 'Status: active'*) active=yes;; esac
if [ "$action" != status ]; then
  [ "$active" = yes ] && [ -z "$zones" ] || fail 'UFW 状态已改变，请刷新规则。'
  if [ "$action" = remove ] && [ "$protocol" = tcp ] && { [ -z "$sshport" ] || [ "$port" = "$sshport" ]; }; then fail '此端口承载当前 SSH 连接。'; fi
  # UFW stores network addresses and compresses IPv6 before matching rules.
  if [ "$source" != any ]; then
    source=$(python3 -c '
import ipaddress, sys
network = ipaddress.ip_network(sys.argv[1], strict=False)
print(network.network_address if network.prefixlen == network.max_prefixlen else network)
' "$source") || fail '无法解析来源网络地址。'
  fi
  if [ "$source" = any ]; then set -- "$port/$protocol"; else set -- from "$source" to any port "$port" proto "$protocol"; fi
  configured=$(ufw show added)
  if [ "$action" = remove ]; then
    echo "$configured" | grep -Fx "ufw allow $*" >/dev/null || fail '规则已改变，请刷新后重新选择。'
    ufw delete allow "$@" >&2
  else
    # UFW can silently replace a matching deny rule or erase its comment.
    spec="$*"
    case "$source" in 0.0.0.0/0|::/0) spec="$port/$protocol";; esac
    if printf '%s\n' "$configured" | sed -E 's/ comment .*//;s/^ufw (allow|deny|reject|limit) //' | grep -Fx "$spec" >/dev/null; then
      fail '已存在相同目标和来源的规则，请核对原规则。'
    fi
    ufw allow "$@" >&2
  fi
  ufw_status=$(ufw status verbose)
fi
backend=none details=''
if [ "$active" = yes ]; then
  backend=UFW
  added=$(ufw show added)
  details="$zones"
elif [ -n "$zones" ]; then backend=firewalld; details="$zones"
elif have nft; then
  details=$(nft -n list ruleset)
  if [ -n "$details" ]; then backend=nftables; fi
fi
printf '%s\0' "$installed" "$backend" "$ufw_status" "$added" "$details" "$sshport"
`;

const entry = String.raw`
[ "$(uname -s)" = Linux ] || { echo '此面板仅支持 Linux SSH 主机。' >&2; exit 1; }
export LC_ALL=C
script=$1; shift
sshport=$(printf '%s\n' "$SSH_CONNECTION" | awk '{print $4}')
mode=$1; shift
if [ "$(id -u)" = 0 ]; then exec sh -c "$script" -- "$@" "$sshport"; fi
command -v sudo >/dev/null || { echo '读取主机防火墙需要 root 或 sudo 权限。' >&2; exit 1; }
if [ "$mode" = password ]; then exec sudo -S -p '' -- sh -c "$script" -- "$@" "$sshport"; fi
exec sudo -n -- sh -c "$script" -- "$@" "$sshport"
`;

export function parseFirewall(output:string):FirewallSnapshot {
  const [installed,backend,status,added,details,sshPort] = output.split('\0');
  if (!['UFW','firewalld','nftables','none'].includes(backend ?? '') || sshPort===undefined) throw new Error('无法读取主机防火墙状态。');
  const snapshot:FirewallSnapshot = {
    installed:installed!.trim().split(/\s+/).filter(Boolean), backend:backend as FirewallSnapshot['backend'],
    editable:backend==='UFW' && !details, policy:'', rows:[], details:details || '',
  };
  if (backend!=='UFW') return snapshot;
  const lines = status!.split('\n');
  snapshot.policy = lines.find(line=>line.startsWith('Default: '))?.slice(9) ?? '';
  const header = lines.findIndex(line=>/^--\s+------\s+----/.test(line));
  const configured = new Set(added!.split('\n'));
  for (const line of lines.slice(header<0 ? lines.length : header+1).filter(line=>line.trim())) {
    const columns = line.trim().split(/\s{2,}/);
    const [destination,action,...rest] = columns;
    const source = rest.join('  ');
    const row:FirewallSnapshot['rows'][number] = {destination:destination!,action:action ?? '',source};
    const match = /^(\d+)\/(tcp|udp)$/.exec(destination!.replace(/ \(v6\)$/,''));
    if (match && action==='ALLOW IN' && snapshot.editable) {
      const address = source.replace(/ \(v6\)$/,'');
      const any = address==='Anywhere';
      const spec = any ? match[1]+'/'+match[2] : 'from '+address+' to any port '+match[1]+' proto '+match[2];
      const request = firewallRequestSchema.safeParse({action:'remove',port:Number(match[1]),protocol:match[2],source:any?'any':address});
      if (configured.has('ufw allow '+spec) && request.success && request.data.action==='remove' && !(match[2]==='tcp' && (!sshPort || match[1]===sshPort))) row.remove=request.data;
    }
    snapshot.rows.push(row);
  }
  return snapshot;
}

export async function requestFirewall(remote:RemoteShell,input:FirewallRequest,password?:string):Promise<FirewallSnapshot|'password'|'retryPassword'> {
  const req = firewallRequestSchema.parse(input);
  if (password!==undefined && (typeof password!=='string' || /[\r\n\0]/.test(password))) throw new Error('sudo 密码格式无效。');
  const values = req.action==='status' ? ['status','','',''] : [req.action,String(req.port),req.protocol,req.source];
  const args = remote.transferArgs(entry,[inspect,password===undefined?'batch':'password',...values]);
  const task = execute(remote.binary,args,{env:remote.env,timeout:30000,maxBuffer:4*1024*1024});
  task.child.stdin?.on('error',()=>{}).end(password===undefined ? undefined : password+'\n');
  let stdout:string;
  try { ({stdout}=await task); }
  catch (reason) {
    const error = reason as {stderr?:string};
    const diagnostic=error.stderr?.trim();
    if (/sudo: .*password is required/i.test(diagnostic ?? '') && password===undefined) return 'password';
    if (password!==undefined && /incorrect password|sorry, try again/i.test(diagnostic ?? '')) return 'retryPassword';
    throw new Error(diagnostic?.slice(-1600) || 'SSH 请求未完成，请刷新并核对主机规则。');
  }
  return parseFirewall(stdout);
}
