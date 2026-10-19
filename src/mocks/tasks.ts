import { createMockWorkspaceClient } from './workspace';
import type { MockWorkspaceOptions } from './workspace';
import type { TasksClient } from '../contracts/tasks';

export type MockTasksOptions = MockWorkspaceOptions;

/** Standalone task convenience entry; use createMockWorkspaceClient for shared project/list state. */
export function createMockTasksClient(options: MockTasksOptions = {}): TasksClient {
  return createMockWorkspaceClient(options).tasks;
}
