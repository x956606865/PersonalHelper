export interface BatchTarget {pane:string;cwd:string}
export interface BackgroundTask {
  id:string;
  host:string;
  cwd:string;
  command:string;
  started:number;
  status:'running'|'stopping'|'stopped'|'unconfirmed'|'succeeded'|'failed';
  code?:number;
  batch?:{id:string;name:string;attempt:number};
}
export interface BackgroundSnapshot {
  tasks:BackgroundTask[];
  log?:{id:string;output:string;truncated:boolean};
}
