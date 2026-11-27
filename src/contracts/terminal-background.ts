export interface BatchTarget {pane:string;cwd:string}
export interface BackgroundTask {
  id:string;
  host:string;
  cwd:string;
  command:string;
  started:number;
  status:'running'|'stopping'|'stopped'|'unconfirmed'|'succeeded'|'failed';
  code?:number;
  transfer?:{direction:'upload'|'download';total:number;done:number;file:string;bytes:number;disconnected?:boolean;destination?:string};
  batch?:{id:string;name:string;attempt:number};
}
export interface BackgroundSnapshot {
  tasks:BackgroundTask[];
  pending?:import('./terminal').TransferSelection[];
  log?:{id:string;output:string;truncated:boolean};
}
