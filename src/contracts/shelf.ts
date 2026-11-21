import type { InboxItem } from './pinboard';

export type ShelfDragMode = 'copy' | 'move';

export interface ShelfDropBridge {
  gesture(state: 'enter' | 'leave' | 'drop'): Promise<void>;
  list(limit: number): Promise<InboxItem[]>;
  subscribe(listener: () => void): () => void;
  drag(id: number, mode: ShelfDragMode): Promise<void>;
  remove(id: number): Promise<void>;
  save(file: File): Promise<void>;
  image(url: string): Promise<void>;
  failed(message: string): Promise<void>;
}
declare global { interface Window { shelfDrop: ShelfDropBridge } }
