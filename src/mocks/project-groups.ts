import {
  createProjectGroupSchema,
  memberApiShares,
  deleteProjectGroupSchema,
  PROJECT_GROUP_LIMITS,
  reorderProjectGroupsSchema,
  updateProjectGroupSchema,
} from '../contracts/project-groups';
import type { ProjectGroup, ProjectGroupsClient } from '../contracts/project-groups';
import { success, validate } from '../contracts/result';

export function createMockProjectGroups(initial: readonly ProjectGroup[] = []): ProjectGroupsClient {
  let groups: ProjectGroup[] = structuredClone([...initial]);
  const listeners = new Set<(next: ProjectGroup[]) => void>();

  const emit = () => {
    const snapshot = structuredClone(groups);
    for (const listener of listeners) listener(snapshot);
  };

  return {
    async list() {
      return success(structuredClone(groups));
    },
    async create(input) {
      const parsed = validate(createProjectGroupSchema, input);
      if (!parsed.ok) return parsed;
      const data = parsed.value;
      if (groups.some((g) => g.id === data.id)) {
        return {
          ok: false,
          error: { code: 'ALREADY_EXISTS', taskId: data.id, writeOutcome: 'not_committed', message: '该项目组已存在。' },
        };
      }
      if (groups.length >= PROJECT_GROUP_LIMITS.groups) {
        return {
          ok: false,
          error: {
            code: 'VALIDATION_ERROR',
            writeOutcome: 'not_committed',
            message: `项目组数量最多 ${PROJECT_GROUP_LIMITS.groups} 个。`,
            issues: [{ field: 'groups', message: `项目组数量最多 ${PROJECT_GROUP_LIMITS.groups} 个。` }],
          },
        };
      }
      const created: ProjectGroup = {
        id: data.id,
        name: data.name,
        projectIds: [...data.projectIds],
        primaryProjectId: data.primaryProjectId,
        hiddenTabs: [...data.hiddenTabs],
        apiShares: data.apiShares ?? [],
        updatedAt: new Date().toISOString(),
      };
      groups = [...groups, created];
      emit();
      return success(structuredClone(created));
    },
    async update(input) {
      const parsed = validate(updateProjectGroupSchema, input);
      if (!parsed.ok) return parsed;
      const data = parsed.value;
      const index = groups.findIndex((g) => g.id === data.id);
      if (index < 0) {
        return {
          ok: false,
          error: { code: 'NOT_FOUND', taskId: data.id, writeOutcome: 'not_committed', message: '找不到该项目组。' },
        };
      }
      const updated: ProjectGroup = {
        id: data.id,
        name: data.name,
        projectIds: [...data.projectIds],
        primaryProjectId: data.primaryProjectId,
        hiddenTabs: [...data.hiddenTabs],
        apiShares: data.apiShares ?? memberApiShares(groups[index]!.apiShares ?? [], data.projectIds),
        updatedAt: new Date().toISOString(),
      };
      groups = groups.map((g, idx) => (idx === index ? updated : g));
      emit();
      return success(structuredClone(updated));
    },
    async delete(input) {
      const parsed = validate(deleteProjectGroupSchema, input);
      if (!parsed.ok) return parsed;
      if (!groups.some((g) => g.id === parsed.value.id)) {
        return {
          ok: false,
          error: { code: 'NOT_FOUND', taskId: parsed.value.id, writeOutcome: 'not_committed', message: '找不到该项目组。' },
        };
      }
      groups = groups.filter((g) => g.id !== parsed.value.id);
      emit();
      return success({ id: parsed.value.id });
    },
    async reorder(input) {
      const parsed = validate(reorderProjectGroupsSchema, input);
      if (!parsed.ok) return parsed;
      const byId = new Map(groups.map((g) => [g.id, g]));
      const ordered: ProjectGroup[] = [];
      const seen = new Set<string>();
      for (const id of parsed.value.groupIds) {
        const found = byId.get(id);
        if (found) {
          ordered.push(found);
          seen.add(id);
        }
      }
      for (const item of groups) {
        if (!seen.has(item.id)) ordered.push(item);
      }
      groups = ordered;
      emit();
      return success(structuredClone(groups));
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
