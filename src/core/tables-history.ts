import type { TableDocument, TableHistoryState } from '../contracts/tables';

interface TableHistoryBucket {
  past: TableDocument[];
  future: TableDocument[];
}

function sameStructure(a: TableDocument, b: TableDocument): boolean {
  return (
    a.name === b.name &&
    a.icon === b.icon &&
    a.group === b.group &&
    a.projectId === b.projectId &&
    JSON.stringify(a.columns) === JSON.stringify(b.columns) &&
    JSON.stringify(a.views) === JSON.stringify(b.views) &&
    JSON.stringify(a.rows) === JSON.stringify(b.rows)
  );
}

/**
 * TABLE-R15: Bounded per-table undo/redo snapshot stack shared by FileTablesStore and MockTablesClient.
 */
export class TableHistoryStack {
  private readonly buckets = new Map<string, TableHistoryBucket>();

  constructor(private readonly maxEntries = 50) {}

  private bucket(tableId: string): TableHistoryBucket {
    let b = this.buckets.get(tableId);
    if (!b) {
      b = { past: [], future: [] };
      this.buckets.set(tableId, b);
    }
    return b;
  }

  record(tableId: string, before: TableDocument, after: TableDocument): void {
    if (sameStructure(before, after)) return;
    const b = this.bucket(tableId);
    b.past.push(structuredClone(before));
    if (b.past.length > this.maxEntries) {
      b.past.splice(0, b.past.length - this.maxEntries);
    }
    b.future = [];
  }

  undo(tableId: string, current: TableDocument): TableDocument | null {
    const b = this.buckets.get(tableId);
    if (!b || b.past.length === 0) return null;
    const prev = b.past.pop()!;
    b.future.push(structuredClone(current));
    if (b.future.length > this.maxEntries) {
      b.future.splice(0, b.future.length - this.maxEntries);
    }
    return structuredClone(prev);
  }

  redo(tableId: string, current: TableDocument): TableDocument | null {
    const b = this.buckets.get(tableId);
    if (!b || b.future.length === 0) return null;
    const next = b.future.pop()!;
    b.past.push(structuredClone(current));
    if (b.past.length > this.maxEntries) {
      b.past.splice(0, b.past.length - this.maxEntries);
    }
    return structuredClone(next);
  }

  state(tableId: string): TableHistoryState {
    const b = this.buckets.get(tableId);
    return {
      canUndo: Boolean(b && b.past.length > 0),
      canRedo: Boolean(b && b.future.length > 0),
    };
  }

  clear(tableId: string): void {
    this.buckets.delete(tableId);
  }
}
