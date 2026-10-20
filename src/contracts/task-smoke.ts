import { z } from 'zod';

// This capability is installed only for explicit smoke-test launches with an isolated data directory.
export const taskSmokeChannels = { observerReady: 'test:observer-ready', waitForObserver: 'test:wait-observer', report: 'test:report' } as const;
export const taskSmokeReportSchema = z.strictObject({
  passed: z.boolean(), checks: z.array(z.string()), error: z.string().optional(),
});
export type TaskSmokeReport = z.infer<typeof taskSmokeReportSchema>;
export const taskSmokePhaseSchema = z.enum(['tasks', 'organization', 'subtasks', 'recurrence', 'notes', 'project-resources', 'calendar-events',
  'schedule', 'schedule-sources', 'schedule-completed', 'schedule-archived', 'holidays', 'holidays-refreshed', 'calendar-recurrence', 'calendar-recurrence-read',
  'today-ordering', 'today-ordering-captured', 'today-ordering-saved', 'today-ordering-hidden', 'today-ordering-restored', 'today-ordering-final']);
export type TaskSmokePhase = z.infer<typeof taskSmokePhaseSchema>;
export interface TaskSmokeClient {
  run: 1 | 2;
  role: 'driver' | 'observer';
  observerReady(phase?: TaskSmokePhase): Promise<void>;
  waitForObserver(phase?: TaskSmokePhase): Promise<void>;
  report(report: TaskSmokeReport): Promise<void>;
}
