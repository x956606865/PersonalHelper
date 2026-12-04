import { workspaceTabs, workspaceTargetSchema } from '../../contracts/project-groups';
import type { HideableWorkspaceTab, WorkspaceTab, WorkspaceTarget } from '../../contracts/project-groups';
import type { IconName } from '../components/icon';

export type PerspectiveMode = 'feature' | 'workspace';

export interface WorkspaceTabMeta {
  label: string;
  icon: IconName;
  shortcut?: string;
}

export const WORKSPACE_TAB_META: Record<WorkspaceTab, WorkspaceTabMeta> = {
  overview: { label: '概览', icon: 'logo', shortcut: '1' },
  tasks: { label: '任务', icon: 'listChecks', shortcut: '2' },
  git: { label: 'Git', icon: 'branch', shortcut: '3' },
  services: { label: '服务', icon: 'server', shortcut: '4' },
  backgroundServices: { label: '后台服务', icon: 'activity' },
  env: { label: 'env', icon: 'key', shortcut: '5' },
  http: { label: '接口', icon: 'link', shortcut: '6' },
  database: { label: '数据库', icon: 'database', shortcut: '7' },
  terminal: { label: '终端', icon: 'terminal', shortcut: '8' },
  docs: { label: '文档', icon: 'book', shortcut: '9' },
  tables: { label: '表格', icon: 'table' },
};

export const HIDEABLE_TAB_OPTIONS: Array<{ tab: HideableWorkspaceTab; label: string }> = [
  { tab: 'tasks', label: '任务' },
  { tab: 'git', label: 'Git' },
  { tab: 'services', label: '服务' },
  { tab: 'backgroundServices', label: '后台服务' },
  { tab: 'env', label: 'env' },
  { tab: 'http', label: '接口' },
  { tab: 'database', label: '数据库' },
  { tab: 'terminal', label: '终端' },
  { tab: 'docs', label: '文档' },
  { tab: 'tables', label: '表格' },
];

const PERSPECTIVE_STORAGE_KEY = 'reipanel.perspective.mode';
const TARGET_STORAGE_KEY = 'reipanel.perspective.target';
const TAB_STORAGE_PREFIX = 'reipanel.perspective.tab.';

export function readSavedPerspective(): PerspectiveMode {
  try {
    return localStorage.getItem(PERSPECTIVE_STORAGE_KEY) === 'workspace' ? 'workspace' : 'feature';
  } catch {
    return 'feature';
  }
}

export function writeSavedPerspective(mode: PerspectiveMode): void {
  try {
    localStorage.setItem(PERSPECTIVE_STORAGE_KEY, mode);
  } catch {
    /* per-viewer convenience only */
  }
}

export function readSavedWorkspaceTarget(): WorkspaceTarget | null {
  try {
    const raw = localStorage.getItem(TARGET_STORAGE_KEY);
    if (!raw) return null;
    const parsed = workspaceTargetSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function writeSavedWorkspaceTarget(target: WorkspaceTarget): void {
  try {
    localStorage.setItem(TARGET_STORAGE_KEY, JSON.stringify(target));
  } catch {
    /* per-viewer convenience only */
  }
}

export function readSavedWorkspaceTab(scopeKey: string): WorkspaceTab | undefined {
  try {
    const raw = localStorage.getItem(TAB_STORAGE_PREFIX + scopeKey);
    return raw && (workspaceTabs as readonly string[]).includes(raw) ? (raw as WorkspaceTab) : undefined;
  } catch {
    return undefined;
  }
}

export function writeSavedWorkspaceTab(scopeKey: string, tab: WorkspaceTab): void {
  try {
    localStorage.setItem(TAB_STORAGE_PREFIX + scopeKey, tab);
  } catch {
    /* per-viewer convenience only */
  }
}
