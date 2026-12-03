import {
  createProjectGroupSchema,
  memberApiShares,
  deleteProjectGroupSchema,
  PROJECT_GROUP_LIMITS,
  projectGroupsFileSchema,
  reorderProjectGroupsSchema,
  updateProjectGroupSchema,
} from '../contracts/project-groups';
import type {
  CreateProjectGroupInput,
  DeleteProjectGroupInput,
  ProjectGroup,
  ReorderProjectGroupsInput,
  UpdateProjectGroupInput,
} from '../contracts/project-groups';
import { success, validate } from '../contracts/result';
import type { Result } from '../contracts/result';
import { readJsonFile, writeJsonFile } from './json-file';

export interface ProjectGroupsStore {
  list(): Promise<ProjectGroup[]>;
  create(input: CreateProjectGroupInput): Promise<Result<ProjectGroup>>;
  update(input: UpdateProjectGroupInput): Promise<Result<ProjectGroup>>;
  delete(input: DeleteProjectGroupInput): Promise<Result<{ id: string }>>;
  reorder(input: ReorderProjectGroupsInput): Promise<Result<ProjectGroup[]>>;
}

/** WORKSPACE-R1: serialized atomic JSON persistence in `userData/project-groups.json`. */
export class FileProjectGroupsStore implements ProjectGroupsStore {
  private cached: Promise<ProjectGroup[]> | undefined;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly file: string) {}

  async list(): Promise<ProjectGroup[]> {
    const groups = await this.load();
    return structuredClone(groups);
  }

  create(input: CreateProjectGroupInput): Promise<Result<ProjectGroup>> {
    const parsed = validate(createProjectGroupSchema, input);
    if (!parsed.ok) return Promise.resolve(parsed);
    const data = parsed.value;
    return this.mutate(async (current) => {
      if (current.some((g) => g.id === data.id)) {
        return {
          ok: false,
          error: { code: 'ALREADY_EXISTS', taskId: data.id, writeOutcome: 'not_committed', message: '该项目组已存在。' },
        };
      }
      if (current.length >= PROJECT_GROUP_LIMITS.groups) {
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
      const next = [...current, created];
      await this.persist(next);
      return success(structuredClone(created));
    });
  }

  update(input: UpdateProjectGroupInput): Promise<Result<ProjectGroup>> {
    const parsed = validate(updateProjectGroupSchema, input);
    if (!parsed.ok) return Promise.resolve(parsed);
    const data = parsed.value;
    return this.mutate(async (current) => {
      const index = current.findIndex((g) => g.id === data.id);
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
        apiShares: data.apiShares ?? memberApiShares(current[index]!.apiShares ?? [], data.projectIds),
        updatedAt: new Date().toISOString(),
      };
      const next = current.slice();
      next[index] = updated;
      await this.persist(next);
      return success(structuredClone(updated));
    });
  }

  delete(input: DeleteProjectGroupInput): Promise<Result<{ id: string }>> {
    const parsed = validate(deleteProjectGroupSchema, input);
    if (!parsed.ok) return Promise.resolve(parsed);
    const { id } = parsed.value;
    return this.mutate(async (current) => {
      if (!current.some((g) => g.id === id)) {
        return {
          ok: false,
          error: { code: 'NOT_FOUND', taskId: id, writeOutcome: 'not_committed', message: '找不到该项目组。' },
        };
      }
      const next = current.filter((g) => g.id !== id);
      await this.persist(next);
      return success({ id });
    });
  }

  reorder(input: ReorderProjectGroupsInput): Promise<Result<ProjectGroup[]>> {
    const parsed = validate(reorderProjectGroupsSchema, input);
    if (!parsed.ok) return Promise.resolve(parsed);
    const { groupIds } = parsed.value;
    return this.mutate(async (current) => {
      const byId = new Map(current.map((g) => [g.id, g]));
      const ordered: ProjectGroup[] = [];
      const seen = new Set<string>();
      for (const id of groupIds) {
        const found = byId.get(id);
        if (found) {
          ordered.push(found);
          seen.add(id);
        }
      }
      for (const item of current) {
        if (!seen.has(item.id)) ordered.push(item);
      }
      await this.persist(ordered);
      return success(structuredClone(ordered));
    });
  }

  private load(): Promise<ProjectGroup[]> {
    return (this.cached ??= readJsonFile(this.file, projectGroupsFileSchema).then((file) => file?.groups ?? []));
  }

  private async persist(groups: ProjectGroup[]): Promise<void> {
    await writeJsonFile(this.file, { version: 1 as const, groups });
    this.cached = Promise.resolve(groups);
  }

  private mutate<T>(fn: (current: ProjectGroup[]) => Promise<Result<T>>): Promise<Result<T>> {
    const run = this.queue.then(async () => {
      try {
        const current = await this.load();
        return await fn(current);
      } catch (error) {
        console.error('Project groups store write failed:', error);
        return {
          ok: false as const,
          error: { code: 'FILE_OPERATION_FAILED' as const, writeOutcome: 'not_committed' as const, message: '项目组配置未能保存，请稍后再试。' },
        };
      }
    });
    this.queue = run.then(() => undefined, () => undefined);
    return run;
  }
}
