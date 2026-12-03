import type { Result } from './result';

export const navigationPages = ['today', 'dashboard', 'calendar', 'todo', 'projects', 'tables', 'pinboard', 'tools', 'terminal', 'database', 'http', 'rss', 'services'] as const;
export type NavigationPage = typeof navigationPages[number];
export const defaultNavigation: NavigationPage[] = ['today', 'calendar', 'pinboard'];

export interface NavigationClient {
  get(): Promise<Result<NavigationPage[]>>;
  set(page: NavigationPage, enabled: boolean): Promise<Result<NavigationPage[]>>;
  subscribe(listener: () => void): () => void;
}
