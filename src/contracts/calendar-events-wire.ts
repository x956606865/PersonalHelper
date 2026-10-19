import { z } from 'zod';
import { resultSchema, revisionSchema, taskIdSchema, validate } from './result';
import type { Result } from './result';
import { calendarEventPageSchema, calendarEventSchema, calendarEventWriteSchema, calendarImageLookupSchema,
  calendarImagePreviewSchema, calendarImageSchema, createCalendarEventSchema, deleteCalendarEventSchema,
  deletedCalendarEventSchema, getCalendarEventSchema, importCalendarImageSchema, listCalendarEventsSchema,
  updateCalendarEventSchema } from './calendar-events';
import type { CalendarEvent, CalendarEventPage, CalendarEventWrite, CalendarImage, DeletedCalendarEvent } from './calendar-events';
import { attachmentNameSchema, attachmentSelectionSchema, completedFileActionSchema, exportedAttachmentSchema,
  externalLinkSchema } from './task-notes';
import type { AttachmentSelection } from './task-notes';
import { sourceFingerprintSchema } from './task-notes-wire';
import { calendarRecurrenceTargetSchema } from './calendar-event-recurrence';
import type { CalendarOccurrenceRef } from './calendar-event-recurrence';

export const calendarEventsOperationSchema = z.enum(['create', 'get', 'list', 'update', 'delete', 'chooseImages',
  'importImage', 'getPreview', 'revealImage', 'exportImage', 'openLink']);
export type CalendarEventsOperation = z.infer<typeof calendarEventsOperationSchema>;
export const calendarEventsChannels = {
  create: 'calendar-events:create', get: 'calendar-events:get', list: 'calendar-events:list', update: 'calendar-events:update',
  delete: 'calendar-events:delete', chooseImages: 'calendar-events:choose-images', importImage: 'calendar-events:import',
  getPreview: 'calendar-events:preview', revealImage: 'calendar-events:reveal', exportImage: 'calendar-events:export',
  openLink: 'calendar-events:open-link', changed: 'calendar-events:changed',
} as const;
const emptySchema = z.strictObject({});
export type CalendarEventsReply = Result<CalendarEvent | CalendarEventPage | CalendarEventWrite | DeletedCalendarEvent
  | AttachmentSelection | { url: string; mediaType: CalendarImage['mediaType'] } | { done: true } | { canceled: boolean }>;
export function validateCalendarEventsInput(operation: CalendarEventsOperation, input: unknown): Result<unknown> {
  switch (operation) {
    case 'create': return validate(createCalendarEventSchema, input);
    case 'get': return validate(getCalendarEventSchema, input);
    case 'list': return validate(listCalendarEventsSchema, input);
    case 'update': return validate(updateCalendarEventSchema, input);
    case 'delete': return validate(deleteCalendarEventSchema, input);
    case 'chooseImages': return validate(emptySchema, input);
    case 'importImage': return validate(importCalendarImageSchema, input);
    case 'getPreview': case 'revealImage': case 'exportImage': return validate(calendarImageLookupSchema, input);
    case 'openLink': return validate(externalLinkSchema, input);
  }
}
const replySchemas = {
  create: resultSchema(calendarEventSchema), get: resultSchema(calendarEventSchema), list: resultSchema(calendarEventPageSchema),
  update: resultSchema(calendarEventWriteSchema), delete: resultSchema(deletedCalendarEventSchema),
  chooseImages: resultSchema(attachmentSelectionSchema), importImage: resultSchema(calendarEventWriteSchema),
  getPreview: resultSchema(calendarImagePreviewSchema), revealImage: resultSchema(completedFileActionSchema),
  exportImage: resultSchema(exportedAttachmentSchema), openLink: resultSchema(completedFileActionSchema),
};
/** Validate successful payload identity against the original, validated request. */
function matchesCalendarRequest(operation: CalendarEventsOperation | 'importFile' | 'resolveFile',
  reply: CalendarEventsReply | CalendarEventsCoreReply, request: unknown): boolean {
  if (!reply.ok) return true;
  const context = request as { id?: string; eventId?: string; occurrence?: CalendarOccurrenceRef };
  if (operation === 'delete') return (reply.value as DeletedCalendarEvent).id === context.id;
  if (!['create', 'get', 'update', 'importImage', 'importFile'].includes(operation)) return true;
  const event = operation === 'create' || operation === 'get' ? reply.value as CalendarEvent
    : (reply.value as CalendarEventWrite).event;
  const rootId = operation === 'importImage' || operation === 'importFile' ? context.eventId : context.id;
  if (event.id !== rootId) return false;
  const expected = operation === 'get' ? context.occurrence : undefined;
  const actual = event.recurrence?.occurrence;
  // Every write returns the canonical root, including this/future writes.
  return expected ? actual?.segmentId === expected.segmentId && actual.originalDate === expected.originalDate : !actual;
}
export function parseCalendarEventsReply(operation: CalendarEventsOperation, input: unknown,
  request?: unknown): CalendarEventsReply | undefined {
  const parsed = replySchemas[operation].safeParse(input);
  return parsed.success && (request === undefined || matchesCalendarRequest(operation, parsed.data, request)) ? parsed.data : undefined;
}

