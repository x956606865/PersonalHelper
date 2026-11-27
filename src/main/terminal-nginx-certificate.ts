import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {nginxDomainSchema} from '../contracts/terminal-nginx';
import {nginxCertificateOperation,type NginxCertificateStatus} from '../contracts/terminal-nginx-certificate';
import {localToolEnvironment} from './terminal-agent-tools';
import {PaneNginx} from './terminal-nginx';
import type {RemoteShell} from './terminal-remote-shell';

const run=promisify(execFile);
const shell=String.raw`
set -eu
# Resolve programs from standard installation directories, also when sudo sets secure_path.
PATH=/usr/sbin:/usr/bin:/sbin:/bin:/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/usr/local/sbin
export PATH LC_ALL=C
action=$1
domain=$2
email=$3
port=$4
lineage="/etc/letsencrypt/live/$domain"
public_dir=/var/lib/reipanel/certificates
webroot=/var/lib/reipanel/acme
admin() {
  executable=$(command -v "$1") || { echo "未找到 $1" >&2; return 1; }
  shift
  if [ "$(id -u)" = 0 ]; then "$executable" "$@"; else sudo -- "$executable" "$@"; fi
}
available=false
if command -v certbot >/dev/null; then available=true; fi
installer=''
if [ "$available" = false ]; then
  prefix=''
  if [ "$(id -u)" != 0 ]; then prefix='sudo '; fi
  if command -v brew >/dev/null; then installer='brew install certbot'
  elif [ -z "$prefix" ] || command -v sudo >/dev/null; then
    if command -v apt-get >/dev/null; then installer="$prefix"'apt-get update && '"$prefix"'apt-get install -y certbot'
    elif command -v apk >/dev/null; then installer="$prefix"'apk add certbot'
    elif command -v dnf >/dev/null; then installer="$prefix"'dnf install -y certbot'
    elif command -v yum >/dev/null; then installer="$prefix"'yum install -y certbot'; fi
  fi
fi
if [ "$action" = status ]; then
  found=false
  info=''
  issue=''
  if [ -r "$lineage/fullchain.pem" ]; then
    found=true
    info=$(openssl x509 -in "$lineage/fullchain.pem" -noout -issuer -enddate) || issue='无法解析证书信息。'
  elif [ -d /etc/letsencrypt ] && { [ ! -x /etc/letsencrypt ] || { [ -d /etc/letsencrypt/live ] && [ ! -x /etc/letsencrypt/live ]; }; }; then
    issue='当前账号无法检查 Certbot 证书目录。'
    if [ -r "$public_dir/$domain.pem" ]; then
      found=true
      issue='显示上次在面板签发或续期时记录的证书信息。'
      info=$(openssl x509 -in "$public_dir/$domain.pem" -noout -issuer -enddate) || issue='无法解析上次签发的证书。'
    fi
  fi
  served=''
  served_issue=''
  if [ -n "$port" ]; then
    served=$(openssl s_client -connect "127.0.0.1:$port" -servername "$domain" </dev/null 2>/dev/null | openssl x509 -noout -issuer -enddate 2>/dev/null) ||
      served_issue='未能读取该域名当前实际提供的 TLS 证书。'
  fi
  printf '%s\0%s\0%s\0%s\0%s\0%s\0%s' "$available" "$found" "$installer" "$info" "$issue" "$served" "$served_issue"
  exit
fi
if [ "$action" = install ]; then
  [ "$available" = false ] || exit 0
  case "$installer" in
    'brew install certbot') exec brew install certbot;;
    *'apt-get install -y certbot') admin apt-get update && admin apt-get install -y certbot;;
    *'apk add certbot') admin apk add certbot;;
    *'dnf install -y certbot') admin dnf install -y certbot;;
    *'yum install -y certbot') admin yum install -y certbot;;
    *) echo '未检测到可用的 Certbot 包管理器。' >&2; exit 1;;
  esac
  exit
fi
if [ "$available" = false ]; then echo '请先安装 Certbot。' >&2; exit 1; fi
# The session only receives public metadata and paths. The private key stays on the host.
if [ "$action" = issue ]; then
  admin mkdir -p "$webroot/.well-known/acme-challenge"
  admin certbot certonly --config-dir /etc/letsencrypt --non-interactive --agree-tos --email "$email" \
    --webroot -w "$webroot" --cert-name "$domain" -d "$domain" --keep-until-expiring
else
  # Certbot only replaces the certificate when this specific lineage is due.
  admin certbot renew --config-dir /etc/letsencrypt --cert-name "$domain" --non-interactive --no-random-sleep-on-renew
fi
admin mkdir -p "$public_dir"
admin install -m 0644 "$lineage/cert.pem" "$public_dir/$domain.pem"
if [ "$action" = renew ] && [ -n "$port" ]; then
  live=$(openssl s_client -connect "127.0.0.1:$port" -servername "$domain" </dev/null 2>/dev/null |
    openssl x509 -noout -fingerprint -sha256 2>/dev/null) || live=''
  target=$(admin openssl x509 -in "$lineage/cert.pem" -noout -fingerprint -sha256)
  if [ "$live" != "$target" ]; then admin nginx -t && admin nginx -s reload; fi
fi
`;

