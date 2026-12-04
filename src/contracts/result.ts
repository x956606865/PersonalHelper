import { randomUuidV4 } from '../tools/uuid';
import { z } from 'zod';

export const taskIdSchema = z.uuid({ version: 'v4' }).refine((value) => value === value.toLowerCase(),
  'Use a lowercase UUID v4.');
export const revisionSchema = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);

export interface FieldIssue {
  field: string;
  message: string;
}

type Rejected = { writeOutcome: 'not_committed'; message: string };
/** TODO-R66: why a Dida import step could not run; the message says what to do next. */
export const didaUnavailableReasons = ['not_configured', 'not_connected', 'expired', 'auth_failed', 'auth_timeout', 'port_in_use', 'busy', 'network'] as const;
export type DidaUnavailableReason = typeof didaUnavailableReasons[number];
export type TaskError =
  | (Rejected & { code: 'ENV_NOT_FOUND' | 'ENV_ALREADY_EXISTS' | 'ENV_CONFLICT' | 'ENV_PREPARATION_STALE'
    | 'ENV_OBSERVATION_STALE' | 'ENV_ORIGINAL_UNAVAILABLE' | 'ENV_PATH_UNSUPPORTED' | 'ENV_PATH_CHANGED'
    | 'ENV_ENCODING' | 'ENV_OPERATION_MISMATCH'; targetId?: string })
  | (Rejected & { code: 'VALIDATION_ERROR'; issues: FieldIssue[] })
  | (Rejected & { code: 'SERVICE_NOT_FOUND' | 'SERVICE_ALREADY_EXISTS' | 'SERVICE_PROJECT_ARCHIVED' | 'SERVICE_NOT_RUNNING'; serviceId: string })
  | (Rejected & { code: 'SERVICE_CONFLICT'; serviceId: string; expectedRevision: number; currentRevision: number })
  | (Rejected & { code: 'SERVICE_ORDER_CONFLICT'; projectId: string | null })
  | (Rejected & { code: 'RELEASE_SOURCE_MISSING' })
  | (Rejected & { code: 'DIDA_UNAVAILABLE'; reason: DidaUnavailableReason })
  | (Rejected & { code: 'GIT_REPOSITORY_NOT_FOUND' | 'GIT_REPOSITORY_EXISTS'; repositoryId: string })
  | (Rejected & { code: 'GIT_REPOSITORY_CONFLICT'; repositoryId: string; expectedRevision: number; currentRevision: number })
  | (Rejected & { code: 'GIT_NOT_A_REPOSITORY' })
  | (Rejected & { code: 'RELEASE_SOURCE_CONFLICT'; expectedRevision: number; currentRevision: number })
  | (Rejected & { code: 'RELEASE_VOLUME_NOT_FOUND'; volumeId: string })
  | (Rejected & { code: 'RELEASE_VOLUME_CONFLICT'; volumeId: string; expectedRevision: number; currentRevision: number })
  | (Rejected & { code: 'SERVICE_ACTION_NOT_FOUND'; serviceId: string; actionId: string })
  | (Rejected & { code: 'SERVICE_ORPHAN_NOT_FOUND'; serviceId: string; runId: string })
  | (Rejected & { code: 'SERVICE_BUSY'; serviceId: string;
    reason: 'running' | 'stopping' | 'action_running' | 'orphaned' | 'quitting' })
  | (Rejected & { code: 'FILE_UNAVAILABLE' | 'FILE_CHANGED' | 'FILE_TOO_LARGE' | 'FILE_OPERATION_FAILED' | 'SELECTION_EXPIRED' | 'ATTACHMENT_PREVIEW_UNAVAILABLE' })
  | (Rejected & { code: 'ATTACHMENT_NOT_FOUND' | 'ATTACHMENT_ALREADY_EXISTS'; taskId: string; attachmentId: string })
  | (Rejected & { code: 'ATTACHMENT_LIMIT'; taskId: string })
  | (Rejected & { code: 'CONTENT_ATTACHMENT_NOT_FOUND' | 'CONTENT_ATTACHMENT_ALREADY_EXISTS'; owner: { kind: 'project' | 'document'; id: string }; attachmentId: string })
  | (Rejected & { code: 'CONTENT_ATTACHMENT_LIMIT'; owner: { kind: 'project' | 'document'; id: string } })
  | (Rejected & { code: 'DOCUMENT_NOT_FOUND' | 'DOCUMENT_ALREADY_EXISTS'; documentId: string })
  | (Rejected & { code: 'DOCUMENT_CONFLICT'; documentId: string; expectedRevision: number; currentRevision: number })
  | (Rejected & { code: 'MILESTONE_NOT_FOUND' | 'MILESTONE_ALREADY_EXISTS'; milestoneId: string })
  | (Rejected & { code: 'MILESTONE_CONFLICT'; milestoneId: string; expectedRevision: number; currentRevision: number })
  | (Rejected & { code: 'TODAY_ORDERING_CONFLICT'; date: string; timeZone: string;
    expectedRevision: number; currentRevision: number; reason: 'revision' | 'membership' })
  | (Rejected & { code: 'CALENDAR_EVENT_NOT_FOUND' | 'CALENDAR_EVENT_ALREADY_EXISTS'; eventId: string })
  | (Rejected & { code: 'CALENDAR_EVENT_CONFLICT'; eventId: string; expectedRevision: number; currentRevision: number })
  | (Rejected & { code: 'CALENDAR_OCCURRENCE_NOT_FOUND' | 'CALENDAR_RECURRENCE_SCOPE' | 'CALENDAR_RECURRENCE_DATE_RANGE'; eventId: string })
  | (Rejected & { code: 'CALENDAR_RECURRENCE_COVERAGE'; eventId: string; missingYears: number[] })
  | (Rejected & { code: 'CALENDAR_RECURRENCE_CONFLICT'; eventId: string; occurrenceKeys: string[] })
  | (Rejected & { code: 'CALENDAR_IMAGE_NOT_FOUND' | 'CALENDAR_IMAGE_ALREADY_EXISTS'; eventId: string; imageId: string })
  | (Rejected & { code: 'CALENDAR_IMAGE_LIMIT'; eventId: string })
  | (Rejected & { code: 'NOT_FOUND'; taskId: string })
  | (Rejected & { code: 'ALREADY_EXISTS'; taskId: string })
  | (Rejected & { code: 'SUBTASK_NOT_FOUND' | 'SUBTASK_ALREADY_EXISTS'; taskId: string; subtaskId: string })
  | (Rejected & { code: 'RECURRENCE_DATE_RANGE' | 'RECURRENCE_UNDO_UNAVAILABLE'; taskId: string })
  | (Rejected & { code: 'CONFLICT'; taskId: string; expectedRevision: number; currentRevision: number })
  | (Rejected & { code: 'PROJECT_NOT_FOUND' | 'PROJECT_ALREADY_EXISTS'; projectId: string })
  | (Rejected & { code: 'LIST_NOT_FOUND' | 'LIST_ALREADY_EXISTS'; listId: string })
  | (Rejected & { code: 'PROJECT_CONFLICT'; projectId: string; expectedRevision: number; currentRevision: number })
  | (Rejected & { code: 'LIST_CONFLICT'; listId: string; expectedRevision: number; currentRevision: number })
  | (Rejected & { code: 'STORAGE_UNAVAILABLE' | 'CORE_UNAVAILABLE' })
  | { code: 'OUTCOME_UNKNOWN'; writeOutcome: 'unknown'; message: string; operationId?: string };

