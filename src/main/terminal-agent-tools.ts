import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { homedir, userInfo } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { agentToolIds, type AgentToolStatus } from '../contracts/terminal';
import { astRelease, astReleaseVersion } from './terminal-ast-release';
import { readLoginEnvironment } from './service-shell';

const run = promisify(execFile);
const managers = ['brew','apt-get','apk','dnf','yum'] as const;
type Manager = typeof managers[number];

let environment: Promise<NodeJS.ProcessEnv> | undefined;
export function localToolEnvironment() {
  return environment ??= readLoginEnvironment(userInfo().shell || '/bin/zsh',process.env).then(env => ({
    ...env, PATH:[env.PATH,'/opt/homebrew/bin','/usr/local/bin'].filter(Boolean).join(':'),
  }));
}

export async function systemRipgrep() {
  if (process.platform!=='darwin') return;
  const {PATH} = await localToolEnvironment();
  for (const dir of (PATH ?? '').split(':').filter(path.isAbsolute)) {
    const file=path.join(dir,'rg');
    try {
      await access(file,constants.X_OK);
      if ((await stat(file)).isFile()) return file;
    } catch { /* Continue looking on the login PATH. */ }
  }
}

function installCommand(tool:typeof agentToolIds[number],manager:Manager,sudo:boolean) {
  const packages:Record<typeof agentToolIds[number],string> = {
    rg:'ripgrep', git:'git', jq:'jq', lsof:'lsof',
    fd:['apt-get','dnf','yum'].includes(manager) ? 'fd-find' : 'fd',
    shellcheck:['dnf','yum'].includes(manager) ? 'ShellCheck' : 'shellcheck',
    yq:manager==='apk' ? 'yq-go' : 'yq', 'ast-grep':'ast-grep',
  };
  const pkg=packages[tool];
  const prefix=sudo ? 'sudo ' : '';
  switch (manager) {
    case 'brew': return 'brew install '+pkg;
    case 'apt-get': return prefix+'apt-get update && '+prefix+'apt-get install -y '+pkg;
    case 'apk': return prefix+'apk add '+pkg;
    case 'yum': case 'dnf': return prefix+manager+' install -y '+pkg;
  }
}

// Print separate fields so paths, version text and manager selection are never parsed as commands.
export const probeTools = `
printf '\\0'
if [ -n "\${ZSH_VERSION:-}" ]; then setopt NONOMATCH; fi
for tool in ${agentToolIds.join(' ')}; do
  location=$(command -v "$tool") || location=''
  if [ -z "$location" ] && [ "$tool" = fd ]; then location=$(command -v fdfind) || location=''; fi
  if [ -z "$location" ] && [ "$tool" = yq ]; then location=$(command -v yq-go) || location=''; fi
  version=''
  if [ "$location" = /usr/bin/git ] && [ "$(uname -s)" = Darwin ] && ! xcode-select -p >/dev/null 2>&1; then location=''; fi
  case "$location" in /*) ;; *) location='';; esac
  if [ -n "$location" ]; then
    if [ "$tool" = lsof ]; then
      version=$("$location" -v 2>&1 | awk '/revision:/ { print "lsof " $2; exit }')
      [ -n "$version" ] || location=''
    elif [ "$tool" = shellcheck ]; then
      version=$("$location" --version 2>/dev/null | awk '/^version:/ {print $2}')
      [ -n "$version" ] || location=''
    else
      version=$("$location" --version 2>/dev/null) || location=''
    fi
  fi
  if [ "$tool" = ast-grep ] && [ -z "$location" ] && [ -x "$HOME/.local/bin/ast-grep" ]; then
    location="$HOME/.local/bin/ast-grep"
    version=$("$location" --version 2>/dev/null) || location=''
  fi
  recommended=''
  if [ -n "$1" ] && [ -d "$1" ]; then
    case "$tool" in
      yq) for f in "$1"/*.yml "$1"/*.yaml "$1"/.github/workflows; do [ -e "$f" ] && recommended=yes && break; done;;
      shellcheck) for f in "$1"/*.sh "$1"/scripts/*.sh; do [ -f "$f" ] && recommended=yes && break; done;;
    esac
  fi
  if [ "$tool" = yq ] && [ -n "$location" ]; then
    case "$version" in *mikefarah*"version v4."*|'yq '[0-9]* ) ;; *) location='';; esac
  fi
  printf '%s\\0%s\\0%s\\0' "$location" "$(printf '%s' "$version" | head -n 1)" "$recommended"
done
manager=''
for candidate in brew apt-get apk dnf yum; do
  if command -v "$candidate" >/dev/null 2>&1; then manager=$candidate; break; fi
done
privilege=user
if [ "$(id -u)" = 0 ] || [ "$manager" = brew ]; then privilege=direct
elif command -v sudo >/dev/null 2>&1; then privilege=sudo; fi
astInstaller=''
case "$manager" in
  brew|apk) astInstaller=system;;
  apt-get) if LC_ALL=C apt-cache policy ast-grep 2>/dev/null | awk '/Candidate:/ && $2 != "(none)" {found=1} END {exit !found}'; then astInstaller=system; fi;;
esac
cargoAvailable=''
if command -v cargo >/dev/null 2>&1; then cargoAvailable=yes; fi
printf '%s\\0%s\\0%s\\0%s\\0%s\\0' "$manager" "$privilege" "$astInstaller" "$(uname -s) $(uname -m)" "$cargoAvailable"

`;

export async function detectAgentTools(remote?:{probeTools(cwd?:string):Promise<string>},cwd?:string):Promise<AgentToolStatus[]> {
  const stdout=remote ? await remote.probeTools(cwd) : (await run('/bin/sh',['-c',probeTools,'--',cwd ?? ''],{
    cwd:homedir(),env:await localToolEnvironment(),timeout:10000,maxBuffer:32768,
  })).stdout;
  const fields=stdout.split('\0').slice(1);
  const tail=agentToolIds.length*3;
  if (fields.length!==tail+6) throw new Error('无法识别工具检测结果。');
  const manager=managers.find(name=>name===fields[tail]);
  return agentToolIds.map((id,index)=>{
    const location=fields[index*3];
    const canInstall=manager && fields[tail+1]!=='user';
    let command=canInstall ? installCommand(id,manager,fields[tail+1]==='sudo') : undefined;
    let reason=manager ? '安装需要 sudo 权限' : '未找到支持的包管理器';
    let release:string|undefined;
    if (id==='ast-grep' && !location && (!canInstall || fields[tail+2]!=='system')) {
      const platform=fields[tail+3]!;
      release=astRelease(platform);
      if (release) command='官方发行包 '+astReleaseVersion+' → ~/.local/bin/ast-grep';
      else if (fields[tail+4]==='yes') command='cargo install ast-grep --locked';
      else {
        command=undefined;
        reason=platform+' 没有适配的预编译包，可安装 Cargo 后重新检测。';
      }

    }
    return {id,location,release,version:fields[index*3+1],recommended:fields[index*3+2]==='yes',
      command:location ? undefined : command,reason:location || command ? undefined : reason};
  });
}
