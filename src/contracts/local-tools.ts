import { z } from 'zod';
import { taskIdSchema } from './result';
import type { Result } from './result';
import { serviceCommandSchema, servicePortSchema } from './services';
import { instantSchema } from './task-dates';

export const LOCAL_TOOLS_CONTRACT_VERSION = '0.1.0' as const;
export const LOCAL_TOOLS_LIMITS = { ports: 16, outputBytes: 16 * 1024, commandMs: 10_000 } as const;

// DASH-R11: who listens on a port. Only the current user's processes are visible without elevated rights.
const pidSchema = z.number().int().min(1);
export const portListenerSchema = z.strictObject({ pid: pidSchema, command: z.string(), user: z.string() });
export const portUsageSchema = z.strictObject({ port: servicePortSchema, listeners: z.array(portListenerSchema) });
export type PortUsage = z.infer<typeof portUsageSchema>;
export const watchedPortsSchema = z.array(servicePortSchema).min(1).max(LOCAL_TOOLS_LIMITS.ports)
  .refine(ports => new Set(ports).size === ports.length, '端口不能重复。');
export const listPortsSchema = z.strictObject({ ports: watchedPortsSchema });
/** The process is named by pid and port together; main ends it only while that pid still listens on that port. */
export const endPortProcessSchema = z.strictObject({ port: servicePortSchema, pid: pidSchema });

// DASH-R12: Homebrew services.
export const brewServiceNameSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9@._+-]{0,127}$/);
export const brewServiceSchema = z.strictObject({ name: brewServiceNameSchema,
  /** Homebrew's own word: started, none, stopped, error, scheduled, unknown. */
  status: z.string() });
export type BrewService = z.infer<typeof brewServiceSchema>;
export const brewSnapshotSchema = z.discriminatedUnion('state', [
  z.strictObject({ state: z.literal('ready'), services: z.array(brewServiceSchema) }),
  z.strictObject({ state: z.literal('not_installed') }),
  z.strictObject({ state: z.literal('unavailable'), message: z.string() }),
]);
export type BrewSnapshot = z.infer<typeof brewSnapshotSchema>;
export const brewActionSchema = z.strictObject({ name: brewServiceNameSchema, action: z.enum(['start', 'stop', 'restart']) });

// DASH-R13: a command the user wrote, run in their login shell.
export const runCommandSchema = z.strictObject({ command: serviceCommandSchema,
  /** Runs in this project's home directory; `null` runs in the user's home directory. No path crosses IPC. */
  projectId: taskIdSchema.nullable() });
export const commandRunSchema = z.strictObject({
  exitCode: z.number().int().nullable(), timedOut: z.boolean(),
  /** stdout followed by stderr; only the tail is kept when it is long. */
  output: z.string(), truncated: z.boolean(), ranAt: instantSchema,
});
export type CommandRun = z.infer<typeof commandRunSchema>;

/** `window.reiPanel.localTools`. */
export interface LocalToolsClient {
  listPorts(input: z.input<typeof listPortsSchema>): Promise<Result<PortUsage[]>>;
  endPortProcess(input: z.input<typeof endPortProcessSchema>): Promise<Result<PortUsage[]>>;
  listBrewServices(): Promise<Result<BrewSnapshot>>;
  brewAction(input: z.input<typeof brewActionSchema>): Promise<Result<BrewSnapshot>>;
  runCommand(input: z.input<typeof runCommandSchema>): Promise<Result<CommandRun>>;
}
