import type {AgentToolStatus} from '../contracts/terminal';

// Remote non-interactive shells may not load nvm, fnm, volta, or panel-managed Node paths.
// Resolve exact and prefix default aliases (e.g. "22", "lts/*", "node") directly before falling back to nvm.sh.
export const softwarePath = `
for extra_bin in "$HOME/.local/bin" "$HOME/.volta/bin" "$HOME/.fnm/current/bin" "$HOME/.local/share/fnm/aliases/default/bin" "/usr/local/bin" "/opt/homebrew/bin"; do
  [ -d "$extra_bin" ] && PATH="$PATH:$extra_bin"
done
export PATH
nvm_script="\${NVM_DIR:-\${XDG_CONFIG_HOME:-$HOME/.config}/nvm}/nvm.sh"
if [ ! -s "$nvm_script" ]; then nvm_script="$HOME/.nvm/nvm.sh"; fi
if [ ! -s "$nvm_script" ] && [ -s "/www/server/nvm/nvm.sh" ]; then nvm_script="/www/server/nvm/nvm.sh"; fi
nvm_dir=$(dirname "$nvm_script")
if [ -d "$nvm_dir/versions/node" ] && { ! command -v pm2 >/dev/null || ! command -v node >/dev/null; }; then
  nvm_ver=default
  for _ in 1 2 3 4 5; do
    [ -r "$nvm_dir/alias/$nvm_ver" ] || break
    IFS= read -r nvm_next < "$nvm_dir/alias/$nvm_ver" || break
    nvm_next=$(printf '%s' "$nvm_next" | tr -d ' \\t\\r')
    [ -n "$nvm_next" ] || break
    nvm_ver=$nvm_next
  done
  case "$nvm_ver" in [0-9]*) nvm_ver="v$nvm_ver";; esac
  if [ -x "$nvm_dir/versions/node/$nvm_ver/bin/node" ]; then
    export PATH="$nvm_dir/versions/node/$nvm_ver/bin:$PATH"
  else
    nvm_pat="$nvm_ver."
    if [ "$nvm_ver" = node ] || [ "$nvm_ver" = stable ] || [ "$nvm_ver" = default ]; then nvm_pat=v; fi
    nvm_best_ver=$(for d in "$nvm_dir/versions/node/$nvm_pat"*; do
      [ -x "$d/bin/node" ] && basename "$d" | sed 's/^v//'
    done | sort -t. -k1,1n -k2,2n -k3,3n | tail -n 1)
    if [ -n "$nvm_best_ver" ] && [ -x "$nvm_dir/versions/node/v$nvm_best_ver/bin/node" ]; then
      export PATH="$nvm_dir/versions/node/v$nvm_best_ver/bin:$PATH"
    fi
  fi
fi
if [ -s "$nvm_script" ] && { ! command -v pm2 >/dev/null || ! command -v node >/dev/null; }; then
  load_nvm() { . "$nvm_script"; }
  load_nvm >/dev/null 2>&1 || :
fi
`;

export const softwareProbe=softwarePath+`
pm2=$(command -v pm2) || pm2=''
version=''
if [ -n "$pm2" ]; then
  version=$(node -e 'const fs=require("fs"),path=require("path");const dir=path.dirname(fs.realpathSync(process.argv[1]));console.log(require(path.resolve(dir,"..","package.json")).version)' "$pm2" 2>/dev/null) || :
fi
uv=$(command -v uv) || uv=''
nv=''
if [ -s "$nvm_script" ]; then nv=$( . "$nvm_script" --no-use && nvm --version ); else nvm_script=''; fi
npm=$(command -v npm) || npm=''
downloader=$(command -v curl || command -v wget) || downloader=''
printf '\\0%s\\0%s\\0%s\\0%s\\0%s\\0%s\\0%s\\0%s\\0%s\\0%s\\0' "$pm2" "$version" "$nvm_script" "$nv" "$uv" "$(if [ -n "$uv" ]; then "$uv" --version; fi)" "$npm" "$downloader" "$(command -v bash)" "$(command -v brew)"
`;

export function parseSoftware(stdout:string):AgentToolStatus[] {
  const fields=stdout.split('\0').slice(1);
  if(fields.length!==11) throw new Error('无法识别运行环境检测结果。');
  const [pm2,pm2Version,nvm,nvmVersion,uv,uvVersion,npm,download,bash,brew]=fields;
  function installer(url:string,shell:string) {
    if(!download) return undefined;
    const fetch=download.endsWith('/wget') ? 'wget -qO "$installer" ' : 'curl -fsSL -o "$installer" ';
    return 'installer=$(mktemp) && (trap \'rm -f "$installer"\' EXIT; '+fetch+url+' && '+shell+' "$installer")';
  }
  return [
    {id:'pm2',location:pm2,version:pm2Version,command:!pm2 && npm ? 'npm install --global --prefix "$HOME/.local" pm2' : undefined,reason:'需要先安装 Node.js 和 npm。'},
    {id:'nvm',location:nvm,version:nvmVersion,command:!nvm && bash ? installer('https://raw.githubusercontent.com/nvm-sh/nvm/v0.41.0/install.sh','bash') : undefined,reason:'安装需要 Bash 和 curl 或 wget。'},
    {id:'uv',location:uv,version:uvVersion,command:uv ? undefined : brew ? 'brew install uv' : installer('https://github.com/astral-sh/uv/releases/latest/download/uv-installer.sh','sh'),reason:'安装需要 curl 或 wget。'},
  ];
}
