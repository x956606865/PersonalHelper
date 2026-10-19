import { createMockWorkspaceClient } from '../mocks/workspace';
import type { WorkspaceClient } from '../mocks/workspace';
import { sampleNoteFiles } from '../mocks/task-notes-fixtures';
import { attachmentMarkdown, newAttachmentId } from '../contracts/task-notes';
import { newTaskId } from '../contracts/result';
import type { Result } from '../contracts/result';
const take = <T>(result: Result<T>): T => { if (!result.ok) throw new Error(JSON.stringify(result.error)); return result.value; };

/** Defaults to memory. Passing the desktop bridge creates a real task and opens a native file chooser. */
export async function runTaskNotesExample(workspace: Pick<WorkspaceClient, 'tasks' | 'taskNotes'> = createMockWorkspaceClient({ attachmentFiles: sampleNoteFiles() })): Promise<void> {
  const { tasks, taskNotes } = workspace;
  const task = take(await tasks.create({ id: newTaskId(), title: '准备资料' }));
  const off = tasks.subscribe((event) => { if (event.taskId === task.id) console.log('重新读取备注与任务：', event.reason, event.revision); });
  try {
    let note = take(await taskNotes.get({ taskId: task.id }));
    note = take(await taskNotes.save({ taskId: task.id, expectedRevision: note.revision, markdown: '# 资料\n\n[参考链接](https://example.com)' })).note;
    const picked = take(await taskNotes.chooseFiles());
    for (const file of picked.files) {
      const attachmentId = newAttachmentId();
      const result = await taskNotes.importAttachment({ taskId: task.id, expectedRevision: note.revision, attachmentId, selectionId: file.selectionId });
      if (!result.ok) { console.log('导入未完成，请按错误分类处理并重新读取：', result.error); note = take(await taskNotes.get({ taskId: task.id })); break; }
      note = result.value.note;
    }
    const image = note.attachments.find((asset) => asset.mediaType.startsWith('image/'));
    if (image) {
      note = take(await taskNotes.save({ taskId: task.id, expectedRevision: note.revision, markdown: note.markdown + '\n\n' + attachmentMarkdown(image) })).note;
      console.log('供图片组件使用的受限地址：', take(await taskNotes.getPreview({ taskId: task.id, attachmentId: image.id })).mediaType);
    }
    const stale = await taskNotes.save({ taskId: task.id, expectedRevision: note.revision - 1, markdown: '过期编辑' });
    if (!stale.ok && stale.error.code === 'CONFLICT') console.log('保留编辑草稿，重新读取并由用户决定合并。');
    if (image) {
      const removed = take(await taskNotes.save({ taskId: task.id, expectedRevision: note.revision,
        markdown: '# 资料\n\n已移除演示图片，其他文件仍保留。', removeAttachmentIds: [image.id] }));
      console.log('正文与移除已保存：', removed.note.markdown, '待清理：', removed.cleanupPending);
    }
  } finally { off(); }
}
