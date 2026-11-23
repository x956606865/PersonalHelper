import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const run=promisify(execFile);
export async function localPaneProcesses(shell:number,signal:AbortSignal) {
  const {stdout}=await run('/bin/ps',['-A','-o','pid=,ppid=,ucomm='],{signal,timeout:5000,maxBuffer:4*1024*1024});
  return paneProcesses(shell,stdout);
}

// Include foreground and background descendants; a reparented daemon no longer belongs to the pane.
export function paneProcesses(root:number,output:string) {
  const children=new Map<number,number[]>(), names=new Map<number,string>();
  for (const line of output.split('\n')) {
    const m=/^\s*(\d+)\s+(\d+)\s+(.+)$/.exec(line);
    if (!m) continue;
    const pid=Number(m[1]),parent=Number(m[2]);
    names.set(pid,m[3]!.trim().slice(0,128));
    const siblings=children.get(parent);
    if (siblings) siblings.push(pid); else children.set(parent,[pid]);
  }
  if (!Number.isSafeInteger(root) || root<=0 || !names.has(root)) throw new Error('无法取得当前窗格的进程。');
  const queue=[root];
  const rows=[];
  for (let i=0;i<queue.length && i<100;i++){
    const pid=queue[i]!;
    rows.push({pid,name:names.get(pid)!});
    for (const child of children.get(pid) ?? []) queue.push(child);
  }
  return {processes:rows,truncated:queue.length>rows.length};
}
