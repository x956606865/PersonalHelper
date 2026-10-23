import type { DidaImportClient } from '../contracts/dida-import';
import type { Result } from '../contracts/result';
import { interruptedDidaImport, parseDidaImportReply, validateDidaImportInput } from '../contracts/dida-import-wire';
import type { DidaImportOperation } from '../contracts/dida-import-wire';

export function createDidaImportClient(transport: { invoke(operation: DidaImportOperation, input: unknown): Promise<unknown> }): DidaImportClient {
  async function request<T>(operation: DidaImportOperation, input: unknown): Promise<Result<T>> {
    const parsed = validateDidaImportInput(operation, input); if (!parsed.ok) return parsed;
    try {
      return (parseDidaImportReply(operation, await transport.invoke(operation, structuredClone(parsed.value))) ?? interruptedDidaImport(operation)) as Result<T>;
    } catch { return interruptedDidaImport(operation); }
  }
  return {
    getStatus: () => request('didaImport.getStatus', {}),
    setCredentials: input => request('didaImport.setCredentials', input),
    connect: () => request('didaImport.connect', {}),
    disconnect: () => request('didaImport.disconnect', {}),
    listRemoteLists: () => request('didaImport.listRemoteLists', {}),
    setListTarget: input => request('didaImport.setListTarget', input),
    run: () => request('didaImport.run', {}),
  };
}
