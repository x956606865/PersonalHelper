import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import type {ProcessRow,ProcessSample} from '../contracts/terminal-performance';

const run=promisify(execFile);
const macColumns='pid=,pcpu=,rss=,ucomm=';
export async function readMacProcesses() {
  return (await run('/bin/ps',['-A','-o',macColumns],{env:{...process.env,LC_ALL:'C'},maxBuffer:4*1024*1024})).stdout;
}
export const processProbe=`export LC_ALL=C
case "$(uname -s)" in
Darwin) exec /bin/ps -A -o ${macColumns} ;;
Linux)
  hz=$(getconf CLK_TCK 2>/dev/null || echo 100)
  page=$(awk '/^KernelPageSize:/ {print $2*1024; exit}' /proc/self/smaps)
  printf 'linux %s %s\\n' "$hz" "\${page:-4096}"
  for file in /proc/[0-9]*/stat; do
    if IFS= read -r line < "$file"; then printf '%s\\n' "$line"; fi
  done 2>/dev/null ;;
*) exit 64 ;;
esac`;

export class ProcessSampler {
  private cached?: ProcessSample;
  private pending?: Promise<ProcessSample>;
  private ticks=new Map<string,number>();

  sample(seconds:number,read:()=>Promise<string>) {
    if (this.pending) return this.pending;
    const last=this.cached;
    if (last && Date.now()-last.sampledAt<(last.warming?1000:seconds*1000)) return Promise.resolve(last);
    this.pending=read().then(output=>{
      const sampledAt=Date.now();
      const rows:ProcessRow[]=[];
      const lines=output.trim().split('\n');
      if (lines[0]?.startsWith('linux ')) {
        const [,hz,page]=lines.shift()!.split(' ').map(Number);
        const next=new Map<string,number>();
        for (const line of lines) {
          const stat=/^(\d+) \((.*)\) \S (.*)$/.exec(line);
          if (!stat) continue;
          // fields begin at ppid (4); CPU ticks 14/15, start time 22, RSS 24.
          const fields=stat[3]!.split(' ');
          const ticks=Number(fields[10])+Number(fields[11]);
          const key=stat[1]+'-'+fields[18], prior=this.ticks.get(key);
          const elapsed=last ? sampledAt-last.sampledAt : 0;
          const cpu=prior!==undefined && elapsed>0 && elapsed<=seconds*2000 ? (ticks-prior)*100000/(hz!*elapsed) : null;
          next.set(key,ticks);
          rows.push({pid:Number(stat[1]),name:stat[2]!,memory:Math.max(0,Number(fields[20]))*page!,cpu});
        }
        this.ticks=next;
      } else {
        for (const line of lines) {
          const fields=/^\s*(\d+)\s+([\d.]+)\s+(\d+)\s+(.+)$/.exec(line);
          if (fields) rows.push({pid:Number(fields[1]),name:fields[4]!,cpu:Number(fields[2]),memory:Number(fields[3])*1024});
        }
      }
      if (!rows.length) throw new Error('无法读取进程列表。');
      const top=(key:'cpu'|'memory')=>[...rows].sort((a,b)=>(b[key] ?? -1)-(a[key] ?? -1) || a.pid-b.pid).slice(0,10);
      return this.cached={sampledAt,warming:rows.every(row=>row.cpu===null),cpu:top('cpu'),memory:top('memory')};
    }).finally(()=>{this.pending=undefined;});
    return this.pending;
  }
}
