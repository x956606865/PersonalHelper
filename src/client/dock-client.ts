import type { DockClient, DockPins } from '../contracts/dock';
import type { Result } from '../contracts/result';
import { interruptedDock, parseDockChanged, parseDockNavigate, parseDockReply, validateDockInput } from '../contracts/dock-wire';
import type { DockOperation } from '../contracts/dock-wire';

export function createDockClient(transport: {
  invoke(operation: DockOperation, input: unknown): Promise<unknown>;
  onChanged(listener: (payload: unknown) => void): () => void;
  onNavigate(listener: (payload: unknown) => void): () => void;
}): DockClient {
  async function request<T>(operation: DockOperation, input: unknown): Promise<Result<T>> {
    const parsed = validateDockInput(operation, input); if (!parsed.ok) return parsed;
    try {
      return (parseDockReply(operation, await transport.invoke(operation, structuredClone(parsed.value))) ?? interruptedDock(operation)) as Result<T>;
    } catch { return interruptedDock(operation); }
  }
  return {
    getPins: () => request<DockPins>('dock.getPins', {}),
    setPinned: input => request('dock.setPinned', input),
    setMouseThrough: input => request('dock.setMouseThrough', input),
    openDirectory: input => request('dock.openDirectory', input),
    openInMain: input => request('dock.openInMain', input),
    subscribe: listener => transport.onChanged(payload => { const pins = parseDockChanged(payload); if (pins) listener(pins); }),
    onNavigate: listener => transport.onNavigate(payload => { const projectId = parseDockNavigate(payload); if (projectId) listener(projectId); }),
  };
}
