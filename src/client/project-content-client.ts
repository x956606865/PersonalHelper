import type { Result } from '../contracts/result';
import { documentChangedEventSchema } from '../contracts/project-content';
import type { ProjectContentClient } from '../contracts/project-content';
import { parseProjectContentReply, validateProjectContentInput } from '../contracts/project-content-wire';
import type { ProjectContentOperation } from '../contracts/project-content-wire';

export function createProjectContentClient(transport: {
  invoke(operation: ProjectContentOperation, input: unknown): Promise<unknown>;
  onChanged(listener: (event: unknown) => void): () => void;
}): ProjectContentClient {
  async function request<T>(operation: ProjectContentOperation, input: unknown): Promise<Result<T>> {
    const parsed = validateProjectContentInput(operation, input); if (!parsed.ok) return parsed;
    const interrupted = (): Result<T> => ['saveNote', 'createDocument', 'updateDocument', 'restoreDocumentVersion', 'deleteDocument', 'importAttachment', 'exportAttachment'].includes(operation)
      ? { ok: false, error: { code: 'OUTCOME_UNKNOWN', writeOutcome: 'unknown', message: '无法确认操作结果，请重新读取内容或检查另存目标，不要直接重发。' } }
      : { ok: false, error: { code: 'CORE_UNAVAILABLE', writeOutcome: 'not_committed', message: '项目内容能力暂不可用。' } };
    try {
      const result = parseProjectContentReply(operation, await transport.invoke(operation, parsed.value));
      return result ? result as Result<T> : interrupted();
    } catch { return interrupted(); }
  }
  return {
    getNote: (input) => request('getNote', input), saveNote: (input) => request('saveNote', input),
    createDocument: (input) => request('createDocument', input), getDocument: (input) => request('getDocument', input),
    listDocuments: (input) => request('listDocuments', input), updateDocument: (input) => request('updateDocument', input),
    listDocumentVersions: input => request('listDocumentVersions', input), getDocumentVersion: input => request('getDocumentVersion', input),
    restoreDocumentVersion: input => request('restoreDocumentVersion', input),
    deleteDocument: (input) => request('deleteDocument', input), chooseFiles: () => request('chooseFiles', {}),
    importAttachment: (input) => request('importAttachment', input), getPreview: (input) => request('getPreview', input),
    revealAttachment: (input) => request('revealAttachment', input), exportAttachment: (input) => request('exportAttachment', input),
    openLink: (input) => request('openLink', input),
    subscribe: (listener) => transport.onChanged((raw) => {
      const event = documentChangedEventSchema.safeParse(raw); if (!event.success) return;
      try { listener(event.data); } catch (error) { console.error('Document subscriber failed:', error); }
    }),
  };
}
