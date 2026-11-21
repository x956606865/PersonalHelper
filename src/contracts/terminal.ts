import type { TerminalWorkspace } from './terminal-workspace';

export type TerminalEvent =
  | { id: string; type: 'data'; data: string }
  | { id: string; type: 'exit'; code: number };

export interface TerminalReloadRequest { count: number; force: boolean }

export interface TerminalClient {
  pathForFile(file: File): string;
  focusWindow(): Promise<void>;
  openWebLink(url: string): Promise<void>;
  create(id: string, cols: number, rows: number, directoryFrom?: string, cwd?: string): Promise<void>;
  getWorkspace(): Promise<TerminalWorkspace | null>;
  setWorkspace(workspace: TerminalWorkspace | null): Promise<void>;
  write(id: string, data: string): Promise<void>;
  writeBinary(id: string, data: string): Promise<void>;
  resize(id: string, cols: number, rows: number): Promise<void>;
  close(id: string): Promise<void>;
  setActive(active: boolean): Promise<void>;
  onEvent(listener: (event: TerminalEvent) => void): () => void;
  onReloadRequested(listener: (request: TerminalReloadRequest) => void): () => void;
  confirmReload(force: boolean): Promise<void>;
}

// Shared with Electron so its View menu yields the same keys that the terminal handles.
export function terminalFontShortcut(key: string, shift: boolean): 'larger' | 'smaller' | 'reset' | undefined {
  if (key === '+' || key === '=') return 'larger';
  if (!shift && key === '-') return 'smaller';
  if (!shift && key === '0') return 'reset';
}
