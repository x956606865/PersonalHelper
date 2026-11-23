export const refreshSeconds = [2, 5, 10, 30] as const;
export const defaultRefreshSeconds = 5;

export interface Capacity {
  used: number;
  total: number;
}
export interface SystemSample {
  sampledAt: number;
  warming: boolean;
  cpu: number | null;
  memory: Capacity | null;
  disk: Capacity | null;
  diskPath?:string;
  network: { down: number; up: number } | null;
}

export interface ProcessRow { pid:number; name:string; cpu:number|null; memory:number }
export interface ProcessSample { sampledAt:number; warming:boolean; cpu:ProcessRow[]; memory:ProcessRow[] }
