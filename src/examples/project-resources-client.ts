import { createMockWorkspaceClient } from '../mocks/workspace';
import type { WorkspaceClient } from '../mocks/workspace';
import { sampleProjectResourcesWorkspace } from '../mocks/project-resource-fixtures';
import { newProjectId } from '../contracts/organization';
import { newProjectDocumentId } from '../contracts/project-content';
import { newMilestoneId } from '../contracts/milestones';
import { attachmentMarkdown, newAttachmentId } from '../contracts/task-notes';
import { newTaskId } from '../contracts/result';
import type { Result } from '../contracts/result';

const take = <T>(result: Result<T>): T => { if (!result.ok) throw new Error(JSON.stringify(result.error)); return result.value; };

/** Defaults to memory. Passing window.reiPanel creates real example objects and opens a native file chooser. */
export async function runProjectResourcesExample(
  workspace: Pick<WorkspaceClient, 'projects' | 'projectContent' | 'milestones' | 'tasks'> = createMockWorkspaceClient(sampleProjectResourcesWorkspace()),
): Promise<void> {
  const { projects, projectContent, milestones, tasks } = workspace;
  const project = take(await projects.create({ id: newProjectId(), name: '项目资源示例', category: 'software' }));
  const taskId = newTaskId();
  const refresh = (event: { type: string; reason: string; revision: number }) => console.log('重新查询相关资源：', event.type, event.reason, event.revision);
  const off = [
    projects.subscribe((event) => { if (event.projectId === project.id) refresh(event); }),
    projectContent.subscribe((event) => { if (event.projectId === project.id) refresh(event); }),
    milestones.subscribe((event) => { if (event.projectId === project.id) refresh(event); }),
    tasks.subscribe((event) => { if (event.taskId === taskId) refresh(event); }),
  ];
  try {
    const empty = take(await projectContent.getNote({ projectId: project.id }));
    console.log('新项目的空备注：', empty.markdown, empty.attachments);
    const note = take(await projectContent.saveNote({ projectId: project.id, expectedRevision: empty.revision,
      markdown: '# 项目说明\n\n[参考资料](https://example.com)' })).content;
    console.log('备注使用项目修订号：', note.revision, take(await projects.get({ id: project.id })).revision);
    const staleNote = await projectContent.saveNote({ projectId: project.id, expectedRevision: empty.revision, markdown: '过期的备注草稿' });
    if (!staleNote.ok) {
      if (staleNote.error.code === 'PROJECT_CONFLICT') console.log('保留备注草稿，读取当前项目备注：', take(await projectContent.getNote({ projectId: project.id })).revision);
      else take(staleNote);
    }

    const document = take(await projectContent.createDocument({ id: newProjectDocumentId(), projectId: project.id,
      title: 'API 草稿', markdown: '# 接口说明' }));
    let content = take(await projectContent.updateDocument({ id: document.id, expectedRevision: document.revision,
      changes: { title: 'API 说明', markdown: '# 接口说明\n\n正文关键词不参与标题搜索。' } })).content;
    console.log('按最近更新排列的文档：', take(await projectContent.listDocuments({ projectId: project.id })).items);
    console.log('NFKC、大小写归一后的标题搜索：', take(await projectContent.listDocuments({ projectId: project.id, query: 'ａｐｉ' })).items);
    console.log('正文不参与标题搜索：', take(await projectContent.listDocuments({ projectId: project.id, query: '正文关键词' })).items);

    const owner = { kind: 'document' as const, id: document.id };
    const picked = take(await projectContent.chooseFiles());
    if (picked.canceled) console.log('已取消选择，继续示例。');
    for (const file of picked.files) {
      const attachmentId = newAttachmentId();
      const imported = await projectContent.importAttachment({ owner, expectedRevision: content.revision, attachmentId, selectionId: file.selectionId });
      if (!imported.ok) {
        console.log('导入未确认，保留草稿并重新读取；不自动重试：', imported.error.code, imported.error.writeOutcome);
        content = take(await projectContent.getDocument({ id: document.id }));
        break;
      }
      content = imported.value.content;
    }
    if (content.attachments.length) {
      content = take(await projectContent.updateDocument({ id: document.id, expectedRevision: content.revision,
        changes: { markdown: content.markdown + '\n\n' + content.attachments.map(attachmentMarkdown).join('\n\n') } })).content;
      const image = content.attachments.find((asset) => asset.mediaType.startsWith('image/'));
      if (image) console.log('供图片组件使用的预览：', take(await projectContent.getPreview({ owner, attachmentId: image.id })).mediaType);
    }
    const staleDocument = await projectContent.updateDocument({ id: document.id, expectedRevision: document.revision, changes: { markdown: '过期的文档草稿' } });
    if (!staleDocument.ok) {
      if (staleDocument.error.code === 'DOCUMENT_CONFLICT') {
        content = take(await projectContent.getDocument({ id: document.id }));
        console.log('保留文档草稿，读取文档自身修订号：', content.revision);
      } else take(staleDocument);
    }

    let task = take(await tasks.create({ id: taskId, title: '验收资源示例', projectId: project.id }));
    let milestone = take(await milestones.create({ id: newMilestoneId(), projectId: project.id, title: '资源验收', targetDate: '2026-10-30' }));
    milestone = take(await milestones.setTasks({ id: milestone.id, expectedRevision: milestone.revision, taskIds: [task.id] }));
    task = take(await tasks.setCompleted({ id: task.id, expectedRevision: task.revision, completed: true }));
    console.log('父任务完成后里程碑仍需手动达成：', take(await milestones.get({ id: milestone.id })).status);
    milestone = take(await milestones.setAchieved({ id: milestone.id, expectedRevision: milestone.revision, achieved: true }));
    console.log('当前父任务与手动里程碑分别计数：', take(await projects.getOverview({ id: project.id })));
    take(await tasks.setProject({ id: task.id, expectedRevision: task.revision, projectId: null }));
    console.log('任务迁出后自动解绑，达成状态保留：', take(await milestones.get({ id: milestone.id })));
    console.log('迁出后的当前项目概览：', take(await projects.getOverview({ id: project.id })));
  } finally { for (const unsubscribe of off) unsubscribe(); }
}
