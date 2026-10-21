import type { MockWorkspaceOptions } from './workspace';
import { sampleNoteFiles } from './task-notes-fixtures';

export function sampleProjectResourcesWorkspace(): MockWorkspaceOptions {
  const projectId = '55000000-0000-4000-8000-000000000001';
  const archivedId = '55000000-0000-4000-8000-000000000002';
  const openTaskId = '55000000-0000-4000-8000-000000000011';
  const completedTaskId = '55000000-0000-4000-8000-000000000012';
  const archivedTaskId = '55000000-0000-4000-8000-000000000013';
  const attachmentId = '55000000-0000-4000-8000-000000000021';
  const createdAt = '2026-10-19T05:00:00.000Z', updatedAt = '2026-10-19T06:00:00.000Z';
  const common = { createdAt, updatedAt: createdAt, revision: 1 };
  const taskFields = { ...common, planned: null, due: null, listIds: [], subtasks: [], recurrence: null, canUndoRecurrence: false, source: null };
  const image = sampleNoteFiles()[0]!;
  return {
    initialProjects: [
      { ...common, id: projectId, name: '产品发布', category: 'software', status: 'active', archivedAt: null },
      { ...common, id: archivedId, name: '上次发布', category: 'software', status: 'archived', archivedAt: createdAt },
    ],
    initialTasks: [
      { ...taskFields, id: openTaskId, projectId, title: '验收发布资料', status: 'open', completedAt: null,
        subtasks: [
          { id: '55000000-0000-4000-8000-000000000014', title: '检查链接', status: 'completed', completedAt: createdAt, createdAt, updatedAt: createdAt },
          { id: '55000000-0000-4000-8000-000000000015', title: '检查截图', status: 'open', completedAt: null, createdAt, updatedAt: createdAt },
        ] },
      { ...taskFields, id: completedTaskId, projectId, title: '确认发布范围', status: 'completed', completedAt: createdAt },
      { ...taskFields, id: archivedTaskId, projectId: archivedId, title: '补充上次发布说明', status: 'open', completedAt: null },
    ],
    initialProjectNotes: [
      { kind: 'project', projectId, revision: 1, markdown: `# 发布资料\n\n[参考链接](https://example.com)\n\n![参考图](attachment:${attachmentId})`,
        attachments: [{ id: attachmentId, originalName: image.originalName, byteLength: image.bytes.length, mediaType: 'image/png',
          sha256: '4ff6ab670a58c14270e034e2090d9a432caa263a14e0a25785386b0c12f880b5', createdAt }] },
      { kind: 'project', projectId: archivedId, revision: 1, markdown: '# 上次发布\n\n归档后仍可补充备注、文档与里程碑。', attachments: [] },
    ],
    initialDocuments: [
      { ...common, id: '55000000-0000-4000-8000-000000000031', kind: 'document', projectId, title: 'API 说明',
        markdown: '# 接口约定\n\n这里只是正文，不参与标题搜索。', attachments: [] },
      { ...common, id: '55000000-0000-4000-8000-000000000032', kind: 'document', projectId, title: 'API 说明',
        revision: 2, updatedAt, markdown: '# 验收说明\n\n允许同名文档，以 ID 区分；列表按最近更新排序。', attachments: [] },
    ],
    initialMilestones: [
      { ...common, id: '55000000-0000-4000-8000-000000000041', projectId, title: '发布验收', targetDate: '2026-10-30',
        taskIds: [openTaskId, completedTaskId], status: 'open', achievedAt: null },
      { ...common, id: '55000000-0000-4000-8000-000000000042', projectId, title: '范围已确认', targetDate: null,
        taskIds: [openTaskId], status: 'achieved', achievedAt: createdAt },
      { ...common, id: '55000000-0000-4000-8000-000000000043', projectId: archivedId, title: '补充发布资料', targetDate: null,
        taskIds: [archivedTaskId], status: 'open', achievedAt: null },
    ],
    initialAttachmentBytes: { [attachmentId]: image.bytes },
    attachmentFiles: sampleNoteFiles(),
  };
}
