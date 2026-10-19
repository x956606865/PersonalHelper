import { calendarImageLookupSchema, calendarImageSchema } from '../contracts/calendar-events';
import type { CalendarEvent, CalendarEventPage, CalendarEventWrite, DeletedCalendarEvent } from '../contracts/calendar-events';
import { importCalendarImageFileSchema } from '../contracts/calendar-events-wire';
import type { Attachment } from '../contracts/task-notes';
import { validate } from '../contracts/result';
import type { Result } from '../contracts/result';
import type { AttachmentCoordinator } from './attachment-coordinator';
import type { CalendarEventStorePort } from './calendar-event-ports';

export class CalendarEventImages {
  constructor(private readonly store: CalendarEventStorePort, private readonly coordinator: AttachmentCoordinator) {}
  create(input: unknown): Result<CalendarEvent> { return this.store.create(input); }
  get(input: unknown): Result<CalendarEvent> { return this.store.get(input); }
  list(input: unknown = {}): Result<CalendarEventPage> { return this.store.list(input); }
  update(input: unknown): Promise<Result<CalendarEventWrite>> {
    return this.coordinator.write(() => this.store.update(input), (event, cleanupPending) => ({ event, cleanupPending }));
  }
  delete(input: unknown): Promise<Result<DeletedCalendarEvent>> {
    return this.coordinator.write(() => this.store.delete(input), (event, cleanupPending) => ({ ...event, cleanupPending }));
  }
  importFile(input: unknown): Promise<Result<CalendarEventWrite>> {
    const parsed = validate(importCalendarImageFileSchema, input); if (!parsed.ok) return Promise.resolve(parsed);
    const value = parsed.value;
    return this.coordinator.importFile({ ...value, attachmentId: value.imageId }, {
      check: () => this.store.checkImport(value.eventId, value.expectedRevision, value.imageId, value.target),
      stage: (asset) => {
        const image = validate(calendarImageSchema, asset);
        if (!image.ok) return { ok: false, error: { code: 'VALIDATION_ERROR', writeOutcome: 'not_committed',
          message: '日历事件仅支持 PNG、JPEG、GIF 或 WebP 图片。',
          issues: [{ field: 'mediaType', message: '请选择 PNG、JPEG、GIF 或 WebP 图片；格式以实际文件内容为准。' }] } };
        return this.store.stage(value.eventId, value.expectedRevision, image.value, value.target);
      },
      publish: () => this.store.publish(value.eventId, value.expectedRevision, value.imageId, value.target),
    }, (event, cleanupPending) => ({ event, cleanupPending }));
  }
  resolveFile(input: unknown): Promise<Result<{ path: string; attachment: Attachment }>> {
    const parsed = validate(calendarImageLookupSchema, input); if (!parsed.ok) return Promise.resolve(parsed);
    return this.coordinator.resolveFile(() => this.store.resolve(parsed.value));
  }
}
