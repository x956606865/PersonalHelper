import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { homedir, userInfo } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { AgentToolId, AgentToolStatus } from '../contracts/terminal';
import { readLoginEnvironment } from './service-shell';

const run = promisify(execFile);
const managers = ['brew','apt-get','apk','dnf','yum'] as const;
type Manager = typeof managers[number];
const names = ['rg','git'] as const;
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

function installCommand(tool:AgentToolId,manager:Manager,sudo:boolean) {
  const pkg=tool==='rg' ? 'ripgrep' : 'git';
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
for tool in rg git; do
  location=$(command -v "$tool") || location=''
  version=''
  if [ "$location" = /usr/bin/git ] && [ "$(uname -s)" = Darwin ] && ! xcode-select -p >/dev/null 2>&1; then location=''; fi
  if [ -n "$location" ]; then
    version=$("$location" --version 2>/dev/null) || location=''
  fi
  printf '%s\\0%s\\0' "$location" "$(printf '%s' "$version" | head -n 1)"
done
manager=''
for candidate in brew apt-get apk dnf yum; do
  if command -v "$candidate" >/dev/null 2>&1; then manager=$candidate; break; fi
done
privilege=user
if [ "$(id -u)" = 0 ] || [ "$manager" = brew ]; then privilege=direct
elif command -v sudo >/dev/null 2>&1; then privilege=sudo; fi
printf '%s\\0%s\\0' "$manager" "$privilege"
`;

export async function detectAgentTools(remote?:{probeTools():Promise<string>}):Promise<AgentToolStatus[]> {
  const stdout=remote ? await remote.probeTools() : (await run('/bin/sh',['-c',probeTools],{
    cwd:homedir(),env:await localToolEnvironment(),timeout:10000,maxBuffer:32768,
  })).stdout;
  const fields=stdout.split('\0').slice(1);
  if (fields.length!==7) throw new Error('无法识别工具检测结果。');
  const manager=managers.find(name=>name===fields[4]);
  return names.map((id,index)=>{
    const location=fields[index*2];
    const canInstall=manager && fields[5]!=='user';
    return {id,location,version:fields[index*2+1],command:!location && canInstall ? installCommand(id,manager,fields[5]==='sudo') : undefined,
      reason:location || canInstall ? undefined : manager ? '安装需要 sudo 权限' : '未找到支持的包管理器'};
  });
}
