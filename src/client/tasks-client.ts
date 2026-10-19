import type { Result } from '../contracts/result';
import { taskChangedEventSchema } from '../contracts/tasks';
import type { Task, TaskPage, TasksClient } from '../contracts/tasks';
import { interrupted, parseTaskReply, validateTaskInput } from '../contracts/task-wire';
import type { TaskOperation, TaskReply } from '../contracts/task-wire';

interface TaskTransport {
  invoke(operation: TaskOperation, input: unknown): Promise<unknown>;
  onChanged(listener: (event: unknown) => void): () => void;
}

/** Used inside preload; the UI receives only named methods and subscribe. */
export function createTasksClient(transport: TaskTransport): TasksClient {
  function request(operation: 'list', input: unknown): Promise<Result<TaskPage>>;
  function request(operation: Exclude<TaskOperation, 'list'>, input: unknown): Promise<Result<Task>>;
  async function request(operation: TaskOperation, input: unknown): Promise<TaskReply> {
    const parsed = validateTaskInput(operation, input);
    if (!parsed.ok) return parsed;
    try {
      return parseTaskReply(operation, await transport.invoke(operation, parsed.value)) ?? interrupted(operation);
    } catch { return interrupted(operation); }
  }
  return {
    create: (input) => request('create', input), get: (input) => request('get', input),
    list: (input = {}) => request('list', input), update: (input) => request('update', input),
    setCompleted: (input) => request('setCompleted', input),
    setRecurrence: (input) => request('setRecurrence', input),
    undoRecurrenceCompletion: (input) => request('undoRecurrenceCompletion', input),
    createSubtask: (input) => request('createSubtask', input), updateSubtask: (input) => request('updateSubtask', input),
    setSubtaskCompleted: (input) => request('setSubtaskCompleted', input), deleteSubtask: (input) => request('deleteSubtask', input),
    reorderSubtasks: (input) => request('reorderSubtasks', input),
    setProject: (input) => request('setProject', input), setListMembership: (input) => request('setListMembership', input),
    subscribe: (listener) => transport.onChanged((raw) => {
      const parsed = taskChangedEventSchema.safeParse(raw);
      if (!parsed.success) return;
      try { listener(parsed.data); } catch (error) { console.error('Task subscriber failed:', error); }
    }),
  };
}
