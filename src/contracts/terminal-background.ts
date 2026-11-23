export interface BackgroundTask {
  id:string;
  host:string;
  cwd:string;
  command:string;
  started:number;
  status:'running'|'stopping'|'stopped'|'succeeded'|'failed';
  code?:number;
}
export interface BackgroundSnapshot {
  tasks:BackgroundTask[];
  log?:{id:string;output:string;truncated:boolean};
}
