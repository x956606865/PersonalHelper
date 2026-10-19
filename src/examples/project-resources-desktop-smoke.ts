import type { WorkspaceClient } from '../mocks/workspace';
import type { TaskSmokeClient, TaskSmokeReport } from '../contracts/task-smoke';
import type { Result } from '../contracts/result';
import type { DocumentChangedEvent } from '../contracts/project-content';
import type { MilestoneChangedEvent } from '../contracts/milestones';

const id = (n: number) => `80000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const projectId = id(1), otherProjectId = id(2), taskId = id(10), documentId = id(20), milestoneId = id(30);
const noteAssetId = id(40), documentAssetId = id(41);
const take = <T>(result: Result<T>): T => { if (!result.ok) throw new Error(JSON.stringify(result.error)); return result.value; };
function loadImage(url: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    const timer = setTimeout(() => { image.src = ''; reject(new Error('Project image timed out')); }, 5000);
    image.onload = () => { clearTimeout(timer); image.onload = null; image.onerror = null;
      image.naturalWidth === 1 && image.naturalHeight === 1 ? resolve() : reject(new Error('Unexpected project image dimensions')); };
    image.onerror = () => { clearTimeout(timer); image.onload = null; image.onerror = null; reject(new Error('Project image failed to decode')); };
    image.src = url;
  });
}
export async function runProjectResourcesDesktopSmoke(c: Pick<WorkspaceClient, 'projects' | 'projectContent' | 'milestones' | 'tasks'>,
  testing: TaskSmokeClient): Promise<TaskSmokeReport> {
  const checks: string[] = [], projectRevisions: number[] = [];
  const check = (name: string, yes: boolean) => { if (!yes) throw new Error(name); checks.push(name); };
  const off: (() => void)[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    let reached!: () => void;
    const arrived = new Promise<void>((resolve, reject) => { reached = resolve; timer = setTimeout(() => reject(new Error('Project resource event timed out')), 12_000); });
    void arrived.catch(() => {});
    const onResource = (event: DocumentChangedEvent | MilestoneChangedEvent) => {
      if (testing.run === 1 && testing.role === 'observer') {
        if (event.type === 'milestone.changed' && event.milestoneId === milestoneId && event.revision === 2) reached();
      } else if (event.type === 'project-document.changed' && event.documentId === documentId
        && event.revision === (testing.run === 1 ? 4 : testing.role === 'observer' ? 5 : 6)) reached();
    };
    off.push(c.projectContent.subscribe(onResource), c.milestones.subscribe(onResource),
      c.projects.subscribe((event) => { if (event.projectId === projectId) projectRevisions.push(event.revision); }));
    const notePreview = () => c.projectContent.getPreview({ owner: { kind: 'project', id: projectId }, attachmentId: noteAssetId });
    const documentPreview = () => c.projectContent.getPreview({ owner: { kind: 'document', id: documentId }, attachmentId: documentAssetId });
    if (testing.role === 'observer') {
      await testing.observerReady('project-resources'); await arrived;
      const note = take(await c.projectContent.getNote({ projectId }));
      const document = take(await c.projectContent.getDocument({ id: documentId }));
      await loadImage(take(await notePreview()).url); await loadImage(take(await documentPreview()).url);
      check('observer decodes project-note and document copies through the restricted image protocol', true);
      if (testing.run === 1) {
        check('observer reads committed project Markdown and independent document content', note.revision === 4 && document.revision === 3
          && note.markdown.includes('attachment:' + noteAssetId) && document.markdown.includes('attachment:' + documentAssetId));
        check('project-note commits reach the other window as project events', projectRevisions.includes(4));
        const overview = take(await c.projects.getOverview({ id: projectId }));
        check('overview counts the parent once and reports manual achievement separately', overview.tasks.open === 1 && overview.tasks.total === 1
          && overview.milestones.achieved === 1 && overview.milestones.total === 1);
        const staleNote = await c.projectContent.saveNote({ projectId, expectedRevision: 3, markdown: '过期项目说明' });
        const staleDocument = await c.projectContent.updateDocument({ id: documentId, expectedRevision: 2, changes: { title: '过期文档标题' } });
        check('both content types reject stale cross-window drafts', !staleNote.ok && staleNote.error.code === 'PROJECT_CONFLICT'
          && !staleDocument.ok && staleDocument.error.code === 'DOCUMENT_CONFLICT');
        take(await c.projectContent.updateDocument({ id: documentId, expectedRevision: 3, changes: { title: '观察窗口确认的资料' } }));
      } else {
        check('archived project content remains readable and editable after restart', note.revision === 6 && document.revision === 5
          && take(await c.projects.get({ id: projectId })).status === 'archived');
        check('document copy exports after the original file was removed', !take(await c.projectContent.exportAttachment({
          owner: { kind: 'document', id: documentId }, attachmentId: documentAssetId })).canceled);
        const deleted = take(await c.projectContent.deleteDocument({ id: documentId, expectedRevision: 5 }));
        check('document deletion commits and cleans its copied attachment', !deleted.cleanupPending);
      }
    } else {
      await testing.waitForObserver('project-resources');
      if (testing.run === 1) {
        take(await c.projects.create({ id: projectId, name: '项目资源联调' }));
        take(await c.projects.create({ id: otherProjectId, name: '任务移入目标' }));
        let task = take(await c.tasks.create({ id: taskId, title: '里程碑父任务', projectId }));
        task = take(await c.tasks.createSubtask({ id: taskId, expectedRevision: task.revision, subtaskId: id(11), title: '仅随父任务查看' }));
        let note = take(await c.projectContent.saveNote({ projectId, expectedRevision: 1, markdown: '# 项目说明' })).content;
        let selected = take(await c.projectContent.chooseFiles()).files[0]!;
        note = take(await c.projectContent.importAttachment({ owner: { kind: 'project', id: projectId }, expectedRevision: note.revision,
          attachmentId: noteAssetId, selectionId: selected.selectionId })).content;
        take(await c.projectContent.saveNote({ projectId, expectedRevision: note.revision, markdown: note.markdown + `\n![图片](attachment:${noteAssetId})` }));
        let document = take(await c.projectContent.createDocument({ id: documentId, projectId, title: '参考资料' }));
        selected = take(await c.projectContent.chooseFiles()).files[0]!;
        const imported = take(await c.projectContent.importAttachment({ owner: { kind: 'document', id: documentId }, expectedRevision: document.revision,
          attachmentId: documentAssetId, selectionId: selected.selectionId })).content;
        take(await c.projectContent.updateDocument({ id: documentId, expectedRevision: imported.revision,
          changes: { markdown: `# 文档\n![图片](attachment:${documentAssetId})` } }));
        take(await c.milestones.create({ id: milestoneId, projectId, title: '阶段目标', targetDate: '2026-10-19', taskIds: [taskId] }));
        const linked = take(await c.tasks.list({ view: { kind: 'milestone', milestoneId } }));
        check('milestone view returns one parent with its child', linked.items.length === 1 && linked.items[0]!.subtasks.length === 1);
        take(await c.milestones.setAchieved({ id: milestoneId, expectedRevision: 1, achieved: true }));
        await arrived;
        document = take(await c.projectContent.getDocument({ id: documentId }));
        check('driver observes the document edit committed by the other window', document.revision === 4 && document.title === '观察窗口确认的资料');
        take(await c.tasks.setProject({ id: taskId, expectedRevision: task.revision, projectId: otherProjectId }));
        check('moving the parent unlinks its milestone atomically', take(await c.milestones.get({ id: milestoneId })).taskIds.length === 0);
        take(await c.projects.setArchived({ id: projectId, expectedRevision: 4, archived: true }));
        take(await c.projectContent.saveNote({ projectId, expectedRevision: 5, markdown: '# 归档后编辑\n' + `![图片](attachment:${noteAssetId})` }));
      } else {
        const note = take(await c.projectContent.getNote({ projectId }));
        const document = take(await c.projectContent.getDocument({ id: documentId }));
        const milestone = take(await c.milestones.get({ id: milestoneId }));
        check('project content, milestone achievement and unlinked membership survive process restart', note.revision === 6
          && document.revision === 4 && milestone.revision === 3 && milestone.status === 'achieved' && milestone.taskIds.length === 0);
        await loadImage(take(await notePreview()).url); await loadImage(take(await documentPreview()).url);
        check('both managed project images survive deletion of their original source', true);
        take(await c.projectContent.updateDocument({ id: documentId, expectedRevision: 4, changes: { markdown: document.markdown + '\n第二次启动' } }));
        await arrived;
        const deleted = await c.projectContent.getDocument({ id: documentId });
        check('driver sees the other window document deletion', !deleted.ok && deleted.error.code === 'DOCUMENT_NOT_FOUND');
        const saved = take(await c.projectContent.saveNote({ projectId, expectedRevision: 6, markdown: '附件清理完成。', removeAttachmentIds: [noteAssetId] }));
        check('project-note removal succeeds after document deletion without leftover copies', saved.content.attachments.length === 0 && !saved.cleanupPending);
        take(await c.milestones.delete({ id: milestoneId, expectedRevision: 3 }));
        check('milestone deletion keeps the moved parent and child', take(await c.tasks.get({ id: taskId })).subtasks.length === 1
          && take(await c.projects.getOverview({ id: otherProjectId })).tasks.total === 1);
      }
    }
    return { passed: true, checks };
  } catch (error) { return { passed: false, checks, error: error instanceof Error ? error.message : String(error) }; }
  finally { off.forEach((unsubscribe) => unsubscribe()); clearTimeout(timer); }
}
