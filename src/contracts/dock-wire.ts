import { z } from 'zod';
import { resultSchema, validate } from './result';
import type { Result } from './result';
import { dockDirectoryTargetSchema, dockPinsSchema, dockProjectRefSchema, setDockMouseThroughSchema, setDockPinnedSchema } from './dock';
import type { DockPins } from './dock';

// Renderer → main. Main owns the pins file and the dock window.
export const dockInputSchemas = {
  'dock.getPins': z.strictObject({}),
  'dock.setPinned': setDockPinnedSchema,
  'dock.setMouseThrough': setDockMouseThroughSchema,
  'dock.openDirectory': dockDirectoryTargetSchema,
  'dock.openInMain': dockProjectRefSchema,
} as const;
export type DockOperation = keyof typeof dockInputSchemas;
export const dockOperationNames = Object.keys(dockInputSchemas) as [DockOperation, ...DockOperation[]];
export const dockChannels: Record<DockOperation, string> = {
  'dock.getPins': 'dock:get-pins', 'dock.setPinned': 'dock:set-pinned', 'dock.setMouseThrough': 'dock:set-mouse-through',
  'dock.openDirectory': 'dock:open-directory', 'dock.openInMain': 'dock:open-in-main',
};
/** Main → every window: the narrowed pins after any change. */
export const DOCK_CHANGED_CHANNEL = 'dock:changed';
/** Main → main window: `{ projectId }` to show after `dock.openInMain`. */
export const DOCK_NAVIGATE_CHANNEL = 'dock:navigate';

const outputs = {
  'dock.getPins': dockPinsSchema,
  'dock.setPinned': dockPinsSchema,
  'dock.setMouseThrough': z.strictObject({ through: z.boolean() }),
  'dock.openDirectory': z.strictObject({ opened: z.literal(true) }),
  'dock.openInMain': dockProjectRefSchema,
} as const;
export type DockValue = DockPins | { through: boolean } | { opened: true } | { projectId: string };
export function validateDockInput(operation: DockOperation, input: unknown): Result<unknown> {
  return validate(dockInputSchemas[operation] as z.ZodType<unknown>, input);
}
export function parseDockReply(operation: DockOperation, input: unknown): Result<DockValue> | undefined {
  const parsed = resultSchema(outputs[operation] as z.ZodType<DockValue>).safeParse(input);
  return parsed.success ? parsed.data : undefined;
}
export function parseDockChanged(input: unknown): DockPins | undefined {
  const parsed = dockPinsSchema.safeParse(input);
  return parsed.success ? parsed.data : undefined;
}
export function parseDockNavigate(input: unknown): string | undefined {
  const parsed = dockProjectRefSchema.safeParse(input);
  return parsed.success ? parsed.data.projectId : undefined;
}
export function interruptedDock(operation: DockOperation): Result<never> {
  return operation === 'dock.setPinned'
    ? { ok: false, error: { code: 'OUTCOME_UNKNOWN', writeOutcome: 'unknown', message: '未能确认固定状态是否保存，请重新查看。' } }
    : { ok: false, error: { code: 'CORE_UNAVAILABLE', writeOutcome: 'not_committed', message: '边缘面板暂不可用。' } };
}
