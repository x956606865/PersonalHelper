# Only the initial lookup uses this directory. The remaining login files, history
# and child shells use the user's original ZDOTDIR.
if [[ -o interactive ]]; then
  builtin printf '\033]9271;S\007'
fi
if (( ${+REIPANEL_USER_ZDOTDIR} )); then
  export ZDOTDIR="$REIPANEL_USER_ZDOTDIR"
  unset REIPANEL_USER_ZDOTDIR
else
  unset ZDOTDIR
fi
if [[ -r "${ZDOTDIR-$HOME}/.zshenv" ]]; then
  builtin source "${ZDOTDIR-$HOME}/.zshenv"
fi
if [[ -o interactive ]]; then
  zmodload zsh/datetime
  # The dock supplies the prompt. Prevent p10k's cached prompt from painting
  # before the login files and our first precmd have finished.
  typeset -g POWERLEVEL9K_DISABLE_INSTANT_PROMPT=true
  _reipanel_block_start() {
    emulate -L zsh
    typeset -g _reipanel_started=$EPOCHREALTIME
    # Snapshot the working directory before the command can change it.
    if [[ $PWD == *[[:cntrl:]]* ]]; then
      builtin printf '\033]9271;C64;%s\007' "$(builtin printf '%s' "$PWD" | command base64 | command tr -d '\n')"
    else
      builtin printf '\033]9271;C;%s\007' "$PWD"
    fi
    # Keep literal newlines and controls out of the OSC frame, without losing the original text.
    if [[ $1 == *[[:cntrl:]]* ]]; then
      builtin printf '\033]9271;B64;%s\007' "$(builtin printf '%s' "$1" | command base64 | command tr -d '\n')"
    else
      builtin printf '\033]9271;B;%s\007' "$1"
    fi
  }
  _reipanel_block_end() {
    local -i _rei_exit=$?
    local -i elapsed=0
    if (( ${+_reipanel_started} )); then
      elapsed=$(( (EPOCHREALTIME - _reipanel_started) * 1000 ))
    fi
    builtin printf '\033]9271;D;%d;%d\007' "$_rei_exit" "$elapsed"
    if (( ${+_reipanel_started} )); then
      builtin printf '\n'
      unset _reipanel_started
    fi
    if [[ ${REIPANEL_SSH_SESSION-} == 1 ]]; then
      builtin printf '\033]9273;%s\007' "$(builtin printf '%s' "$PWD" | command base64 | command tr -d '\n')"
    fi
    local _rei_pm2_home=${PM2_HOME:-$HOME/.pm2}
    if [[ ${_reipanel_last_pm2-} != ${_rei_pm2_home:a} ]]; then
      typeset -g _reipanel_last_pm2=${_rei_pm2_home:a}
      builtin printf '\033]9276;%s\007' "$(builtin printf '%s' "$_reipanel_last_pm2" | command base64 | command tr -d '\n')"
    fi
    local _rei_docker=${DOCKER_CONTEXT-}
    if [[ -n ${DOCKER_CONFIG-} || ( -z $_rei_docker && -n ${DOCKER_HOST-} ) ]]; then _rei_docker='!'; fi
    if [[ ${_reipanel_last_docker-} != $_rei_docker ]]; then
      [[ $_rei_docker == *[[:cntrl:]]* ]] && _rei_docker='!'
      builtin printf '\033]9274;%s\007' "$_rei_docker"
      typeset -g _reipanel_last_docker=$_rei_docker
    fi
    local _rei_dir=${(%):-%~}
    builtin printf '\033]9271;P;%s\007' "${(V)_rei_dir}"
    local _rei_ref
    if _rei_ref=$(command git symbolic-ref --quiet HEAD 2>/dev/null) && [[ $_rei_ref == refs/heads/* ]]; then
      builtin printf '\033]9271;G;%s\007' "${_rei_ref#refs/heads/}"
    fi
  }
  # Complete against this shell's functions, aliases and working directory.
  _reipanel_match_word() {
    if (( $+functions[_main_complete] )); then
      _main_complete "$@"
    else
      compcall -D
    fi
    # The dock owns selection, including when the user's menu style enables complist.
    unset MENUSELECT MENUMODE
    _rei_matches=$compstate[nmatches]
    compstate[list]=''
    (( _rei_matches )) && compstate[insert]="menu:$((_rei_offset + 1))"
  }
  _reipanel_editor_request() {
    emulate -L zsh
    local packet value encoded entry event
    local -a fields rows tokens
    local -i _rei_matches=0 index
    # The widget consumes a whole request without inserting it into ZLE or history.
    IFS= builtin read -r -d ';' -t 2 packet < /dev/tty || return
    fields=("${(@s.:.)packet}")
    local id=$fields[1] action=$fields[2] _rei_offset=$fields[4]
    [[ $id == <-> && $fields[3] == <-> && $_rei_offset == <-> ]] || return
    builtin printf -v value '%b' "${fields[5]//\%/\\x}"
    if [[ $action == c ]]; then
      local saved=$BUFFER saved_cursor=$CURSOR MENUSELECT MENUMODE
      BUFFER=$value
      CURSOR=$fields[3]
      zle _reipanel_complete_word
      # Walk ZLE's existing menu. Each result retains native quoting, suffix and cursor.
      for (( index=1; _rei_offset + index <= _rei_matches && index <= 200; index++ )); do
        (( index > 1 )) && zle .menu-complete -n 1
        # Keep a one-word command as an array so [-1] selects the word.
        tokens=("${(@z)LBUFFER}")
        rows+=("${tokens[-1]}" "$LBUFFER" "$RBUFFER")
      done
      BUFFER=$saved
      CURSOR=$saved_cursor
    elif [[ $action == j ]]; then
      local listing
      listing=$(builtin jobs -l) || return
      rows=("${listing[1,12000]}")
      (( ${#listing} > 12000 )) && rows+=('（作业列表已截取）')
    elif [[ $action == b ]]; then
      local branches
      branches=$(command git for-each-ref --format='%(refname:lstrip=2)' refs/heads/ 2>/dev/null) || _rei_matches=-1
      rows=(${(f)branches})
    elif [[ $action == h || $action == s || $action == p ]]; then
      zmodload zsh/parameter
      local -a keywords
      local keyword folded
      if [[ $action == h ]]; then
        folded=${(L)value}
        keywords=(${(s: :)folded})
      fi
      local -A seen
      for event in ${(Onk)history}; do
        entry=${history[$event]}
        if [[ $action == s ]]; then
          [[ $entry == "$value"?* ]] || continue
          rows=("$entry")
          break
        fi
        [[ -n $entry && -z ${seen[$entry]} ]] || continue
        if [[ $action == p ]]; then
          [[ $entry == "$value"* ]] || continue
          seen[$entry]=1
          rows=("$entry")
          (( ++_rei_matches >= _rei_offset )) && break
          continue
        fi
        folded=${(L)entry}
        for keyword in "${keywords[@]}"; do
          [[ $folded == *"$keyword"* ]] || continue 2
        done
        seen[$entry]=1
        rows+=("$entry")
        (( ${#rows} >= 8 )) && break
      done
    else
      return
    fi
    # Keep control characters and multiline commands out of the OSC framing.
    if (( ${#rows} )); then
      encoded=$(builtin printf '%s\0' "${rows[@]}" | command base64 | command tr -d '\n')
    fi
    builtin printf '\033]9272;%d:%d:%s\007' "$id" "$_rei_matches" "$encoded"
  }
  _reipanel_clear_prompt() {
    PROMPT=''
    RPROMPT=''
  }
  _reipanel_line_init() {
    # A user's precmd hook can still set the prompt on the first startup pass.
    if [[ -n $PROMPT || -n $RPROMPT ]]; then
      _reipanel_clear_prompt
      zle reset-prompt
    fi
  }
  _reipanel_install_editor() {
    # User-level installs from the software list are available in this shell.
    (( ${path[(Ie)$HOME/.local/bin]} )) || path+=("$HOME/.local/bin")
    # Stop the theme's asynchronous repaints in this integrated shell only.
    if (( $+functions[powerlevel10k_plugin_unload] )); then
      powerlevel10k_plugin_unload
    fi
    _reipanel_clear_prompt
    autoload -Uz add-zle-hook-widget
    add-zle-hook-widget line-init _reipanel_line_init
    zle -C _reipanel_complete_word .complete-word _reipanel_match_word
    zle -N _reipanel_editor_request
    local map
    for map in main emacs viins; do
      bindkey -M "$map" $'\e[9272~' _reipanel_editor_request
    done
    precmd_functions=(${precmd_functions:#_reipanel_install_editor} _reipanel_clear_prompt)
  }
  preexec_functions+=(_reipanel_block_start)
  precmd_functions=(_reipanel_block_end "${precmd_functions[@]}" _reipanel_install_editor)
fi
