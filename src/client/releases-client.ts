import { releasesChangedSchema } from '../contracts/releases';
import type { ReleasesClient } from '../contracts/releases';
import { interruptedReleases, parseReleasesReply, validateReleasesInput } from '../contracts/releases-wire';
import type { ReleasesOperation } from '../contracts/releases-wire';
import type { Result } from '../contracts/result';

export function createReleasesClient(transport: {
  invoke(operation: ReleasesOperation, input: unknown): Promise<unknown>;
  onChanged(listener: (event: unknown) => void): () => void;
}): ReleasesClient {
  async function request<T>(operation: ReleasesOperation, input: unknown): Promise<Result<T>> {
    const parsed = validateReleasesInput(operation, input);
    if (!parsed.ok) return parsed;
    const bound = structuredClone(parsed.value);
    try {
      return (parseReleasesReply(operation, await transport.invoke(operation, structuredClone(bound)), bound)
        ?? interruptedReleases(operation)) as Result<T>;
    } catch { return interruptedReleases(operation); }
  }
  return {
    getSource: () => request('releases.getSource', {}),
    setSource: input => request('releases.setSource', input),
    clearSource: input => request('releases.clearSource', input),
    refresh: () => request('releases.refresh', {}),
    listVolumes: input => request('releases.listVolumes', input),
    setExcluded: input => request('releases.setExcluded', input),
    subscribe: listener => transport.onChanged(raw => {
      const event = releasesChangedSchema.safeParse(raw);
      if (!event.success) return;
      try { listener(event.data); } catch {}
    }),
  };
}
