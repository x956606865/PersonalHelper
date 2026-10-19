import assert from 'node:assert/strict';
import test from 'node:test';
import { createProjectDocumentSchema, listProjectDocumentsSchema, updateProjectDocumentSchema, contentOwnerSchema } from '../src/contracts/project-content';
import { createMilestoneSchema, setMilestoneTasksSchema } from '../src/contracts/milestones';

const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
test('documents require a title and bind cursors to normalized title query and project', () => {
  assert.equal(createProjectDocumentSchema.safeParse({ id: id(1), projectId: id(2), title: ' ' }).success, false);
  assert.equal(createProjectDocumentSchema.parse({ id: id(1), projectId: id(2), title: ' 同名 ' }).title, '同名');
  assert.equal(updateProjectDocumentSchema.safeParse({ id: id(1), expectedRevision: 1, changes: {} }).success, false);
  const cursor = { projectId: id(2), query: 'abc', updatedAt: '2026-10-19T01:00:00.000Z', id: id(1) };
  assert.equal(listProjectDocumentsSchema.parse({ projectId: id(2), query: 'ＡＢＣ', cursor }).query, 'abc');
  assert.equal(listProjectDocumentsSchema.safeParse({ projectId: id(3), query: 'abc', cursor }).success, false);
  assert.equal(listProjectDocumentsSchema.safeParse({ projectId: id(2), query: 'xyz', cursor }).success, false);
  assert.equal(contentOwnerSchema.safeParse({ kind: 'task', id: id(1) }).success, false);
});
test('milestones accept optional civil dates and unique parent task ids', () => {
  assert.equal(createMilestoneSchema.parse({ id: id(1), projectId: id(2), title: '阶段目标' }).targetDate, null);
  assert.equal(createMilestoneSchema.safeParse({ id: id(1), projectId: id(2), title: '阶段目标', targetDate: '2026-02-29' }).success, false);
  assert.equal(createMilestoneSchema.safeParse({ id: id(1), projectId: id(2), title: '阶段目标', targetDate: '2028-02-29' }).success, true);
  assert.equal(setMilestoneTasksSchema.safeParse({ id: id(1), expectedRevision: 1, taskIds: [id(2), id(2)] }).success, false);
});
