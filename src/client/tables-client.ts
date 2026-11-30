import type { Result } from '../contracts/result';
import type { TablesClient } from '../contracts/tables';
import { interruptedTables, parseTablesReply, validateTablesInput } from '../contracts/tables-wire';
import type { TablesOperation } from '../contracts/tables-wire';

export function createTablesClient(transport: {
  invoke(operation: TablesOperation, input: unknown): Promise<unknown>;
  onChanged(listener: () => void): () => void;
}): TablesClient {
  async function request<T>(operation: TablesOperation, input: unknown): Promise<Result<T>> {
    const parsed = validateTablesInput(operation, input);
    if (!parsed.ok) return parsed as Result<never>;
    try {
      const reply = await transport.invoke(operation, structuredClone(parsed.value));
      return (parseTablesReply(operation, reply) ?? interruptedTables(operation)) as Result<T>;
    } catch {
      return interruptedTables(operation);
    }
  }

  return {
    list: () => request('tables.list', {}),
    get: (tableId) => request('tables.get', { tableId }),
    create: (input) => request('tables.create', input),
    updateMeta: (input) => request('tables.updateMeta', input),
    duplicate: (tableId) => request('tables.duplicate', { tableId }),
    remove: (tableId) => request('tables.remove', { tableId }),
    apply: (tableId, command) => request('tables.apply', { tableId, command }),
    undo: (tableId) => request('tables.undo', { tableId }),
    redo: (tableId) => request('tables.redo', { tableId }),
    history: (tableId) => request('tables.history', { tableId }),
    listTemplates: () => request('tables.listTemplates', {}),
    saveTemplate: (input) => request('tables.saveTemplate', input),
    deleteTemplate: (templateId) => request('tables.deleteTemplate', { templateId }),
    copyText: (text) => request('tables.copyText', { text }),
    openLink: (url) => request('tables.openLink', { url }),
    subscribe: (listener) => transport.onChanged(listener),
  };
}