export class PaneNginxCertificates {
  constructor(private readonly remote?:RemoteShell) {}
  private async command(args:string[],tty:boolean) {
    return {file:this.remote?.binary ?? '/bin/sh',
      args:this.remote ? this.remote.transferArgs(shell,args,tty) : ['-c',shell,'--',...args],
      env:this.remote?.env ?? await localToolEnvironment()};
  }
  async status(input:string):Promise<NginxCertificateStatus> {
    const domain=nginxDomainSchema.parse(input);
    const site=await new PaneNginx(this.remote).request({kind:'site',domain});
    const tlsPort=site.kind==='site' && site.tls ? String(site.port) : '';
    const cmd=await this.command(['status',domain,'',tlsPort],false);
    const {stdout}=await run(cmd.file,cmd.args,{env:cmd.env,timeout:15000,maxBuffer:65536});
    const [installed,available,installCommand,info,inspectionIssue,servedInfo,servedIssue]=stdout.split('\0');
    if(!['true','false'].includes(installed ?? '') || !['true','false'].includes(available ?? ''))throw new Error('无法读取当前主机的证书状态。');
    const base='/etc/letsencrypt/live/'+domain;
    return {installed:installed==='true',available:available==='true',certificate:base+'/fullchain.pem',key:base+'/privkey.pem',
      served:servedInfo ? {issuer:servedInfo.match(/^issuer=\s*(.*)$/m)?.[1] ?? '',expires:servedInfo.match(/^notAfter=(.*)$/m)?.[1] ?? ''} : undefined,
      servedIssue:servedIssue || undefined,
      issuer:info?.match(/^issuer=\s*(.*)$/m)?.[1],expires:info?.match(/^notAfter=(.*)$/m)?.[1],
      installCommand:installCommand || undefined,inspectionIssue:inspectionIssue || undefined};
  }
  async operation(input:unknown) {
    const req=nginxCertificateOperation.parse(input);
    let boundPort='';
    if(req.action!=='install'){
      const nginx=new PaneNginx(this.remote);
      const site=await nginx.request({kind:'site',domain:req.domain});
      if(site.kind!=='site')throw new Error('请先应用此域名的站点配置。');
      if(req.action==='issue' && !site.tls && site.port!==80)throw new Error('请先将该域名的 HTTP 站点应用在 80 端口，再申请证书。');
      if(req.action==='issue'){
        const preview=await nginx.request({...site,kind:'preview'});
        if(preview.kind!=='preview' || !preview.before.includes('root /var/lib/reipanel/acme;'))
          throw new Error('请先预览并应用站点配置，启用 HTTP-01 验证路径。');
      }
      if(site.tls?.certificate==='/etc/letsencrypt/live/'+req.domain+'/fullchain.pem')boundPort=String(site.port);
    }
    return this.command([req.action,req.domain,req.action==='issue'?req.email:'',boundPort],true);
  }
}
