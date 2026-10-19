import type { Result } from '../contracts/result';
import type { TaskNotesClient } from '../contracts/task-notes';
import { parseTaskNotesReply, validateTaskNotesInput } from '../contracts/task-notes-wire';
import type { TaskNotesOperation } from '../contracts/task-notes-wire';

export function createTaskNotesClient(invoke: (operation: TaskNotesOperation, input: unknown) => Promise<unknown>): TaskNotesClient {
  async function request<T>(operation: TaskNotesOperation, input: unknown): Promise<Result<T>> {
    const parsed = validateTaskNotesInput(operation, input); if (!parsed.ok) return parsed;
    const interrupted = (): Result<T> => ['save', 'importAttachment', 'exportAttachment'].includes(operation)
      ? { ok: false, error: { code: 'OUTCOME_UNKNOWN', writeOutcome: 'unknown', message: '无法确认操作结果，请重新读取备注或检查另存目标，不要直接重发。' } }
      : { ok: false, error: { code: 'CORE_UNAVAILABLE', writeOutcome: 'not_committed', message: '备注与附件能力暂不可用。' } };
    try {
      const result = parseTaskNotesReply(operation, await invoke(operation, parsed.value));
      return result ? result as Result<T> : interrupted();
    } catch { return interrupted(); }
  }
  return { get: (input) => request('get', input), save: (input) => request('save', input), chooseFiles: () => request('chooseFiles', {}),
    importAttachment: (input) => request('importAttachment', input), getPreview: (input) => request('getPreview', input),
    revealAttachment: (input) => request('revealAttachment', input), exportAttachment: (input) => request('exportAttachment', input),
    openLink: (input) => request('openLink', input) };
}