export type Result<T> = { ok: true; value: T } | { ok: false; error: TaskError };
export const success = <T>(value: T): Result<T> => ({ ok: true, value });

const rejectedFields = { writeOutcome: z.literal('not_committed'), message: z.string() };
const contentOwner = z.strictObject({ kind: z.enum(['project', 'document']), id: taskIdSchema });
export const taskErrorSchema: z.ZodType<TaskError> = z.discriminatedUnion('code', [
  z.strictObject({ ...rejectedFields, code: z.literal('VALIDATION_ERROR'),
    issues: z.array(z.strictObject({ field: z.string(), message: z.string() })) }),
  ...(['ENV_NOT_FOUND', 'ENV_ALREADY_EXISTS', 'ENV_CONFLICT', 'ENV_PREPARATION_STALE', 'ENV_OBSERVATION_STALE',
    'ENV_ORIGINAL_UNAVAILABLE', 'ENV_PATH_UNSUPPORTED', 'ENV_PATH_CHANGED', 'ENV_ENCODING', 'ENV_OPERATION_MISMATCH'] as const)
    .map(code => z.strictObject({ ...rejectedFields, code: z.literal(code), targetId: taskIdSchema.optional() })),
  ...(['SERVICE_NOT_FOUND', 'SERVICE_ALREADY_EXISTS', 'SERVICE_PROJECT_ARCHIVED', 'SERVICE_NOT_RUNNING'] as const)
    .map(code => z.strictObject({ ...rejectedFields, code: z.literal(code), serviceId: taskIdSchema })),
  z.strictObject({ ...rejectedFields, code: z.literal('SERVICE_CONFLICT'), serviceId: taskIdSchema,
    expectedRevision: revisionSchema, currentRevision: revisionSchema }),
  z.strictObject({ ...rejectedFields, code: z.literal('SERVICE_ORDER_CONFLICT'), projectId: taskIdSchema.nullable() }),
  z.strictObject({ ...rejectedFields, code: z.literal('RELEASE_SOURCE_MISSING') }),
  z.strictObject({ ...rejectedFields, code: z.literal('DIDA_UNAVAILABLE'), reason: z.enum(didaUnavailableReasons) }),
  z.strictObject({ ...rejectedFields, code: z.literal('GIT_REPOSITORY_NOT_FOUND'), repositoryId: taskIdSchema }),
  z.strictObject({ ...rejectedFields, code: z.literal('GIT_REPOSITORY_EXISTS'), repositoryId: taskIdSchema }),
  z.strictObject({ ...rejectedFields, code: z.literal('GIT_REPOSITORY_CONFLICT'), repositoryId: taskIdSchema,
    expectedRevision: revisionSchema, currentRevision: revisionSchema }),
  z.strictObject({ ...rejectedFields, code: z.literal('GIT_NOT_A_REPOSITORY') }),
  z.strictObject({ ...rejectedFields, code: z.literal('RELEASE_SOURCE_CONFLICT'), expectedRevision: revisionSchema, currentRevision: revisionSchema }),
  z.strictObject({ ...rejectedFields, code: z.literal('RELEASE_VOLUME_NOT_FOUND'), volumeId: taskIdSchema }),
  z.strictObject({ ...rejectedFields, code: z.literal('RELEASE_VOLUME_CONFLICT'), volumeId: taskIdSchema,
    expectedRevision: revisionSchema, currentRevision: revisionSchema }),
  z.strictObject({ ...rejectedFields, code: z.literal('SERVICE_ACTION_NOT_FOUND'), serviceId: taskIdSchema, actionId: taskIdSchema }),
  z.strictObject({ ...rejectedFields, code: z.literal('SERVICE_ORPHAN_NOT_FOUND'), serviceId: taskIdSchema, runId: taskIdSchema }),
  z.strictObject({ ...rejectedFields, code: z.literal('SERVICE_BUSY'), serviceId: taskIdSchema,
    reason: z.enum(['running', 'stopping', 'action_running', 'orphaned', 'quitting']) }),
  z.strictObject({ ...rejectedFields, code: z.literal('FILE_UNAVAILABLE') }),
  z.strictObject({ ...rejectedFields, code: z.literal('FILE_CHANGED') }),
  z.strictObject({ ...rejectedFields, code: z.literal('FILE_TOO_LARGE') }),
  z.strictObject({ ...rejectedFields, code: z.literal('FILE_OPERATION_FAILED') }),
  z.strictObject({ ...rejectedFields, code: z.literal('SELECTION_EXPIRED') }),
  z.strictObject({ ...rejectedFields, code: z.literal('ATTACHMENT_PREVIEW_UNAVAILABLE') }),
  z.strictObject({ ...rejectedFields, code: z.literal('ATTACHMENT_NOT_FOUND'), taskId: taskIdSchema, attachmentId: taskIdSchema }),
  z.strictObject({ ...rejectedFields, code: z.literal('ATTACHMENT_ALREADY_EXISTS'), taskId: taskIdSchema, attachmentId: taskIdSchema }),
  z.strictObject({ ...rejectedFields, code: z.literal('ATTACHMENT_LIMIT'), taskId: taskIdSchema }),
  z.strictObject({ ...rejectedFields, code: z.literal('CONTENT_ATTACHMENT_NOT_FOUND'), owner: contentOwner, attachmentId: taskIdSchema }),
  z.strictObject({ ...rejectedFields, code: z.literal('CONTENT_ATTACHMENT_ALREADY_EXISTS'), owner: contentOwner, attachmentId: taskIdSchema }),
  z.strictObject({ ...rejectedFields, code: z.literal('CONTENT_ATTACHMENT_LIMIT'), owner: contentOwner }),
  z.strictObject({ ...rejectedFields, code: z.literal('DOCUMENT_NOT_FOUND'), documentId: taskIdSchema }),
  z.strictObject({ ...rejectedFields, code: z.literal('DOCUMENT_ALREADY_EXISTS'), documentId: taskIdSchema }),
  z.strictObject({ ...rejectedFields, code: z.literal('DOCUMENT_CONFLICT'), documentId: taskIdSchema,
    expectedRevision: revisionSchema, currentRevision: revisionSchema }),
  z.strictObject({ ...rejectedFields, code: z.literal('MILESTONE_NOT_FOUND'), milestoneId: taskIdSchema }),
  z.strictObject({ ...rejectedFields, code: z.literal('MILESTONE_ALREADY_EXISTS'), milestoneId: taskIdSchema }),
  z.strictObject({ ...rejectedFields, code: z.literal('MILESTONE_CONFLICT'), milestoneId: taskIdSchema,
    expectedRevision: revisionSchema, currentRevision: revisionSchema }),
  z.strictObject({ ...rejectedFields, code: z.literal('TODAY_ORDERING_CONFLICT'), date: z.string(), timeZone: z.string(),
    expectedRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    currentRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER), reason: z.enum(['revision', 'membership']) }),
  z.strictObject({ ...rejectedFields, code: z.literal('CALENDAR_EVENT_NOT_FOUND'), eventId: taskIdSchema }),
  z.strictObject({ ...rejectedFields, code: z.literal('CALENDAR_EVENT_ALREADY_EXISTS'), eventId: taskIdSchema }),
  z.strictObject({ ...rejectedFields, code: z.literal('CALENDAR_EVENT_CONFLICT'), eventId: taskIdSchema, expectedRevision: revisionSchema, currentRevision: revisionSchema }),
  z.strictObject({ ...rejectedFields, code: z.literal('CALENDAR_OCCURRENCE_NOT_FOUND'), eventId: taskIdSchema }),
  z.strictObject({ ...rejectedFields, code: z.literal('CALENDAR_RECURRENCE_SCOPE'), eventId: taskIdSchema }),
  z.strictObject({ ...rejectedFields, code: z.literal('CALENDAR_RECURRENCE_DATE_RANGE'), eventId: taskIdSchema }),
  z.strictObject({ ...rejectedFields, code: z.literal('CALENDAR_RECURRENCE_COVERAGE'), eventId: taskIdSchema,
    missingYears: z.array(z.number().int().min(1).max(9999)).min(1).max(9999) }),
  z.strictObject({ ...rejectedFields, code: z.literal('CALENDAR_RECURRENCE_CONFLICT'), eventId: taskIdSchema,
    occurrenceKeys: z.array(z.string().min(1)).min(2) }),
  z.strictObject({ ...rejectedFields, code: z.literal('CALENDAR_IMAGE_NOT_FOUND'), eventId: taskIdSchema, imageId: taskIdSchema }),
  z.strictObject({ ...rejectedFields, code: z.literal('CALENDAR_IMAGE_ALREADY_EXISTS'), eventId: taskIdSchema, imageId: taskIdSchema }),
  z.strictObject({ ...rejectedFields, code: z.literal('CALENDAR_IMAGE_LIMIT'), eventId: taskIdSchema }),
  z.strictObject({ ...rejectedFields, code: z.literal('NOT_FOUND'), taskId: taskIdSchema }),
  z.strictObject({ ...rejectedFields, code: z.literal('ALREADY_EXISTS'), taskId: taskIdSchema }),
  z.strictObject({ ...rejectedFields, code: z.literal('SUBTASK_NOT_FOUND'), taskId: taskIdSchema, subtaskId: taskIdSchema }),
  z.strictObject({ ...rejectedFields, code: z.literal('SUBTASK_ALREADY_EXISTS'), taskId: taskIdSchema, subtaskId: taskIdSchema }),
  z.strictObject({ ...rejectedFields, code: z.literal('RECURRENCE_DATE_RANGE'), taskId: taskIdSchema }),
  z.strictObject({ ...rejectedFields, code: z.literal('RECURRENCE_UNDO_UNAVAILABLE'), taskId: taskIdSchema }),
  z.strictObject({ ...rejectedFields, code: z.literal('CONFLICT'), taskId: taskIdSchema,
    expectedRevision: revisionSchema, currentRevision: revisionSchema }),
  z.strictObject({ ...rejectedFields, code: z.literal('PROJECT_NOT_FOUND'), projectId: taskIdSchema }),
  z.strictObject({ ...rejectedFields, code: z.literal('PROJECT_ALREADY_EXISTS'), projectId: taskIdSchema }),
  z.strictObject({ ...rejectedFields, code: z.literal('LIST_NOT_FOUND'), listId: taskIdSchema }),
  z.strictObject({ ...rejectedFields, code: z.literal('LIST_ALREADY_EXISTS'), listId: taskIdSchema }),
  z.strictObject({ ...rejectedFields, code: z.literal('PROJECT_CONFLICT'), projectId: taskIdSchema,
    expectedRevision: revisionSchema, currentRevision: revisionSchema }),
  z.strictObject({ ...rejectedFields, code: z.literal('LIST_CONFLICT'), listId: taskIdSchema,
    expectedRevision: revisionSchema, currentRevision: revisionSchema }),
  z.strictObject({ ...rejectedFields, code: z.literal('STORAGE_UNAVAILABLE') }),
  z.strictObject({ ...rejectedFields, code: z.literal('CORE_UNAVAILABLE') }),
  z.strictObject({ code: z.literal('OUTCOME_UNKNOWN'), writeOutcome: z.literal('unknown'), message: z.string(), operationId: taskIdSchema.optional() }),
]);

export const resultSchema = <T>(value: z.ZodType<T>): z.ZodType<Result<T>> => z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), value }),
  z.strictObject({ ok: z.literal(false), error: taskErrorSchema }),
]);

/** UI allocates one ID per new task draft; retain it while resolving retries. */
export const newTaskId = (): string => crypto.randomUUID?.() ?? randomUuidV4();

export function validate<T>(schema: z.ZodType<T>, input: unknown): Result<T> {
  const parsed = schema.safeParse(input);
  return parsed.success ? success(parsed.data) : {
    ok: false,
    error: {
      code: 'VALIDATION_ERROR', writeOutcome: 'not_committed', message: '请检查输入内容。',
      issues: parsed.error.issues.map((issue) => ({ field: issue.path.join('.'), message: issue.message })),
    },
  };
}
