import { z } from 'zod';
import { resultSchema, revisionSchema, taskIdSchema, validate } from './result';
import type { Result } from './result';
import { entityLookupSchema, projectDirectoryPathSchema, projectDirectorySchema, projectDirectorySelectionSchema, projectSchema,
  setProjectDirectorySchema } from './organization';
import type { Project, ProjectDirectory, ProjectDirectorySelection } from './organization';

// Renderer → main. Main owns the dialog and the selection tokens, and checks the directory on disk.
export const projectDirectoryInputSchemas = {
  /** `projectId` opens the dialog at that project's current directory. */
  'projects.chooseDirectory': z.strictObject({ projectId: taskIdSchema.optional() }),
  'projects.getDirectory': entityLookupSchema,
  'projects.setDirectory': setProjectDirectorySchema,
} as const;
export type ProjectDirectoryOperation = keyof typeof projectDirectoryInputSchemas;
export const projectDirectoryOperationNames = Object.keys(projectDirectoryInputSchemas) as [ProjectDirectoryOperation, ...ProjectDirectoryOperation[]];
export const projectDirectoryChannels: Record<ProjectDirectoryOperation, string> = {
  'projects.chooseDirectory': 'projects:choose-directory', 'projects.getDirectory': 'projects:get-directory', 'projects.setDirectory': 'projects:set-directory',
};
const outputs = {
  'projects.chooseDirectory': projectDirectorySelectionSchema,
  'projects.getDirectory': projectDirectorySchema,
  'projects.setDirectory': projectSchema,
} as const;
export type ProjectDirectoryValue = ProjectDirectorySelection | ProjectDirectory | Project;
export function validateProjectDirectoryInput(operation: ProjectDirectoryOperation, input: unknown): Result<unknown> {
  return validate(projectDirectoryInputSchemas[operation] as z.ZodType<unknown>, input);
}
/** Replies must answer the project that was asked about. */
export function parseProjectDirectoryReply(operation: ProjectDirectoryOperation, input: unknown, request: unknown): Result<ProjectDirectoryValue> | undefined {
  const parsed = resultSchema(outputs[operation] as z.ZodType<ProjectDirectoryValue>).safeParse(input);
  if (!parsed.success) return undefined;
  if (!parsed.data.ok || operation === 'projects.chooseDirectory') return parsed.data;
  const value = parsed.data.value;
  const answered = operation === 'projects.setDirectory' ? (value as Project).id : (value as ProjectDirectory).projectId;
  return answered === (request as { id?: string }).id ? parsed.data : undefined;
}
export function interruptedProjectDirectory(operation: ProjectDirectoryOperation): Result<never> {
  return operation === 'projects.setDirectory'
    ? { ok: false, error: { code: 'OUTCOME_UNKNOWN', writeOutcome: 'unknown', message: '未能确认主目录是否保存，请重新读取项目。' } }
    : { ok: false, error: { code: 'CORE_UNAVAILABLE', writeOutcome: 'not_committed', message: '项目目录暂不可用。' } };
}

// Main → Worker. The Worker stores the path main resolved; it never touches the disk for it.
export const projectDirectoryCoreInputSchemas = {
  'projects.readDirectory': entityLookupSchema,
  'projects.storeDirectory': z.strictObject({ id: taskIdSchema, expectedRevision: revisionSchema, directory: projectDirectoryPathSchema.nullable() }),
} as const;
export type ProjectDirectoryCoreOperation = keyof typeof projectDirectoryCoreInputSchemas;
export const projectDirectoryCoreOperationSchema = z.enum(Object.keys(projectDirectoryCoreInputSchemas) as [ProjectDirectoryCoreOperation, ...ProjectDirectoryCoreOperation[]]);
export const storedProjectDirectorySchema = z.strictObject({ projectId: taskIdSchema, directory: projectDirectoryPathSchema.nullable() });
export type StoredProjectDirectory = z.infer<typeof storedProjectDirectorySchema>;
const coreOutputs = { 'projects.readDirectory': storedProjectDirectorySchema, 'projects.storeDirectory': projectSchema } as const;
export type ProjectDirectoryCoreValue = StoredProjectDirectory | Project;
export function validateProjectDirectoryCoreInput(operation: ProjectDirectoryCoreOperation, input: unknown): Result<unknown> {
  return validate(projectDirectoryCoreInputSchemas[operation] as z.ZodType<unknown>, input);
}
export function parseProjectDirectoryCoreReply(operation: ProjectDirectoryCoreOperation, input: unknown, request?: unknown): Result<ProjectDirectoryCoreValue> | undefined {
  const parsed = resultSchema(coreOutputs[operation] as z.ZodType<ProjectDirectoryCoreValue>).safeParse(input);
  if (!parsed.success) return undefined;
  if (!parsed.data.ok || request === undefined) return parsed.data;
  const value = parsed.data.value;
  const answered = operation === 'projects.storeDirectory' ? (value as Project).id : (value as StoredProjectDirectory).projectId;
  return answered === (request as { id?: string }).id ? parsed.data : undefined;
}
export function interruptedProjectDirectoryCore(operation: ProjectDirectoryCoreOperation): Result<never> {
  return operation === 'projects.storeDirectory'
    ? { ok: false, error: { code: 'OUTCOME_UNKNOWN', writeOutcome: 'unknown', message: '未能确认主目录是否保存，请重新读取项目。' } }
    : { ok: false, error: { code: 'CORE_UNAVAILABLE', writeOutcome: 'not_committed', message: '任务核心暂不可用。' } };
}
