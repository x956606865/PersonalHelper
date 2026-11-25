import { randomUUID } from 'node:crypto';
import { link, readFile, rename, rm, writeFile } from 'node:fs/promises';
import type { z } from 'zod';

/** A missing, unparsable or invalid file reads as `undefined`, so small settings files never fail the app. */
export async function readJsonFile<T>(file: string, schema: z.ZodType<T>): Promise<T | undefined> {
  let text: string;
  try { text = await readFile(file, 'utf8'); } catch { return undefined; }
  try {
    const parsed = schema.safeParse(JSON.parse(text));
    if (parsed.success) return parsed.data;
  } catch { /* fall through */ }
  console.error('Ignoring unreadable settings file:', file);
  return undefined;
}

/** Writes through a sibling temp file so a crash never leaves half a file behind. */
export async function writeJsonFile(file: string, content: unknown, createOnly = false): Promise<void> {
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, JSON.stringify(content, null, 2) + '\n', { mode: 0o600 });
    if (createOnly) { await link(temp, file); await rm(temp); }
    else await rename(temp, file);
  } catch (error) { await rm(temp, { force: true }); throw error; }
}
