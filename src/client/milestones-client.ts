import type { Result } from '../contracts/result';
import { milestoneChangedEventSchema } from '../contracts/milestones';
import type { MilestonesClient } from '../contracts/milestones';
import { parseMilestoneReply, validateMilestoneInput } from '../contracts/milestones-wire';
import type { MilestoneOperation } from '../contracts/milestones-wire';
import { interruptedCore } from '../contracts/task-wire';

export function createMilestonesClient(transport: {
  invoke(operation: MilestoneOperation, input: unknown): Promise<unknown>;
  onChanged(listener: (event: unknown) => void): () => void;
}): MilestonesClient {
  async function request<T>(operation: MilestoneOperation, input: unknown): Promise<Result<T>> {
    const parsed = validateMilestoneInput(operation, input); if (!parsed.ok) return parsed;
    try {
      const result = parseMilestoneReply(operation, await transport.invoke(operation, parsed.value));
      if (result) return result as Result<T>;
    } catch { /* The write may have committed before transport failed. */ }
    return interruptedCore(operation) as Result<T>;
  }
  return {
    create: (input) => request('milestones.create', input), get: (input) => request('milestones.get', input),
    list: (input) => request('milestones.list', input), update: (input) => request('milestones.update', input),
    setTasks: (input) => request('milestones.setTasks', input), setAchieved: (input) => request('milestones.setAchieved', input),
    delete: (input) => request('milestones.delete', input),
    subscribe: (listener) => transport.onChanged((raw) => {
      const event = milestoneChangedEventSchema.safeParse(raw); if (!event.success) return;
      try { listener(event.data); } catch (error) { console.error('Milestone subscriber failed:', error); }
    }),
  };
}
