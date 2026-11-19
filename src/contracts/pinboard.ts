export type WallPin = { id: number; created: number; text: string | null; preview: string | null };

export interface PinboardClient {
  list(): Promise<WallPin[]>;
  addText(text: string): Promise<WallPin>;
  paste(): Promise<WallPin | null>;
  copy(id: number): Promise<void>;
  remove(id: number): Promise<void>;
}

export const pinboardChannels = {
  list: 'pinboard:list', addText: 'pinboard:add-text', paste: 'pinboard:paste',
  copy: 'pinboard:copy', remove: 'pinboard:remove',
} as const;
