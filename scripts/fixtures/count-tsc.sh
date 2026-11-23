#!/bin/sh
case "${1-}" in
  -v|--version|-h|--help) log=tsc-probes ;;
  *) log=typecheck-starts ;;
esac
printf '%s %s\n' "$$" "$PWD" >> "$HOME/$log"
exec "$0.fixture" "$@"
