import { z } from 'zod';
import { revisionSchema, taskIdSchema, success, validate } from './result';
import type { Result } from './result';
import { civilDateSchema, instantSchema, timeZoneSchema, taskDateForDisplay } from './task-dates';
import { organizationNameSchema } from './organization';
import { attachmentSchema, markdownSchema, NOTE_MAX_ATTACHMENTS } from './task-notes';
import type { AttachmentSelection, TaskNotesClient } from './task-notes';
import { calendarOccurrenceRefSchema, calendarRecurrenceMetadataSchema, calendarRecurrenceRuleSchema,
  calendarRecurrenceTargetSchema } from './calendar-event-recurrence';

export const CALENDAR_EVENTS_CONTRACT_VERSION = '0.2.1' as const;
export const calendarEventTimeSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('all-day'), startDate: civilDateSchema, endDate: civilDateSchema })
    .refine((value) => value.endDate >= value.startDate, '结束日期不得早于开始日期。'),
  z.strictObject({ kind: z.literal('timed'), startInstant: instantSchema, endInstant: instantSchema, timeZone: timeZoneSchema })
    .refine((value) => value.endInstant > value.startInstant, '结束时刻必须晚于开始时刻。'),
]);
export type CalendarEventTime = z.infer<typeof calendarEventTimeSchema>;
export const calendarImageMediaTypeSchema = z.enum(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
export const calendarImageSchema = attachmentSchema.extend({ mediaType: calendarImageMediaTypeSchema });
export type CalendarImage = z.infer<typeof calendarImageSchema>;
export const calendarEventSummarySchema = z.strictObject({ id: taskIdSchema, projectId: taskIdSchema.nullable(),
  title: organizationNameSchema, time: calendarEventTimeSchema, recurrence: calendarRecurrenceMetadataSchema.nullable().default(null),
  revision: revisionSchema, createdAt: instantSchema, updatedAt: instantSchema });
export type CalendarEventSummary = z.infer<typeof calendarEventSummarySchema>;
export const calendarEventSchema = calendarEventSummarySchema.extend({ markdown: markdownSchema,
  images: z.array(calendarImageSchema).max(NOTE_MAX_ATTACHMENTS)
    .refine((items) => new Set(items.map((item) => item.id)).size === items.length, '图片 ID 不能重复。') });
export type CalendarEvent = z.infer<typeof calendarEventSchema>;
export const getCalendarEventSchema = z.strictObject({ id: taskIdSchema, occurrence: calendarOccurrenceRefSchema.optional() });
export const createCalendarEventSchema = z.strictObject({ id: taskIdSchema, projectId: taskIdSchema.nullable().default(null),
  title: organizationNameSchema, time: calendarEventTimeSchema, markdown: markdownSchema.default(''),
  recurrenceRule: calendarRecurrenceRuleSchema.nullable().default(null) });
export const updateCalendarEventSchema = z.strictObject({ id: taskIdSchema, expectedRevision: revisionSchema,
  target: calendarRecurrenceTargetSchema.optional(),
  changes: z.strictObject({ title: organizationNameSchema.optional(), projectId: taskIdSchema.nullable().optional(),
    time: calendarEventTimeSchema.optional(), markdown: markdownSchema.optional(),
    recurrenceRule: calendarRecurrenceRuleSchema.nullable().optional(),
    removeImageIds: z.array(taskIdSchema).max(NOTE_MAX_ATTACHMENTS)
      .refine((ids) => new Set(ids).size === ids.length, '移除列表不能重复。').optional(),
  }).refine((value) => Object.values(value).some((entry) => entry !== undefined), '请提供待修改字段。') })
  .refine((value) => value.target?.scope !== 'this' || value.changes.recurrenceRule === undefined,
    '仅本次不能修改重复规则。');
export type UpdateCalendarEventChanges = z.infer<typeof updateCalendarEventSchema>['changes'];
export const deleteCalendarEventSchema = z.strictObject({ id: taskIdSchema, expectedRevision: revisionSchema,
  target: calendarRecurrenceTargetSchema.optional() });
export const calendarEventWriteSchema = z.strictObject({ event: calendarEventSchema, cleanupPending: z.boolean() });
export type CalendarEventWrite = z.infer<typeof calendarEventWriteSchema>;
export const deletedCalendarEventSchema = z.strictObject({ id: taskIdSchema, projectId: taskIdSchema.nullable(), cleanupPending: z.boolean() });
export type DeletedCalendarEvent = z.infer<typeof deletedCalendarEventSchema>;
export const calendarProjectFilterSchema = z.discriminatedUnion('kind', [z.strictObject({ kind: z.literal('all') }),
  z.strictObject({ kind: z.literal('unassigned') }), z.strictObject({ kind: z.literal('project'), projectId: taskIdSchema })]);
export const calendarEventCursorSchema = z.strictObject({ project: calendarProjectFilterSchema, includeArchived: z.boolean(),
  updatedAt: instantSchema, id: taskIdSchema });
export const listCalendarEventsSchema = z.strictObject({ project: calendarProjectFilterSchema.default({ kind: 'all' }),
  includeArchived: z.boolean().default(false), limit: z.number().int().min(1).max(200).default(50),
  cursor: calendarEventCursorSchema.nullable().optional(),
}).refine((value) => !value.cursor || (JSON.stringify(value.cursor.project) === JSON.stringify(value.project)
  && value.cursor.includeArchived === value.includeArchived), '切换过滤条件后请从第一页查询。');
export const calendarEventPageSchema = z.strictObject({ items: z.array(calendarEventSummarySchema).max(200), nextCursor: calendarEventCursorSchema.nullable() });
export type CalendarEventPage = z.infer<typeof calendarEventPageSchema>;
export const calendarImageLookupSchema = z.strictObject({ eventId: taskIdSchema, imageId: taskIdSchema });
export const importCalendarImageSchema = z.strictObject({ eventId: taskIdSchema, expectedRevision: revisionSchema,
  imageId: taskIdSchema, selectionId: taskIdSchema, target: calendarRecurrenceTargetSchema.optional() });
export const calendarImagePreviewSchema = z.strictObject({ url: z.string().min(1), mediaType: calendarImageMediaTypeSchema });
export const calendarEventChangedEventSchema = z.strictObject({ type: z.literal('calendar-event.changed'), eventId: taskIdSchema,
  projectId: taskIdSchema.nullable(), revision: revisionSchema, reason: z.enum(['created', 'updated', 'image', 'deleted']) });
export type CalendarEventChangedEvent = z.infer<typeof calendarEventChangedEventSchema>;

export interface CalendarEventsClient {
  create(input: z.input<typeof createCalendarEventSchema>): Promise<Result<CalendarEvent>>;
  get(input: z.input<typeof getCalendarEventSchema>): Promise<Result<CalendarEvent>>;
  list(input?: z.input<typeof listCalendarEventsSchema>): Promise<Result<CalendarEventPage>>;
  update(input: z.input<typeof updateCalendarEventSchema>): Promise<Result<CalendarEventWrite>>;
  delete(input: z.input<typeof deleteCalendarEventSchema>): Promise<Result<DeletedCalendarEvent>>;
  chooseImages(): Promise<Result<AttachmentSelection>>;
  importImage(input: z.input<typeof importCalendarImageSchema>): Promise<Result<CalendarEventWrite>>;
  getPreview(input: z.input<typeof calendarImageLookupSchema>): Promise<Result<z.infer<typeof calendarImagePreviewSchema>>>;
  revealImage(input: z.input<typeof calendarImageLookupSchema>): Promise<Result<{ done: true }>>;
  exportImage(input: z.input<typeof calendarImageLookupSchema>): Promise<Result<{ canceled: boolean }>>;
  openLink: TaskNotesClient['openLink'];
  subscribe(listener: (event: CalendarEventChangedEvent) => void): () => void;
}
export const newCalendarEventId = (): string => crypto.randomUUID();
/** Inclusive civil dates stay fixed; timed endpoints display in the current UI zone. */
export function calendarEventTimeForDisplay(input: { time: CalendarEventTime; timeZone: string }): Result<{
  start: { date: string; time: string | null; offset: string | null };
  end: { date: string; time: string | null; offset: string | null };
}> {
  const parsed = validate(z.strictObject({ time: calendarEventTimeSchema, timeZone: timeZoneSchema }), input);
  if (!parsed.ok) return parsed;
  const { time, timeZone } = parsed.value;
  const start = taskDateForDisplay({ timeZone, value: time.kind === 'all-day' ? { kind: 'date', date: time.startDate }
    : { kind: 'datetime', instant: time.startInstant, timeZone: time.timeZone } });
  if (!start.ok) return start;
  const end = taskDateForDisplay({ timeZone, value: time.kind === 'all-day' ? { kind: 'date', date: time.endDate }
    : { kind: 'datetime', instant: time.endInstant, timeZone: time.timeZone } });
  return end.ok ? success({ start: start.value, end: end.value }) : end;
}
