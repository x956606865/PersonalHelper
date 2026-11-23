emulate -L zsh
root=$1
directory=${root%/}/$2
directory=${directory:A}
shift 2
[[ -d $directory && $root = ${root:A} && ( $directory = "$root" || $directory = "${root%/}/"* ) ]] || exit 64
builtin cd -q / || exit 64

# Version probes must not load code from the project through PATH or Node preloads.
unset NODE_OPTIONS NODE_PATH
export COREPACK_ENABLE_NETWORK=0 COREPACK_ENABLE_AUTO_PIN=0 COREPACK_ENABLE_PROJECT_SPEC=0
function project_path() {
  [[ $1 = */node_modules/.bin(|/*) || ( $root != / && $root != "$HOME" && ( $1 = "$root" || $1 = "$root/"* ) ) ]]
}
typeset -a system_dirs
for entry in "${path[@]}"; do
  [[ $entry = /* ]] && ! project_path "$entry" && ! project_path "${entry:A}" && system_dirs+=("$entry")
done
path=("${system_dirs[@]}")
printf '\0REI_DEV_TOOLS\0%s\0' "$directory"
for tool in "$@"; do
  package=$tool
  [[ $tool = tsc ]] && package=typescript
  bin='' manifest=''
  dir=$directory
  while true; do
    candidate=$dir/node_modules/.bin/$tool
    if [[ -f $candidate && -x $candidate ]]; then
      bin=$candidate
      file=$dir/node_modules/$package/package.json
      if [[ -f $file && ${file:A} = "${root%/}/"* ]]; then
        manifest=$(/usr/bin/head -c 49152 -- "$file" 2>/dev/null)
      fi
      break
    fi
    [[ $dir = "$root" ]] && break
    dir=${dir:h}
  done
  system_bin='' version=''
  for entry in "${path[@]}"; do
    candidate=$entry/$tool
    if [[ -f $candidate && -x $candidate ]] && ! project_path "${candidate:A}"; then
      system_bin=$candidate
      version=$("$candidate" --version 2>/dev/null) || version=''
      break
    fi
  done
  printf '%s\0' "$tool" "$bin" "$manifest" "$system_bin" "${version[1,100]}"
done
