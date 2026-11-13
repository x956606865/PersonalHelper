import { z } from 'zod';
import { resultSchema, validate } from './result';
import type { Result } from './result';
import { brewActionSchema, brewSnapshotSchema, commandRunSchema, endPortProcessSchema, listPortsSchema, portUsageSchema, runCommandSchema } from './local-tools';
import type { BrewSnapshot, CommandRun, PortUsage } from './local-tools';

// Renderer → main. Main runs lsof, brew and the user's shell.
export const localToolsInputSchemas = {
  'localTools.listPorts': listPortsSchema,
  'localTools.endPortProcess': endPortProcessSchema,
  'localTools.listBrewServices': z.strictObject({}),
  'localTools.brewAction': brewActionSchema,
  'localTools.runCommand': runCommandSchema,
} as const;
export type LocalToolsOperation = keyof typeof localToolsInputSchemas;
export const localToolsOperationNames = Object.keys(localToolsInputSchemas) as [LocalToolsOperation, ...LocalToolsOperation[]];
export const localToolsChannels: Record<LocalToolsOperation, string> = {
  'localTools.listPorts': 'local-tools:list-ports', 'localTools.endPortProcess': 'local-tools:end-port-process',
  'localTools.listBrewServices': 'local-tools:list-brew-services', 'localTools.brewAction': 'local-tools:brew-action',
  'localTools.runCommand': 'local-tools:run-command',
};

const ports = z.array(portUsageSchema);
const outputs = {
  'localTools.listPorts': ports, 'localTools.endPortProcess': ports,
  'localTools.listBrewServices': brewSnapshotSchema, 'localTools.brewAction': brewSnapshotSchema,
  'localTools.runCommand': commandRunSchema,
} as const;
export type LocalToolsValue = PortUsage[] | BrewSnapshot | CommandRun;
const reads = new Set<LocalToolsOperation>(['localTools.listPorts', 'localTools.listBrewServices']);

export function validateLocalToolsInput(operation: LocalToolsOperation, input: unknown): Result<unknown> {
  return validate(localToolsInputSchemas[operation] as z.ZodType<unknown>, input);
}
export function parseLocalToolsReply(operation: LocalToolsOperation, input: unknown): Result<LocalToolsValue> | undefined {
  const parsed = resultSchema(outputs[operation] as z.ZodType<LocalToolsValue>).safeParse(input);
  return parsed.success ? parsed.data : undefined;
}
export function interruptedLocalTools(operation: LocalToolsOperation): Result<never> {
  return reads.has(operation)
    ? { ok: false, error: { code: 'CORE_UNAVAILABLE', writeOutcome: 'not_committed', message: '暂时读不到本机状态。' } }
    : { ok: false, error: { code: 'OUTCOME_UNKNOWN', writeOutcome: 'unknown', message: '未能确认这个操作是否完成，请查看最新状态。' } };
}
