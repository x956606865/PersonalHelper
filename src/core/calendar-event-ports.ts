import type { CalendarRecurrenceTarget } from '../contracts/calendar-event-recurrence';
import type { Result } from '../contracts/result';
import type { CalendarEvent, CalendarEventPage, CalendarImage } from '../contracts/calendar-events';

export interface CalendarEventStorePort {
  create(input: unknown): Result<CalendarEvent>;
  get(input: unknown): Result<CalendarEvent>;
  list(input?: unknown): Result<CalendarEventPage>;
  update(input: unknown): Result<CalendarEvent>;
  delete(input: unknown): Result<{ id: string; projectId: string | null }>;
  checkImport(eventId: string, revision: number, imageId: string, target?: CalendarRecurrenceTarget): Result<CalendarEvent>;
  stage(eventId: string, revision: number, candidate: CalendarImage, target?: CalendarRecurrenceTarget): Result<CalendarImage>;
  publish(eventId: string, revision: number, imageId: string, target?: CalendarRecurrenceTarget): Result<CalendarEvent>;
  resolve(input: unknown): Result<CalendarImage>;
}
