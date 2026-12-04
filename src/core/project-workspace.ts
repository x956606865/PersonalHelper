import type { NavigationPage } from '../contracts/navigation';
import type { Project } from '../contracts/organization';
import { workspaceTabs } from '../contracts/project-groups';
import type {
  HideableWorkspaceTab,
  ProjectGroup,
  WorkspaceTab,
  WorkspaceTarget,
} from '../contracts/project-groups';

export interface ResolvedWorkspace {
  key: string;
  target: WorkspaceTarget;
  kind: 'group' | 'project';
  name: string;
  group?: ProjectGroup;
  projects: Project[];
  primaryProject: Project;
  hiddenTabs: HideableWorkspaceTab[];
}

export interface ProjectScopedEntry<T> {
  projectId: string;
  item: T;
}

/** Stable identifier used for terminal scope isolation and per-workspace UI memory (WORKSPACE-R5, R12). */
export function workspaceScopeKey(target: WorkspaceTarget): string {
  return target.kind === 'group' ? `group:${target.groupId}` : `project:${target.projectId}`;
}

/**
 * WORKSPACE-R3, R6: resolves a WorkspaceTarget against live groups and projects.
 * Archived or missing projects are excluded from the active workspace view; if a group's
 * saved primaryProjectId was archived, the first active member project takes over automatically.
 */
export function resolveWorkspace(
  target: WorkspaceTarget,
  groups: readonly ProjectGroup[],
  projects: readonly Project[],
): ResolvedWorkspace | null {
  const activeById = new Map<string, Project>();
  for (const project of projects) {
    if (project.status === 'active') activeById.set(project.id, project);
  }

  if (target.kind === 'project') {
    const project = activeById.get(target.projectId);
    if (!project) return null;
    return {
      key: workspaceScopeKey(target),
      target,
      kind: 'project',
      name: project.name,
      projects: [project],
      primaryProject: project,
      hiddenTabs: [],
    };
  }

  const group = groups.find((item) => item.id === target.groupId);
  if (!group) return null;
  const members = group.projectIds.flatMap((id) => {
    const project = activeById.get(id);
    return project ? [project] : [];
  });
  if (members.length === 0) return null;
  const primaryProject = activeById.get(group.primaryProjectId) ?? members[0]!;
  return {
    key: workspaceScopeKey(target),
    target,
    kind: 'group',
    name: group.name,
    group,
    projects: members,
    primaryProject,
    hiddenTabs: [...group.hiddenTabs],
  };
}

const optionalTabPage: Partial<Record<WorkspaceTab, NavigationPage>> = {
  backgroundServices: 'services',
  http: 'http',
  database: 'database',
  terminal: 'terminal',
  tables: 'tables',
};

/** WORKSPACE-R4: computes visible left-rail tabs in project perspective. */
export function visibleWorkspaceTabs(
  enabledPages: readonly NavigationPage[],
  hiddenTabs: readonly HideableWorkspaceTab[],
): WorkspaceTab[] {
  const hidden = new Set<string>(hiddenTabs);
  const enabled = new Set<NavigationPage>(enabledPages);
  return workspaceTabs.filter((tab) => {
    if (tab !== 'overview' && hidden.has(tab)) return false;
    const requiredPage = optionalTabPage[tab];
    if (requiredPage && !enabled.has(requiredPage)) return false;
    return true;
  });
}

/** WORKSPACE-R5: preserves current tab if available in the next workspace, otherwise falls back to overview. */
export function resolveActiveWorkspaceTab(
  requested: WorkspaceTab | undefined,
  visibleTabs: readonly WorkspaceTab[],
): WorkspaceTab {
  if (requested && visibleTabs.includes(requested)) return requested;
  return visibleTabs[0] ?? 'overview';
}

/** Merges items from multiple member projects ordered by descending ISO timestamp (`updatedAt` or `createdAt`). */
export function mergeWorkspaceItems<T extends { id: string; updatedAt?: string; createdAt?: string }>(
  buckets: ReadonlyArray<{ projectId: string; entries: readonly T[] }>,
): Array<ProjectScopedEntry<T>> {
  const combined: Array<ProjectScopedEntry<T>> = [];
  for (const bucket of buckets) {
    for (const entry of bucket.entries) {
      combined.push({ projectId: bucket.projectId, item: entry });
    }
  }
  combined.sort((a, b) => {
    const ta = a.item.updatedAt ?? a.item.createdAt ?? '';
    const tb = b.item.updatedAt ?? b.item.createdAt ?? '';
    const cmp = tb.localeCompare(ta);
    return cmp !== 0 ? cmp : a.item.id.localeCompare(b.item.id);
  });
  return combined;
}

/** Filters project-scoped items by an optional subproject id (`null` means all member projects). */
export function filterBySubproject<T>(
  entries: ReadonlyArray<ProjectScopedEntry<T>>,
  subprojectId: string | null,
): Array<ProjectScopedEntry<T>> {
  if (!subprojectId) return [...entries];
  return entries.filter((entry) => entry.projectId === subprojectId);
}
