# Only the initial lookup uses this directory. The remaining login files, history
# and child shells use the user's original ZDOTDIR.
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
  _reipanel_block_start() {
    emulate -L zsh
    # Visible form escapes embedded terminal controls in multiline commands.
    builtin printf '\033]9271;B;%s\007' "${(V)1}"
  }
  _reipanel_block_end() {
    local -i _rei_exit=$?
    builtin printf '\033]9271;D;%d\007' "$_rei_exit"
  }
  preexec_functions+=(_reipanel_block_start)
  precmd_functions=(_reipanel_block_end "${precmd_functions[@]}")
fi
