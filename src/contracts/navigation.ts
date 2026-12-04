import type { WorkspaceTab } from './project-groups';
import type { Result } from './result';

export const navigationPages = ['today', 'dashboard', 'calendar', 'todo', 'projects', 'tables', 'pinboard', 'tools', 'services', 'rss', 'http', 'database', 'terminal'] as const;
export type NavigationPage = typeof navigationPages[number];
export const defaultNavigation: NavigationPage[] = ['today', 'calendar', 'pinboard'];

export interface NavigationLayout {
  workspace: { order: WorkspaceTab[]; folded: WorkspaceTab[] };
  enabled: NavigationPage[];
  order: NavigationPage[];
  folded: NavigationPage[];
}
export type NavigationChange =
  | { kind: 'workspaceFold'; page: WorkspaceTab; folded: boolean }
  | { kind: 'workspaceMove'; page: WorkspaceTab; target: WorkspaceTab; position: 'before' | 'after' }
  | { kind: 'enable'; page: NavigationPage; enabled: boolean }
  | { kind: 'fold'; page: NavigationPage; folded: boolean }
  | { kind: 'move'; page: NavigationPage; target: NavigationPage; position: 'before' | 'after' };

export interface NavigationClient {
  getLayout(): Promise<Result<NavigationLayout>>;
  configure(change: NavigationChange): Promise<Result<NavigationLayout>>;
  get(): Promise<Result<NavigationPage[]>>;
  set(page: NavigationPage, enabled: boolean): Promise<Result<NavigationPage[]>>;
  subscribe(listener: () => void): () => void;
}
