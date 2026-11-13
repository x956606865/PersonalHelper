import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { DEFAULT_BOARD_NAME, dashboardFileSchema, dashboardFileV1Schema } from '../contracts/dashboard';
import type { DashboardCard, DashboardLayout } from '../contracts/dashboard';
import { readJsonFile, writeJsonFile } from './json-file';

const firstBoard = (cards: DashboardCard[]): DashboardLayout => ({ boards: [{ id: randomUUID(), name: DEFAULT_BOARD_NAME, cards }] });

/**
 * DASH-R4: a missing or damaged file reads as one empty board instead of failing the app.
 * DASH-R15: a file from before there were several boards becomes the first board, with its cards.
 */
export async function readDashboardLayout(file: string): Promise<DashboardLayout> {
  const stored = await readJsonFile(file, z.union([dashboardFileSchema, dashboardFileV1Schema]));
  return !stored ? firstBoard([]) : stored.version === 1 ? firstBoard(stored.cards) : { boards: stored.boards };
}

export async function writeDashboardLayout(file: string, layout: DashboardLayout): Promise<void> {
  await writeJsonFile(file, dashboardFileSchema.parse({ version: 2, boards: layout.boards }));
}
