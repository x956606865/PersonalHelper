export interface Pm2Process {
  id:number; name:string; status:string; restarts:number; cpu:number; memory:number;
}
export type Pm2View =
  | {kind:'missing'|'inactive'}
  | {kind:'list';processes:Pm2Process[]}
  | {kind:'logs';output:string};
