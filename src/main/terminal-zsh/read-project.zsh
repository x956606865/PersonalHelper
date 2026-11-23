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
  read_file|search_text|list_directory|snapshot|apply)
    [[ $root = "$1" ]] || exit 3
    [[ -n $arg && $arg != /* ]] || exit 3
    f=$root/$arg
    f=${f:A}
    [[ $f = "$root" || $f = "${root%/}"/* ]] || exit 3
    if [[ $action = search_text ]]; then
      [[ -n $4 && ( -f $f || -d $f ) ]] || exit 4
      builtin cd -q -- "$root" || exit 4
      target=.
      [[ $f = "$root" ]] || target="./${f#${root%/}/}"
      if (( $+commands[rg] )); then
        search=(rg --no-config --no-follow --no-ignore-parent --no-ignore-global --color=never --line-number --with-filename --no-heading --max-columns=300 --max-columns-preview)
      elif (( $+commands[git] )); then
        search=(git --no-pager --literal-pathspecs grep --no-index --exclude-standard --no-color --no-textconv -I -n -E)
      else
        exit 6
      fi
      command "${search[@]}" -e "$4" -- "$target" | command awk '
        NR == 51 { print "（结果已截取，请缩小范围）"; exit }
        { print substr($0,1,600) (length($0)>600 ? "…" : "") }'
      codes=("${pipestatus[@]}")
      (( codes[2] == 0 )) || exit 5
      case $codes[1] in
        0|141) ;;
        1) print -r -- '未找到匹配。';;
        *) exit 5;;
      esac
    elif [[ $action = snapshot ]]; then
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
      if [[ -n $4 ]]; then
        [[ $4 = <1-> ]] || exit 4
        command awk -v line="$4" '
          NR >= line-8 { print NR ": " substr($0,1,600) (length($0)>600 ? "…" : "") }
          NR >= line+8 { exit }
          END { if (NR < line) print "（指定行超出文件末尾）" }' "$f"
      else
        command head -c 16384 -- "$f"
      fi
    else
      [[ -d $f ]] || exit 4
      for entry in "$f"/*(ND[1,200]); do print -r -- "${entry:t}"; done
    fi;;
  *) exit 2;;
esac
