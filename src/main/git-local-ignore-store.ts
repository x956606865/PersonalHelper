import { z } from 'zod';
import { readJsonFile, writeJsonFile } from './json-file';

const localIgnoreFileSchema = z.strictObject({
  version: z.literal(1),
  repositories: z.record(z.string(), z.string()),
});

/**
 * GIT-R35: App-only local ignore rules per repositoryId, persisted in `userData/git-local-ignore.json`.
 * Falls back to an in-memory map when `file` is omitted (e.g. isolated unit tests).
 */
export class GitLocalIgnoreStore {
  private writes: Promise<void> = Promise.resolve();
  private readonly memory = new Map<string, string>();

  constructor(private readonly file?: string) {}

  async get(repositoryId: string): Promise<string> {
    if (!this.file) return this.memory.get(repositoryId) ?? '';
    const data = await readJsonFile(this.file, localIgnoreFileSchema);
    return data?.repositories[repositoryId] ?? '';
  }

  set(repositoryId: string, rulesText: string): Promise<string> {
    const normalized = rulesText.slice(0, 32_768);
    if (!this.file) {
      if (normalized.trim()) this.memory.set(repositoryId, normalized);
      else this.memory.delete(repositoryId);
      return Promise.resolve(normalized);
    }
    const next = this.writes.then(async () => {
      const existing = (await readJsonFile(this.file!, localIgnoreFileSchema))?.repositories ?? {};
      const repositories = { ...existing };
      if (normalized.trim()) repositories[repositoryId] = normalized;
      else delete repositories[repositoryId];
      await writeJsonFile(this.file!, localIgnoreFileSchema.parse({ version: 1, repositories }));
    });
    this.writes = next.catch(() => undefined);
    return next.then(() => normalized);
  }
}
