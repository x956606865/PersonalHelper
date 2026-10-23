import { randomUUID } from 'node:crypto';
import { readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dockPinsFileSchema } from '../contracts/dock';
import type { DockPinsFile } from '../contracts/dock';

/** PROJECT-R35: a missing or damaged file reads as no pins instead of failing the app. */
export async function readDockPins(file: string): Promise<string[]> {
  let text: string;
  try { text = await readFile(file, 'utf8'); } catch { return []; }
  try {
    const parsed = dockPinsFileSchema.safeParse(JSON.parse(text));
    if (parsed.success) return parsed.data.projectIds;
  } catch { /* fall through */ }
  console.error('Ignoring unreadable dock pins file:', file);
  return [];
}

/** Writes through a sibling temp file so a crash never leaves half a file behind. */
export async function writeDockPins(file: string, projectIds: string[]): Promise<void> {
  const content: DockPinsFile = dockPinsFileSchema.parse({ version: 1, projectIds });
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    await writeFile(temp, JSON.stringify(content, null, 2) + '\n', { mode: 0o600 });
    await rename(temp, file);
  } catch (error) { await rm(temp, { force: true }); throw error; }
}
