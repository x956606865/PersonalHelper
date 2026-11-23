# Executed in sh on the remote PTY, before the zsh integration is loaded.
setup_event() { printf '\033]9274;%s\007' "$1"; }
native_shell() {
  setup_event native
  if [ "${rei_container-}" = 1 ]; then
    printf '\033]9275;ready\007使用容器原生终端（%s）\n' "$fallback"
  else
    printf '使用远端原生终端（%s）\n' "$fallback"
  fi
  exec "$fallback" -il
}

if ! command -v zsh >/dev/null 2>&1; then
  fallback=$(command -v bash) || fallback=/bin/sh
  elevate=''
  if [ "$(id -u)" != 0 ]; then
    if command -v sudo >/dev/null 2>&1; then elevate='sudo '
    else printf '当前账号没有可用的 sudo，继续使用普通终端。\n'; native_shell; fi
  fi
  if command -v apt-get >/dev/null 2>&1; then install_cmd="${elevate}apt-get update && ${elevate}apt-get install -y zsh"
  elif command -v dnf >/dev/null 2>&1; then install_cmd="${elevate}dnf install -y zsh"
  elif command -v yum >/dev/null 2>&1; then install_cmd="${elevate}yum install -y zsh"
  elif command -v apk >/dev/null 2>&1; then install_cmd="${elevate}apk add zsh"
  else printf '未找到支持的包管理器，继续使用普通终端。\n'; native_shell; fi

  tty_mode=$(stty -g)
  stty -echo
  setup_event "offer;${fallback##*/};$install_cmd"
  IFS= read -r decision || exit 1
  stty "$tty_mode"
  if [ "$decision" != install ]; then native_shell; fi

  printf '正在安装 zsh…\n'
  trap ':' INT
  if sh -c "$install_cmd" && command -v zsh >/dev/null 2>&1 && zsh -fc 'exit 0'; then
    if [ "${rei_container-}" != 1 ]; then
      setup_event installed
      printf 'zsh 已安装，正在重新连接…\n'
      exit 78
    fi
  else
    trap - INT
    printf 'zsh 未安装成功，继续使用普通终端。\n'
    native_shell
  fi
  trap - INT
fi
setup_event ready
