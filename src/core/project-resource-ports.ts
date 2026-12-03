import type Database from 'better-sqlite3';
import type { Result } from '../contracts/result';
import type { Project, ProjectChangedEvent, TaskListChangedEvent } from '../contracts/organization';
import type { Task, TaskChangedEvent } from '../contracts/tasks';
import type { DocumentChangedEvent, ContentOwner, ProjectContent, ProjectNote, ProjectDocument,
  ProjectDocumentPage, DocumentVersion, DocumentVersionPage } from '../contracts/project-content';
import type { MilestoneChangedEvent } from '../contracts/milestones';
import type { Attachment } from '../contracts/task-notes';
import type { CalendarEventChangedEvent } from '../contracts/calendar-events';
import type { HolidayChangedEvent } from '../contracts/holidays';
import type { TodayOrderingChangedEvent } from '../contracts/today-ordering';
import type { EnvChanged } from '../contracts/env';
import type { ServicesChanged } from '../contracts/services';
import type { ReleasesChanged } from '../contracts/releases';
import type { GitChanged } from '../contracts/git';

export type CoreChangeEvent = TaskChangedEvent | ProjectChangedEvent | TaskListChangedEvent | DocumentChangedEvent | MilestoneChangedEvent | CalendarEventChangedEvent | HolidayChangedEvent | TodayOrderingChangedEvent | EnvChanged | ServicesChanged | ReleasesChanged | GitChanged;
export interface ResourcePorts {
  db: Database.Database;
  now(): string;
  findProject(id: string, revision?: number): Result<Project>;
  findTask(id: string, revision?: number): Result<Task>;
  read<T>(work: () => Result<T>): Result<T>;
  transaction<T>(work: (markWrite: () => void, events: CoreChangeEvent[]) => Result<T>): Result<T>;
}


export interface ProjectContentStorePort {
  getNote(input: unknown): Result<ProjectNote>;
  saveNote(input: unknown): Result<ProjectNote>;
  createDocument(input: unknown): Result<ProjectDocument>;
  listDocumentVersions(input: unknown): Result<DocumentVersionPage>;
  getDocumentVersion(input: unknown): Result<DocumentVersion>;
  restoreDocumentVersion(input: unknown): Result<ProjectDocument>;
  getDocument(input: unknown): Result<ProjectDocument>;
  listDocuments(input: unknown): Result<ProjectDocumentPage>;
  updateDocument(input: unknown): Result<ProjectDocument>;
  deleteDocument(input: unknown): Result<{ id: string; projectId: string }>;
  get(owner: ContentOwner): Result<ProjectContent>;
  checkImport(owner: ContentOwner, revision: number, attachmentId: string): Result<ProjectContent>;
  stage(owner: ContentOwner, revision: number, candidate: Attachment): Result<Attachment>;
  publish(owner: ContentOwner, revision: number, attachmentId: string, source?: 'mcp' | 'workbench'): Result<ProjectContent>;
  resolve(input: unknown): Result<Attachment>;
}
