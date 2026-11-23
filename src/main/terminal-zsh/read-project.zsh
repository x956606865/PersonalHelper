emulate -L zsh
root=$1 action=$2 arg=$3
[[ $root = /* && -d $root ]] || exit 2
root=${root:A}
case $action in
  inspect)
    print -rn -- "$root"$'\0'
    dirs=("$root")
    dir=$root
    while [[ ! -e $dir/.git && $dir != / ]]; do dir=${dir:h}; dirs=("$dir" "${dirs[@]}"); done
    [[ -e $dir/.git ]] || dirs=("$root")
    if [[ $5 != mac ]]; then
      dirs=("${CODEX_HOME:-$HOME/.codex}" "${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}" "${dirs[@]}")
    fi
    for dir in "${dirs[@]}"; do
      for name in AGENTS.override.md AGENTS.md; do
        f=$dir/$name
        [[ -f $f ]] || continue
        [[ ${f:A} = "$dir"/* ]] || exit 3
        print -rn -- "$f"
        if [[ $4 = rules ]]; then
          print -rn -- $'\0'
          command head -c 16384 -- "$f" || exit 4
        fi
        print -rn -- $'\0'
        break
      done
    done;;
  read_file|list_directory|snapshot|apply)
    [[ $root = "$1" ]] || exit 3
    [[ -n $arg && $arg != /* ]] || exit 3
    f=$root/$arg
    f=${f:A}
    [[ $f = "$root" || $f = "${root%/}"/* ]] || exit 3
    if [[ $action = snapshot ]]; then
      [[ -f $f && $(command wc -c < "$f") -le 1048576 ]] || exit 4
      print -rn -- "${f#${root%/}/}"$'\0'
      command cat -- "$f"
    elif [[ $action = apply ]]; then
      [[ -f $f && $f = "${root%/}/$4" ]] || exit 4
      digest() {
        local result
        if (( $+commands[sha256sum] )); then result=$(command sha256sum < "$1") || return 1
        else result=$(command shasum -a 256 < "$1") || return 1; fi
        print -r -- "${result%% *}"
      }
      tmp=$(command mktemp "${f:h}/.rei-repair-XXXXXXXX") || exit 5
      trap 'command rm -f -- "$tmp"' EXIT
      command cp -p -- "$f" "$tmp" && command cat > "$tmp" || exit 5
      [[ $(digest "$tmp") = "$6" && $(digest "$f") = "$5" ]] || exit 5
      command mv -f -- "$tmp" "$f"
    elif [[ $action = read_file ]]; then
      [[ -f $f ]] || exit 4
      command head -c 16384 -- "$f"
    else
      [[ -d $f ]] || exit 4
      for entry in "$f"/*(ND[1,200]); do print -r -- "${entry:t}"; done
    fi;;
  *) exit 2;;
esac
