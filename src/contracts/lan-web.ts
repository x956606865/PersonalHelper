export type WebAccess = { urls: string[]; code: string | null; error: string | null };
export interface LanWebClient {
  access(): Promise<WebAccess>;
  open(): Promise<void>;
  requireCode(enabled: boolean): Promise<WebAccess>;
}
export const lanWebChannel = 'lan-web';
