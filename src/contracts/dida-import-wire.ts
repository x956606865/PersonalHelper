import { z } from 'zod';
import { resultSchema, validate } from './result';
import type { Result } from './result';
import { didaImportReportSchema, didaImportStatusSchema, didaRemoteListSchema, setDidaCredentialsSchema, setDidaListTargetSchema } from './dida-import';
import type { DidaImportReport, DidaImportStatus, DidaRemoteList } from './dida-import';

// Renderer → main. Main owns the credentials file and is the only side that talks to Dida.
export const didaImportInputSchemas = {
  'didaImport.getStatus': z.strictObject({}),
  'didaImport.setCredentials': setDidaCredentialsSchema,
  'didaImport.connect': z.strictObject({}),
  'didaImport.disconnect': z.strictObject({}),
  'didaImport.listRemoteLists': z.strictObject({}),
  'didaImport.setListTarget': setDidaListTargetSchema,
  'didaImport.run': z.strictObject({}),
} as const;
export type DidaImportOperation = keyof typeof didaImportInputSchemas;
export const didaImportOperationNames = Object.keys(didaImportInputSchemas) as [DidaImportOperation, ...DidaImportOperation[]];
export const didaImportChannels: Record<DidaImportOperation, string> = {
  'didaImport.getStatus': 'dida-import:get-status', 'didaImport.setCredentials': 'dida-import:set-credentials',
  'didaImport.connect': 'dida-import:connect', 'didaImport.disconnect': 'dida-import:disconnect',
  'didaImport.listRemoteLists': 'dida-import:list-remote-lists', 'didaImport.setListTarget': 'dida-import:set-list-target',
  'didaImport.run': 'dida-import:run',
};

const outputs = {
  'didaImport.getStatus': didaImportStatusSchema,
  'didaImport.setCredentials': didaImportStatusSchema,
  'didaImport.connect': didaImportStatusSchema,
  'didaImport.disconnect': didaImportStatusSchema,
  'didaImport.listRemoteLists': z.array(didaRemoteListSchema),
  'didaImport.setListTarget': z.array(didaRemoteListSchema),
  'didaImport.run': didaImportReportSchema,
} as const;
export type DidaImportValue = DidaImportStatus | DidaRemoteList[] | DidaImportReport;
export function validateDidaImportInput(operation: DidaImportOperation, input: unknown): Result<unknown> {
  return validate(didaImportInputSchemas[operation] as z.ZodType<unknown>, input);
}
/** Strict output schemas also guarantee no secret field can ride along in a reply (TODO-R70). */
export function parseDidaImportReply(operation: DidaImportOperation, input: unknown): Result<DidaImportValue> | undefined {
  const parsed = resultSchema(outputs[operation] as z.ZodType<DidaImportValue>).safeParse(input);
  return parsed.success ? parsed.data : undefined;
}
const writes: readonly DidaImportOperation[] = ['didaImport.setCredentials', 'didaImport.connect', 'didaImport.disconnect',
  'didaImport.setListTarget', 'didaImport.run'];
export function interruptedDidaImport(operation: DidaImportOperation): Result<never> {
  return writes.includes(operation)
    ? { ok: false, error: { code: 'OUTCOME_UNKNOWN', writeOutcome: 'unknown', message: '无法确认滴答导入的结果，请重新查看。' } }
    : { ok: false, error: { code: 'CORE_UNAVAILABLE', writeOutcome: 'not_committed', message: '滴答导入暂不可用。' } };
}
