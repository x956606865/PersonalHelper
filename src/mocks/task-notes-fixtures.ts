import type { MockWorkspaceOptions } from './workspace';
import type { Task } from '../contracts/tasks';

export const NOTE_FIXTURE_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';
export function sampleNoteFiles(): { originalName: string; bytes: Uint8Array }[] {
  return [
    { originalName: '演示图片.png', bytes: Uint8Array.from(atob(NOTE_FIXTURE_PNG_BASE64), (char) => char.charCodeAt(0)) },
    { originalName: '资料.txt', bytes: new TextEncoder().encode('附件资料\n可另存副本。\n') },
  ];
}
export function sampleNotesWorkspace(): MockWorkspaceOptions {
  const taskId = '54000000-0000-4000-8000-000000000001', attachmentId = '54000000-0000-4000-8000-000000000002';
  const createdAt = '2026-10-19T05:00:00.000Z';
  const task: Task = { id: taskId, title: '带资料的任务', revision: 1, createdAt, updatedAt: createdAt,
    status: 'open', completedAt: null, projectId: null, listIds: [], subtasks: [], recurrence: null, canUndoRecurrence: false, source: null, planned: null, due: null };
  const file = sampleNoteFiles()[0]!;
  return { initialTasks: [task], initialNotes: [{ taskId, revision: 1, markdown: `# 参考资料\n\n[链接](https://example.com)\n\n![图片](attachment:${attachmentId})`,
    attachments: [{ id: attachmentId, originalName: file.originalName, byteLength: 70, mediaType: 'image/png',
      sha256: '4ff6ab670a58c14270e034e2090d9a432caa263a14e0a25785386b0c12f880b5', createdAt }] }],
    initialAttachmentBytes: { [attachmentId]: file.bytes }, attachmentFiles: sampleNoteFiles() };
}
