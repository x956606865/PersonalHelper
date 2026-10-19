import type { Result } from '../contracts/result';
import type { CalendarEvent, CalendarEventPage, CalendarImage } from '../contracts/calendar-events';

export interface CalendarEventStorePort {
  create(input: unknown): Result<CalendarEvent>;
  get(input: unknown): Result<CalendarEvent>;
  list(input?: unknown): Result<CalendarEventPage>;
  update(input: unknown): Result<CalendarEvent>;
  delete(input: unknown): Result<{ id: string; projectId: string | null }>;
  checkImport(eventId: string, revision: number, imageId: string): Result<CalendarEvent>;
  stage(eventId: string, revision: number, candidate: CalendarImage): Result<CalendarImage>;
  publish(eventId: string, revision: number, imageId: string): Result<CalendarEvent>;
  resolve(input: unknown): Result<CalendarImage>;
}
