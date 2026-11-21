import type { WallBackground, WallPin, WallTaskRow } from './pinboard';

export type WebWall = {
  background: WallBackground;
  pins: WallPin[];
  rows: Record<number, WallTaskRow[]>;
};

export type WebAccess = { urls: string[]; code: string | null; error: string | null };
export interface LanWebClient {
  access(): Promise<WebAccess>;
  open(): Promise<void>;
  requireCode(enabled: boolean): Promise<WebAccess>;
}
export const lanWebChannel = 'lan-web';
