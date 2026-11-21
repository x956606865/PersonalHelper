export type ClipKind = 'text' | 'png';
export type ClipboardEntry = { id: number; kind: ClipKind; preview: string; device: string; local: boolean; created: number };
export type SendResult = { delivered: number; total: number };
export type ClipboardState = { auto: boolean; peers: string[]; networkError: string | null; clipboardError: string | null; lastSend: SendResult | null };
export type ClipboardPage = { entries: ClipboardEntry[]; more: boolean };

export type HistoryQuery = { limit: number; kind?: ClipKind; search?: string; before?: number };

export function validHistoryQuery(input: unknown): input is HistoryQuery {
  if (!input || typeof input !== 'object') return false;
  const q = input as HistoryQuery;
  return Number.isInteger(q.limit) && q.limit >= 1 && q.limit <= 100 &&
    (q.kind === undefined || q.kind === 'text' || q.kind === 'png') &&
    (q.search === undefined || (typeof q.search === 'string' && q.search.length <= 256)) &&
    (q.before === undefined || (Number.isSafeInteger(q.before) && q.before > 0));
}

export interface SharedClipboardClient {
  state(): Promise<ClipboardState>;
  list(query: number | HistoryQuery): Promise<ClipboardPage>;
  send(): Promise<SendResult>;
  setAuto(enabled: boolean): Promise<void>;
  restore(id: number): Promise<void>;
  remove(id: number): Promise<void>;
  clear(): Promise<void>;
  subscribe(listener: () => void): () => void;
}

export const sharedClipboardChannel = 'shared-clipboard';
export const sharedClipboardChanged = 'shared-clipboard:changed';
export const clipBytes = { text: 1024 ** 2, png: 16 * 1024 ** 2 } as const;
