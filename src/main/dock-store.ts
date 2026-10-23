import { dockPinsFileSchema } from '../contracts/dock';
import { readJsonFile, writeJsonFile } from './json-file';

/** PROJECT-R35: a missing or damaged file reads as no pins instead of failing the app. */
export async function readDockPins(file: string): Promise<string[]> {
  return (await readJsonFile(file, dockPinsFileSchema))?.projectIds ?? [];
}

export async function writeDockPins(file: string, projectIds: string[]): Promise<void> {
  await writeJsonFile(file, dockPinsFileSchema.parse({ version: 1, projectIds }));
}
