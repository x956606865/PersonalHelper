import { z } from 'zod';
import { projectOverviewSchema } from './milestones';
import type { ProjectOverview } from './milestones';
import { resultSchema, validate } from './result';
import type { Result } from './result';
import { projectSchema, projectPageSchema, taskListSchema, taskListPageSchema, deletedTaskListSchema,
  createProjectSchema, entityLookupSchema, listProjectsSchema, updateProjectSchema, setProjectArchivedSchema,
  createTaskListSchema, listTaskListsSchema, updateTaskListSchema, deleteTaskListSchema,
  projectLinksSchema, setProjectLinksSchema, projectChangedEventSchema, taskListChangedEventSchema } from './organization';
import type { Project, ProjectLinks, ProjectPage, TaskList, TaskListPage, DeletedTaskList } from './organization';

export const organizationOperationSchema = z.enum(['projects.create', 'projects.get', 'projects.getOverview', 'projects.list', 'projects.update', 'projects.setArchived',
  'projects.getLinks', 'projects.setLinks', 'taskLists.create', 'taskLists.get', 'taskLists.list', 'taskLists.update', 'taskLists.delete']);
export type OrganizationOperation = z.infer<typeof organizationOperationSchema>;
export type OrganizationReply = Result<Project | ProjectLinks | ProjectOverview | ProjectPage | TaskList | TaskListPage | DeletedTaskList>;
export const organizationChannels = {
  'projects.getOverview': 'projects:overview', 'projects.create': 'projects:create', 'projects.get': 'projects:get', 'projects.list': 'projects:list',
  'projects.update': 'projects:update', 'projects.setArchived': 'projects:set-archived',
  'projects.getLinks': 'projects:get-links', 'projects.setLinks': 'projects:set-links',
  'taskLists.create': 'task-lists:create', 'taskLists.get': 'task-lists:get', 'taskLists.list': 'task-lists:list',
  'taskLists.update': 'task-lists:update', 'taskLists.delete': 'task-lists:delete',
  projectChanged: 'projects:changed', listChanged: 'task-lists:changed',
} as const;
export const organizationEventSchema = z.union([projectChangedEventSchema, taskListChangedEventSchema]);
export type OrganizationEvent = z.infer<typeof organizationEventSchema>;
const inputs: Record<OrganizationOperation, z.ZodType> = {
  'projects.getOverview': entityLookupSchema, 'projects.create': createProjectSchema, 'projects.get': entityLookupSchema, 'projects.list': listProjectsSchema,
  'projects.update': updateProjectSchema, 'projects.setArchived': setProjectArchivedSchema,
  'projects.getLinks': entityLookupSchema, 'projects.setLinks': setProjectLinksSchema,
  'taskLists.create': createTaskListSchema, 'taskLists.get': entityLookupSchema, 'taskLists.list': listTaskListsSchema,
  'taskLists.update': updateTaskListSchema, 'taskLists.delete': deleteTaskListSchema,
};
export function validateOrganizationInput(operation: OrganizationOperation, input: unknown): Result<unknown> {
  return validate(inputs[operation], input);
}
const projectResult = resultSchema(projectSchema);
const listResult = resultSchema(taskListSchema);
const outputs: Record<OrganizationOperation, z.ZodType<OrganizationReply>> = {
  'projects.getOverview': resultSchema(projectOverviewSchema), 'projects.create': projectResult, 'projects.get': projectResult, 'projects.list': resultSchema(projectPageSchema),
  'projects.update': projectResult, 'projects.setArchived': projectResult,
  'projects.getLinks': resultSchema(projectLinksSchema), 'projects.setLinks': projectResult,
  'taskLists.create': listResult, 'taskLists.get': listResult, 'taskLists.list': resultSchema(taskListPageSchema),
  'taskLists.update': listResult, 'taskLists.delete': resultSchema(deletedTaskListSchema),
};
export function parseOrganizationReply(operation: OrganizationOperation, input: unknown): OrganizationReply | undefined {
  const parsed = outputs[operation].safeParse(input);
  return parsed.success ? parsed.data : undefined;
}