export const importCalendarImageFileSchema = z.strictObject({ eventId: taskIdSchema, expectedRevision: revisionSchema,
  imageId: taskIdSchema, originalName: attachmentNameSchema, sourcePath: z.string().startsWith('/'), fingerprint: sourceFingerprintSchema.optional(),
  target: calendarRecurrenceTargetSchema.optional() });
export const resolvedCalendarImageSchema = z.strictObject({ path: z.string().startsWith('/'), attachment: calendarImageSchema });
export const calendarEventsCoreOperationSchema = z.enum(['calendarEvents.create', 'calendarEvents.get', 'calendarEvents.list',
  'calendarEvents.update', 'calendarEvents.delete', 'calendarEvents.importFile', 'calendarEvents.resolveFile']);
export type CalendarEventsCoreOperation = z.infer<typeof calendarEventsCoreOperationSchema>;
export type CalendarEventsCoreReply = Result<CalendarEvent | CalendarEventPage | CalendarEventWrite | DeletedCalendarEvent
  | z.infer<typeof resolvedCalendarImageSchema>>;
export function validateCalendarEventsCoreInput(operation: CalendarEventsCoreOperation, input: unknown): Result<unknown> {
  switch (operation) {
    case 'calendarEvents.create': return validate(createCalendarEventSchema, input);
    case 'calendarEvents.get': return validate(getCalendarEventSchema, input);
    case 'calendarEvents.list': return validate(listCalendarEventsSchema, input);
    case 'calendarEvents.update': return validate(updateCalendarEventSchema, input);
    case 'calendarEvents.delete': return validate(deleteCalendarEventSchema, input);
    case 'calendarEvents.importFile': return validate(importCalendarImageFileSchema, input);
    case 'calendarEvents.resolveFile': return validate(calendarImageLookupSchema, input);
  }
}
const coreReplySchemas = {
  'calendarEvents.create': resultSchema(calendarEventSchema), 'calendarEvents.get': resultSchema(calendarEventSchema),
  'calendarEvents.list': resultSchema(calendarEventPageSchema), 'calendarEvents.update': resultSchema(calendarEventWriteSchema),
  'calendarEvents.delete': resultSchema(deletedCalendarEventSchema), 'calendarEvents.importFile': resultSchema(calendarEventWriteSchema),
  'calendarEvents.resolveFile': resultSchema(resolvedCalendarImageSchema),
};
export function parseCalendarEventsCoreReply(operation: CalendarEventsCoreOperation, input: unknown,
  request?: unknown): CalendarEventsCoreReply | undefined {
  const parsed = coreReplySchemas[operation].safeParse(input);
  const action = operation.slice('calendarEvents.'.length) as CalendarEventsOperation | 'importFile' | 'resolveFile';
  return parsed.success && (request === undefined || matchesCalendarRequest(action, parsed.data, request)) ? parsed.data : undefined;
}
