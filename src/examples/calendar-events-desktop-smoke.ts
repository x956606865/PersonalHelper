import type { WorkspaceClient } from '../mocks/workspace';
import type { TaskSmokeClient, TaskSmokeReport } from '../contracts/task-smoke';
import type { Result } from '../contracts/result';
import { calendarEventTimeForDisplay } from '../contracts/calendar-events';

const id = (n: number) => `90000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const projectId = id(1), taskId = id(2), eventId = id(10), imageId = id(40), taskImageId = id(41);
const take = <T>(result: Result<T>): T => { if (!result.ok) throw new Error(JSON.stringify(result.error)); return result.value; };
function loadImage(url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    const timer = setTimeout(() => { image.src = ''; reject(new Error('Calendar image timed out')); }, 5000);
    image.onload = () => { clearTimeout(timer); image.onload = null; image.onerror = null;
      image.naturalWidth === 1 && image.naturalHeight === 1 ? resolve() : reject(new Error('Unexpected calendar image dimensions')); };
    image.onerror = () => { clearTimeout(timer); image.onload = null; image.onerror = null; reject(new Error('Calendar image failed to decode')); };
    image.src = url;
  });
}
export async function runCalendarEventsDesktopSmoke(c: Pick<WorkspaceClient, 'calendarEvents' | 'projects' | 'tasks' | 'taskNotes'>,
  testing: TaskSmokeClient): Promise<TaskSmokeReport> {
  const checks: string[] = [], revisions: number[] = [];
  const check = (name: string, yes: boolean) => { if (!yes) throw new Error(name); checks.push(name); };
  let timer: ReturnType<typeof setTimeout> | undefined, off = () => {};
  try {
    const expected = testing.role === 'observer' ? (testing.run === 1 ? 3 : 6) : (testing.run === 1 ? 4 : 7);
    let reached!: () => void;
    const arrived = new Promise<void>((resolve, reject) => { reached = resolve; timer = setTimeout(() => reject(new Error('Calendar event timed out')), 12_000); });
    void arrived.catch(() => {});
    off = c.calendarEvents.subscribe((event) => { if (event.eventId === eventId) { revisions.push(event.revision); if (event.revision === expected) reached(); } });
    const preview = () => c.calendarEvents.getPreview({ eventId, imageId });
    if (testing.role === 'observer') {
      await testing.observerReady('calendar-events'); await arrived;
      const event = take(await c.calendarEvents.get({ id: eventId }));
      check('observer reads the committed calendar image and independent revision', event.revision === expected && event.images.length === 1);
      await loadImage(take(await preview()).url);
      check('observer decodes a calendar image through the restricted protocol', true);
      const stale = await c.calendarEvents.update({ id: eventId, expectedRevision: event.revision - 1, changes: { title: '过期日程' } });
      check('calendar edits reject stale drafts across real windows', !stale.ok && stale.error.code === 'CALENDAR_EVENT_CONFLICT');
      if (testing.run === 1) {
        const display = take(calendarEventTimeForDisplay({ time: event.time, timeZone: 'Asia/Taipei' }));
        check('actual calendar instants display across midnight without changing stored time', display.start.date === '2026-10-19'
          && display.start.time === '23:00' && display.end.date === '2026-10-20' && display.end.time === '01:00');
        take(await c.calendarEvents.update({ id: eventId, expectedRevision: event.revision, changes: { title: '另一窗口确认的日程' } }));
      } else {
        check('calendar image exports after the original source was removed', !take(await c.calendarEvents.exportImage({ eventId, imageId })).canceled);
        const deleted = take(await c.calendarEvents.delete({ id: eventId, expectedRevision: event.revision }));
        check('direct event deletion commits and cleans its owned image', !deleted.cleanupPending && deleted.projectId === projectId);
      }
    } else {
      await testing.waitForObserver('calendar-events');
      if (testing.run === 1) {
        take(await c.projects.create({ id: projectId, name: '日程联调项目' }));
        take(await c.tasks.create({ id: taskId, title: '保留另一归属的图片' }));
        let chosen = take(await c.taskNotes.chooseFiles()).files[0]!;
        take(await c.taskNotes.importAttachment({ taskId, expectedRevision: 1, attachmentId: taskImageId, selectionId: chosen.selectionId }));
        let event = take(await c.calendarEvents.create({ id: eventId, projectId, title: '跨天日程',
          time: { kind: 'all-day', startDate: '2026-10-19', endDate: '2026-10-21' } }));
        const same = take(await c.calendarEvents.update({ id: eventId, expectedRevision: 1, changes: { time: event.time } }));
        check('calendar no-op preserves the independent revision', same.event.revision === 1);
        chosen = take(await c.calendarEvents.chooseImages()).files[0]!;
        check('calendar chooser exposes no filesystem path', !JSON.stringify(chosen).includes('smoke-fixtures'));
        event = take(await c.calendarEvents.importImage({ eventId, expectedRevision: event.revision, imageId, selectionId: chosen.selectionId })).event;
        check('calendar import commits byte-identified PNG metadata', event.revision === 2 && event.images[0]!.byteLength === 70 && event.images[0]!.mediaType === 'image/png');
        take(await c.calendarEvents.update({ id: eventId, expectedRevision: event.revision, changes: {
          markdown: `# 日程\n![图](attachment:${imageId})`, time: { kind: 'timed', startInstant: '2026-10-19T15:00:00.000Z',
            endInstant: '2026-10-19T17:00:00.000Z', timeZone: 'Asia/Taipei' },
        } }));
        await arrived;
        event = take(await c.calendarEvents.get({ id: eventId }));
        check('driver observes the other window calendar edit without changing project revision', event.revision === 4
          && event.title === '另一窗口确认的日程' && take(await c.projects.get({ id: projectId })).revision === 1);
        take(await c.projects.setArchived({ id: projectId, expectedRevision: 1, archived: true }));
        const saved = take(await c.calendarEvents.update({ id: eventId, expectedRevision: 4, changes: { markdown: '正文图片标记已删除。' } }));
        check('archived calendar editing retains images when only Markdown markers are removed', saved.event.revision === 5 && saved.event.images.length === 1);
      } else {
        const event = take(await c.calendarEvents.get({ id: eventId }));
        check('calendar fields and image ownership survive full process restart', event.revision === 5 && event.images[0]!.id === imageId
          && event.time.kind === 'timed' && event.time.startInstant === '2026-10-19T15:00:00.000Z' && !event.markdown.includes('attachment:'));
        check('archived calendar events are hidden by default and available with the explicit filter',
          take(await c.calendarEvents.list()).items.every((item) => item.id !== eventId)
          && take(await c.calendarEvents.list({ includeArchived: true })).items.some((item) => item.id === eventId));
        await loadImage(take(await preview()).url);
        check('calendar managed copy remains readable without its original', true);
        take(await c.calendarEvents.update({ id: eventId, expectedRevision: 5, changes: { markdown: '第二次启动保存。' } }));
        await arrived;
        const deleted = await c.calendarEvents.get({ id: eventId });
        check('driver observes the other window direct deletion', !deleted.ok && deleted.error.code === 'CALENDAR_EVENT_NOT_FOUND');
        await loadImage(take(await c.taskNotes.getPreview({ taskId, attachmentId: taskImageId })).url);
        check('calendar deletion preserves the unrelated task image and task revision', take(await c.tasks.get({ id: taskId })).revision === 2);
      }
      check('calendar notifications arrive in increasing revision order', revisions.every((revision, index) => index === 0 || revision > revisions[index - 1]!));
    }
    return { passed: true, checks };
  } catch (error) { return { passed: false, checks, error: error instanceof Error ? error.message : String(error) }; }
  finally { off(); clearTimeout(timer); }
}
