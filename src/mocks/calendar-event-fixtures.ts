import type { MockWorkspaceOptions } from './workspace';
import { sampleNoteFiles } from './task-notes-fixtures';

export function sampleCalendarEventsWorkspace(): MockWorkspaceOptions {
  const projectId = '56000000-0000-4000-8000-000000000001';
  const archivedId = '56000000-0000-4000-8000-000000000002';
  const imageId = '56000000-0000-4000-8000-000000000021';
  const missingImageId = '56000000-0000-4000-8000-000000000022';
  const timestamp = '2026-10-19T05:00:00.000Z';
  const common = { createdAt: timestamp, updatedAt: timestamp, revision: 1 };
  const image = sampleNoteFiles()[0]!;
  const imageFields = { originalName: image.originalName, byteLength: image.bytes.length, mediaType: 'image/png' as const,
    sha256: '4ff6ab670a58c14270e034e2090d9a432caa263a14e0a25785386b0c12f880b5', createdAt: timestamp };
  return {
    initialProjects: [
      { ...common, id: projectId, name: '发布日程', category: 'software', status: 'active', archivedAt: null },
      { ...common, id: archivedId, name: '往期发布', category: 'software', status: 'archived', archivedAt: timestamp },
    ],
    initialCalendarEvents: [
      { ...common, recurrence: null, id: '56000000-0000-4000-8000-000000000011', projectId: null, title: '独立全天日程',
        time: { kind: 'all-day', startDate: '2026-10-19', endDate: '2026-10-19' }, markdown: '# 今日安排', images: [] },
      { ...common, recurrence: null, id: '56000000-0000-4000-8000-000000000012', projectId, title: '三天发布窗口',
        time: { kind: 'all-day', startDate: '2026-10-20', endDate: '2026-10-22' }, markdown: '开始和结束日期都包含当天。', images: [] },
      { ...common, recurrence: null, id: '56000000-0000-4000-8000-000000000013', projectId, title: '跨午夜发布',
        time: { kind: 'timed', startInstant: '2026-10-19T15:00:00.000Z', endInstant: '2026-10-19T17:00:00.000Z', timeZone: 'Asia/Taipei' },
        markdown: `# 发布检查\n\n[参考资料](https://example.com)\n\n![参考图片](attachment:${imageId})`, images: [{ ...imageFields, id: imageId }] },
      { ...common, recurrence: null, id: '56000000-0000-4000-8000-000000000014', projectId: archivedId, title: '归档项目补充会议',
        time: { kind: 'timed', startInstant: '2026-10-20T01:00:00.000Z', endInstant: '2026-10-20T02:00:00.000Z', timeZone: 'Asia/Taipei' },
        markdown: '项目归档后仍可编辑或直接删除日程；列表默认隐藏。', images: [] },
      { ...common, recurrence: null, id: '56000000-0000-4000-8000-000000000015', projectId: null, title: '缺失图片状态',
        time: { kind: 'all-day', startDate: '2026-10-23', endDate: '2026-10-23' },
        markdown: `![副本已丢失](attachment:${missingImageId})`, images: [{ ...imageFields, id: missingImageId }] },
    ],
    initialAttachmentBytes: { [imageId]: image.bytes },
    missingAttachmentIds: [missingImageId],
    attachmentFiles: [image, { originalName: '另一张参考图.png', bytes: new Uint8Array(image.bytes) }],
  };
}
