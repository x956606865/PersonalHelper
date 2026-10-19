import { createMockWorkspaceClient } from '../mocks/workspace';
import type { WorkspaceClient } from '../mocks/workspace';
import { sampleCalendarEventsWorkspace } from '../mocks/calendar-event-fixtures';
import { calendarEventTimeForDisplay, newCalendarEventId } from '../contracts/calendar-events';
import { resolveLocalTaskTime } from '../contracts/task-dates';
import { newProjectId } from '../contracts/organization';
import { attachmentMarkdown, newAttachmentId } from '../contracts/task-notes';
import type { Result } from '../contracts/result';

const take = <T>(result: Result<T>): T => { if (!result.ok) throw new Error(JSON.stringify(result.error)); return result.value; };

export async function runCalendarEventsExample(
  workspace: Pick<WorkspaceClient, 'calendarEvents' | 'projects'> = createMockWorkspaceClient(sampleCalendarEventsWorkspace()),
): Promise<void> {
  const { calendarEvents, projects } = workspace;
  const project = take(await projects.create({ id: newProjectId(), name: '手动日程示例', category: 'software' }));
  const unsubscribe = calendarEvents.subscribe((event) => console.log('重新查询日历列表与已打开的日程：', event.eventId, event.reason, event.revision));
  try {
    let event = take(await calendarEvents.create({ id: newCalendarEventId(), title: '独立的三天日程',
      time: { kind: 'all-day', startDate: '2026-10-20', endDate: '2026-10-22' }, markdown: '# 日程说明' }));
    console.log('全天首尾日期均包含当天，跨时区保持日期：',
      take(calendarEventTimeForDisplay({ time: event.time, timeZone: 'America/Los_Angeles' })));
    event = take(await calendarEvents.update({ id: event.id, expectedRevision: event.revision,
      changes: { projectId: project.id } })).event;
    console.log('关联项目只改变日程修订号：', event.revision, take(await projects.get({ id: project.id })).revision);

    const start = take(resolveLocalTaskTime({ localDateTime: '2026-10-19T23:00', timeZone: 'Asia/Taipei' }));
    const end = take(resolveLocalTaskTime({ localDateTime: '2026-10-20T01:00', timeZone: 'Asia/Taipei' }));
    if (start.kind !== 'resolved' || end.kind !== 'resolved') throw new Error('请重新选择或确认当地时间。');
    const timed = take(await calendarEvents.create({ id: newCalendarEventId(), projectId: project.id, title: '跨午夜发布',
      time: { kind: 'timed', startInstant: start.value.instant, endInstant: end.value.instant, timeZone: start.value.timeZone } }));
    const displayZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    console.log('保存实际时刻，按当前系统时区显示：', displayZone, take(calendarEventTimeForDisplay({ time: timed.time, timeZone: displayZone })));
    const skipped = take(resolveLocalTaskTime({ localDateTime: '2026-03-08T02:30', timeZone: 'America/New_York' }));
    console.log('不存在的夏令时时刻必须重新选择：', skipped.kind);
    const repeated = take(resolveLocalTaskTime({ localDateTime: '2026-11-01T01:30', timeZone: 'America/New_York' }));
    if (repeated.kind === 'ambiguous') console.log('重复时刻须由用户明确选一次：', repeated.choices, repeated.offsets);

    const oldRevision = event.revision;
    event = take(await calendarEvents.update({ id: event.id, expectedRevision: event.revision,
      changes: { markdown: '# 更新后的日程说明' } })).event;
    const staleDraft = '# 另一窗口尚未保存的草稿';
    const stale = await calendarEvents.update({ id: event.id, expectedRevision: oldRevision, changes: { markdown: staleDraft } });
    if (!stale.ok) {
      if (stale.error.code !== 'CALENDAR_EVENT_CONFLICT') take(stale);
      event = take(await calendarEvents.get({ id: event.id }));
      console.log('冲突时保留草稿，由用户合并后使用最新版本保存：', staleDraft, event.revision);
    }
    const selected = take(await calendarEvents.chooseImages());
    if (selected.canceled) console.log('已取消图片选择，继续示例。');
    for (const file of selected.files) {
      const imported = await calendarEvents.importImage({ eventId: event.id, expectedRevision: event.revision,
        imageId: newAttachmentId(), selectionId: file.selectionId });
      if (!imported.ok) {
        console.log('导入未确认，保留草稿并重新读取：', imported.error.code, imported.error.writeOutcome);
        event = take(await calendarEvents.get({ id: event.id }));
        break;
      }
      event = imported.value.event;
    }
    if (event.images.length) {
      event = take(await calendarEvents.update({ id: event.id, expectedRevision: event.revision,
        changes: { markdown: event.markdown + '\n\n' + event.images.map(attachmentMarkdown).join('\n\n') } })).event;
      const image = event.images[0]!;
      console.log('内部图片预览：', take(await calendarEvents.getPreview({ eventId: event.id, imageId: image.id })).mediaType);
      event = take(await calendarEvents.update({ id: event.id, expectedRevision: event.revision,
        changes: { markdown: '# 移除正文标记，图片仍保留' } })).event;
      console.log('删除标记后保留的图片：', event.images.length);
      const removed = take(await calendarEvents.update({ id: event.id, expectedRevision: event.revision,
        changes: { removeImageIds: [image.id] } }));
      event = removed.event;
      console.log('显式移除图片，已提交；清理是否待完成：', removed.cleanupPending);
    }
    const filter = { kind: 'project' as const, projectId: project.id };
    const first = take(await calendarEvents.list({ project: filter, limit: 1 }));
    console.log('仅含元数据的第一页：', first.items);
    if (first.nextCursor) console.log('同一过滤条件的下一页：', take(await calendarEvents.list({ project: filter, limit: 1, cursor: first.nextCursor })).items);
    take(await projects.setArchived({ id: project.id, expectedRevision: project.revision, archived: true }));
    console.log('默认隐藏归档项目日程：', take(await calendarEvents.list({ project: filter })).items);
    console.log('显式包含归档项目日程：', take(await calendarEvents.list({ project: filter, includeArchived: true })).items);
    event = take(await calendarEvents.update({ id: event.id, expectedRevision: event.revision, changes: { title: '归档后仍可编辑' } })).event;
    const extra = take(await calendarEvents.create({ id: newCalendarEventId(), projectId: project.id, title: '归档后仍可创建', time: event.time }));
    take(await calendarEvents.delete({ id: extra.id, expectedRevision: extra.revision }));
    const deleted = take(await calendarEvents.delete({ id: event.id, expectedRevision: event.revision }));
    take(await calendarEvents.delete({ id: timed.id, expectedRevision: timed.revision }));
    console.log('直接删除日程并清理剩余图片，无回收站；清理是否待完成：', deleted.cleanupPending);
  } finally { unsubscribe(); }
}
