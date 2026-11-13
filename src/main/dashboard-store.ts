import { dashboardFileSchema } from '../contracts/dashboard';
import type { DashboardLayout } from '../contracts/dashboard';
import { readJsonFile, writeJsonFile } from './json-file';

/** DASH-R4: a missing or damaged file reads as an empty board instead of failing the app. */
export async function readDashboardLayout(file: string): Promise<DashboardLayout> {
  return { cards: (await readJsonFile(file, dashboardFileSchema))?.cards ?? [] };
}

export async function writeDashboardLayout(file: string, layout: DashboardLayout): Promise<void> {
  await writeJsonFile(file, dashboardFileSchema.parse({ version: 1, cards: layout.cards }));
}
