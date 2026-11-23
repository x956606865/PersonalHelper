import type { Reading } from './terminal-performance';

// One non-interactive SSH channel per sample; no installation or elevated permissions.
export const systemProbe = `export LC_ALL=C
case "$(uname -s)" in
Linux)
  awk '/^cpu / { busy=$2+$3+$4+$7+$8+$9; printf "cpu %.0f %.0f\\n", busy, busy+$5+$6; exit }' /proc/stat
  awk '/^MemTotal:/ { t=$2 } /^MemAvailable:/ { a=$2; ok=1 } END { if (ok) printf "memory %.0f %.0f\\n",(t-a)*1024,t*1024 }' /proc/meminfo
  awk -F '[: ]+' '/:/ { sub(/^[[:space:]]+/, ""); if ($1!="lo") print "net",$1,$2,$10 }' /proc/net/dev
  volume=/ ;;
Darwin)
  /usr/sbin/iostat -n 0 -c 2 -w 1 | awk '/^ *[0-9]/ {busy=100-$3; n++} END {if(n==2) print "percent",busy}'
  total=$(/usr/sbin/sysctl -n hw.memsize)
  /usr/bin/vm_stat | awk -v t="$total" 'NR==1 {p=$8} /^Pages free:/ {f=$NF} /^File-backed pages:/ {c=$NF} END {if(p && t) printf "memory %.0f %.0f\\n",t-(f+c)*p,t}'
  /usr/sbin/netstat -ibn | awk '$1 ~ /^en[0-9]+$/ && $3 ~ /^<Link#/ { print "net",$1,$(NF-4),$(NF-1) }'
  volume=/System/Volumes/Data ;;
*) exit 64 ;;
esac
echo "volume $volume"
df -kP "$volume" | awk 'NR==2 {printf "disk %.0f %.0f\\n",($2-$4)*1024,$2*1024}'
`;

export function parseRemoteReading(output: string): Reading {
  const reading: Reading = {cpu:null, disk:null, memory:null, interfaces:new Map()};
  for (const line of output.trim().split('\n')) {
    const [key, ...values] = line.trim().split(/\s+/);
    if (key==='volume' && (values[0]==='/' || values[0]==='/System/Volumes/Data')) {
      reading.diskPath=values[0]; continue;
    }
    const name = key === 'net' ? values.shift() : undefined;
    if (!values.length || values.some(v => !/^\d+$/.test(v))) continue;
    const [first, second] = values.map(Number);
    if (first === undefined) continue;
    if (key === 'percent' && first <= 100) reading.cpuPercent = first;
    if (second === undefined) continue;
    if (key === 'cpu') reading.cpu = {busy:first, total:second};
    if ((key === 'memory' || key === 'disk') && second > 0 && first <= second) reading[key] = {used:first, total:second};
    if (name) reading.interfaces.set(name, {received:first, sent:second});
  }
  if (!reading.cpu && reading.cpuPercent === undefined && !reading.memory && !reading.disk) throw new Error('无法读取远端系统指标。');
  return reading;
}
