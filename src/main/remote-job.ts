// The remote shell supervises one command group. Its PID is published only after
// setsid succeeds, so the stop channel cannot signal the SSH or Docker session.
export const publishRemoteGroup = 'printf "%s\\n" "$$" > "$1/group" || exit 1; shift; exec "$@"';

export const stopRemoteJob = `
i=0
while [ ! -s "$1/group" ] && [ "$i" -lt 20 ]; do sleep 0.1; i=$((i+1)); done
IFS= read -r group < "$1/group" || exit 1
case "$group" in ''|0|1|*[!0-9]*) exit 1;; esac
for sig in INT TERM KILL; do
  kill -"$sig" "-$group" 2>/dev/null || :
  i=0
  while [ "$i" -lt 5 ]; do
    kill -0 "-$group" 2>/dev/null || break
    sleep 0.1; i=$((i+1))
  done
  # Docker PID 1 can leave zombies awaiting reaping. Check for live group
  # members on the target itself before acknowledging termination.
  rows=$(ps -e -o pgid=,stat=) || continue
  if printf '%s\\n' "$rows" | awk -v g="$group" '$1==g && $2 !~ /^Z/ {live=1} END {exit live}'; then exit 0; fi
done
exit 1`;

export const launchRemoteJob = `
dir=$1
publish=$2
shift 2
(umask 077 && mkdir "$dir") || exit 1
trap 'rm -f "$dir/group"; rmdir "$dir"' EXIT
if command -v setsid >/dev/null 2>&1; then
  set -- setsid sh -c "$publish" -- "$dir" "$@"
elif command -v perl >/dev/null 2>&1; then
  set -- perl -MPOSIX -e 'POSIX::setsid() > 0 or die $!; exec @ARGV or die $!' -- sh -c "$publish" -- "$dir" "$@"
else
  # Still run on minimal hosts. A stop on this host is unconfirmed.
  printf '%s\\n' unknown > "$dir/group"
fi
stop_group() (
${stopRemoteJob}
)
interrupted(){
  trap '' HUP INT TERM
  stop_group "$dir" || kill "$worker" 2>/dev/null || :
  exit 1
}
# Waiting on an asynchronous child lets sh handle hangup while the command is running.
"$@" <&0 &
worker=$!
trap interrupted HUP INT TERM
wait "$worker"
exit "$?"`;
