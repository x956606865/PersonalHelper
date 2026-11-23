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
  network: { down: number; up: number } | null;
}
