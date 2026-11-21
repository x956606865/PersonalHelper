export type TerminalEvent =
  | { id: string; type: 'data'; data: string }
  | { id: string; type: 'exit'; code: number };

export interface TerminalClient {
  create(id: string, cols: number, rows: number, directoryFrom?: string): Promise<void>;
  write(id: string, data: string): Promise<void>;
  writeBinary(id: string, data: string): Promise<void>;
  resize(id: string, cols: number, rows: number): Promise<void>;
  close(id: string): Promise<void>;
  setActive(active: boolean): Promise<void>;
  onEvent(listener: (event: TerminalEvent) => void): () => void;
}
