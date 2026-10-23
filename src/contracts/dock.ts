import { z } from 'zod';
import { taskIdSchema } from './result';
import type { Result } from './result';

export const DOCK_CONTRACT_VERSION = '0.1.0' as const;
/** Generous cap; the marker column scrolls instead of refusing pins (PROJECT-R36). */
export const DOCK_PIN_LIMIT = 100;

const pinnedIdsSchema = z.array(taskIdSchema).max(DOCK_PIN_LIMIT)
  .refine(ids => new Set(ids).size === ids.length, '固定项目不能重复。');
/** On-disk shape of `userData/project-dock.json`; a local preference, not part of the task database. */
export const dockPinsFileSchema = z.strictObject({ version: z.literal(1), projectIds: pinnedIdsSchema });
export type DockPinsFile = z.infer<typeof dockPinsFileSchema>;
/** Pins in marker order, already narrowed to projects that exist and are active. */
export const dockPinsSchema = z.strictObject({ projectIds: pinnedIdsSchema });
export type DockPins = z.infer<typeof dockPinsSchema>;

export const setDockPinnedSchema = z.strictObject({ projectId: taskIdSchema, pinned: z.boolean() });
export const setDockMouseThroughSchema = z.strictObject({ through: z.boolean() });

export type WindowKind = 'main' | 'dock';
/** Passed through `additionalArguments`; the dock loads the same page as the main window. */
export const DOCK_WINDOW_ARGUMENT = '--reipanel-window=dock';

/** PROJECT-R35—R37: `window.reiPanel.dock`. `setMouseThrough` only works from the dock window. */
export interface DockClient {
  getPins(): Promise<Result<DockPins>>;
  setPinned(input: z.input<typeof setDockPinnedSchema>): Promise<Result<DockPins>>;
  setMouseThrough(input: z.input<typeof setDockMouseThroughSchema>): Promise<Result<{ through: boolean }>>;
  subscribe(listener: (pins: DockPins) => void): () => void;
}
