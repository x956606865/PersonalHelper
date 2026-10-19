import type { TaskList } from '../contracts/organization';

export interface TaskOrganization { projectId: string | null; listIds: string[] }

/** Lists have already been resolved and checked for existence by the caller. */
export function changeTaskProject(current: TaskOrganization, projectId: string | null, lists: readonly TaskList[]): TaskOrganization {
  if (current.projectId === projectId) return { projectId, listIds: [...current.listIds] };
  const globals = new Set(lists.filter((list) => list.projectId === null).map((list) => list.id));
  return { projectId, listIds: current.listIds.filter((id) => globals.has(id)).sort() };
}

export function changeTaskMembership(current: TaskOrganization, target: TaskList, member: boolean,
  lists: readonly TaskList[]): TaskOrganization {
  const next = member && target.projectId !== null ? changeTaskProject(current, target.projectId, lists)
    : { projectId: current.projectId, listIds: [...current.listIds] };
  next.listIds = member ? [...new Set([...next.listIds, target.id])].sort() : next.listIds.filter((id) => id !== target.id);
  return next;
}
