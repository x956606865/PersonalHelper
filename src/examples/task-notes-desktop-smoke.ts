import type { TasksClient } from '../contracts/tasks';
import type { TaskNotesClient } from '../contracts/task-notes';
import type { TaskSmokeClient, TaskSmokeReport } from '../contracts/task-smoke';
import type { Result } from '../contracts/result';
const taskId = '30000000-0000-4000-8000-000000000004', attachmentId = '30000000-0000-4000-8000-000000000701';
const take = <T>(r: Result<T>): T => { if (!r.ok) throw new Error(JSON.stringify(r.error)); return r.value; };
function loadImage(url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const image = new Image(); const timer = setTimeout(() => { image.src = ''; reject(new Error('Image load timed out')); }, 5000);
    image.onload = () => { clearTimeout(timer); image.onload = null; image.onerror = null;
      if (image.naturalWidth === 1 && image.naturalHeight === 1) resolve(); else reject(new Error('Unexpected image size')); };
    image.onerror = () => { clearTimeout(timer); image.onload = null; image.onerror = null; reject(new Error('Managed image failed to load')); };
    image.src = url;
  });
}
export async function runTaskNotesDesktopSmoke(tasks: TasksClient, notes: TaskNotesClient, testing: TaskSmokeClient): Promise<TaskSmokeReport> {
  const checks: string[] = [], revisions: number[] = [];
  const check = (name: string, yes: boolean) => { if (!yes) throw new Error(name); checks.push(name); };
  let off = () => {}; let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const expected = testing.role === 'observer' ? (testing.run === 1 ? 4 : 8) : (testing.run === 1 ? 5 : 9);
    let reached!: () => void;
    const arrived = new Promise<void>((resolve, reject) => { reached = resolve; timer = setTimeout(() => reject(new Error('Notes event timed out')), 12_000); });
    void arrived.catch(() => {});
    off = tasks.subscribe((event) => { if (event.taskId === taskId) { revisions.push(event.revision); if (event.revision === expected && event.reason === 'notes') reached(); } });
    if (testing.role === 'observer') {
      await testing.observerReady('notes'); await arrived;
      let note = take(await notes.get({ taskId }));
      check('observer reads committed Markdown and attachment metadata at the task revision', note.revision === expected && note.attachments.length === 1 && note.markdown.includes('attachment:' + attachmentId));
      await loadImage(take(await notes.getPreview({ taskId, attachmentId })).url);
      check('observer renderer decodes the managed PNG through the restricted protocol', true);
      const stale = await notes.save({ taskId, expectedRevision: note.revision - 1, markdown: '过期输入' });
      check('notes reject stale edits across real renderer windows', !stale.ok && stale.error.code === 'CONFLICT');
      if (testing.run === 1) {
        note = take(await notes.save({ taskId, expectedRevision: note.revision, markdown: note.markdown + '\n观察窗口已核对' })).note;
        check('observer note write increments the shared task revision', note.revision === 5);
      } else {
        check('native export adapter writes an independent copy after the original source was removed', !take(await notes.exportAttachment({ taskId, attachmentId })).canceled);
        const removed = take(await notes.save({ taskId, expectedRevision: note.revision, markdown: '附件已移除，正文保留。', removeAttachmentIds: [attachmentId] }));
        check('removal commits body and attachment unlink then cleans the owned copy', removed.note.revision === 9 && removed.note.attachments.length === 0 && !removed.cleanupPending);
      }
    } else {
      await testing.waitForObserver('notes');
      if (testing.run === 1) {
        take(await tasks.create({ id: taskId, title: '备注与附件联调' }));
        let note = take(await notes.save({ taskId, expectedRevision: 1, markdown: '# 测试资料\n\n[链接](https://example.com)' })).note;
        const chosen = take(await notes.chooseFiles());
        check('sandboxed renderer receives a file choice capability without source paths', chosen.files.length === 1 && !JSON.stringify(chosen).includes('smoke-fixtures'));
        note = take(await notes.importAttachment({ taskId, expectedRevision: note.revision, attachmentId, selectionId: chosen.files[0]!.selectionId })).note;
        check('import publishes complete file metadata before returning success', note.revision === 3 && note.attachments[0]!.byteLength === 70 && note.attachments[0]!.mediaType === 'image/png');
        take(await notes.save({ taskId, expectedRevision: note.revision, markdown: note.markdown + `\n\n![图片](attachment:${attachmentId})` }));
      } else {
        const before = take(await notes.get({ taskId }));
        check('Markdown and managed attachment survive full process restart', before.revision === 6 && before.attachments.length === 1 && before.markdown.includes('观察窗口已核对'));
        await loadImage(take(await notes.getPreview({ taskId, attachmentId })).url);
        check('managed image remains readable after original source deletion between launches', true);
        take(await tasks.setCompleted({ id: taskId, expectedRevision: before.revision, completed: false }));
        take(await notes.save({ taskId, expectedRevision: 7, markdown: before.markdown + '\n第二次启动' }));
      }
      await arrived;
      let note = take(await notes.get({ taskId }));
      check('driver observes the other window notes mutation', note.revision === expected);
      if (testing.run === 1) {
        take(await tasks.setCompleted({ id: taskId, expectedRevision: note.revision, completed: true }));
        note = take(await notes.get({ taskId }));
        check('task completion preserves exact note content and attachment ownership', note.revision === 6 && note.attachments.length === 1 && note.markdown.includes('观察窗口已核对'));
      } else {
        const preview = await notes.getPreview({ taskId, attachmentId });
        check('removed attachment can no longer be read through the public client', !preview.ok && preview.error.code === 'ATTACHMENT_NOT_FOUND');
      }
      check('notes events share monotonically increasing task revisions', revisions.every((revision, index) => index === 0 || revision > revisions[index - 1]!));
    }
    return { passed: true, checks };
  } catch (error) { return { passed: false, checks, error: error instanceof Error ? error.message : String(error) }; }
  finally { off(); clearTimeout(timer); }
}
