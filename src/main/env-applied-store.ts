import { envAppliedFileSchema } from '../contracts/env-applied';
import type { EnvApplied } from '../contracts/env-applied';
import { readJsonFile, writeJsonFile } from './json-file';

/** ENV-R20: the last apply or restore per target, kept beside the database in `userData`. */
export class EnvAppliedStore {
  private writes: Promise<void> = Promise.resolve();
  constructor(private readonly file: string) {}

  async get(targetId: string): Promise<EnvApplied | null> {
    return (await readJsonFile(this.file, envAppliedFileSchema))?.targets[targetId] ?? null;
  }

  /** Writes are serialized so two targets committed together never overwrite each other's entry. */
  record(targetId: string, applied: EnvApplied): Promise<void> {
    const next = this.writes.then(async () => {
      const targets = (await readJsonFile(this.file, envAppliedFileSchema))?.targets ?? {};
      await writeJsonFile(this.file, envAppliedFileSchema.parse({ version: 1, targets: { ...targets, [targetId]: applied } }));
    });
    this.writes = next.catch(() => undefined);
    return next;
  }
}
