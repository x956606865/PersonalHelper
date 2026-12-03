import type { KnowledgeImportEntry, KnowledgeImportPreview, KnowledgeImportResult } from './project-knowledge-import';
import type { DocumentCategory } from './project-content';
import type { McpClientSetupInput, McpClientSetupPreview } from './mcp-client-setup';

export const projectAgentServerName = (projectId: string) => 'rei-project-' + projectId.replaceAll('-', '').slice(0, 12);

export interface ProjectAgentConnection {
  id: string;
  name: string;
  database: string;
}

export interface ProjectDatabaseAccess {
  running: boolean;
  credentials: {id:string; name:string; connectionIds:string[]}[];
  otherConnections: ProjectAgentConnection[];
}

export interface ProjectAgentDirectory {
  databaseAccess: ProjectDatabaseAccess;
  connections: ProjectAgentConnection[];
}

export interface SharedApiSource {
  projectId: string;
  name: string;
  folders: string[] | null;
}

export interface ProjectAgentStatus extends ProjectAgentDirectory {
  sharedSources: SharedApiSource[];
  manageApis: boolean;
  enabled: boolean;
}

export interface ProjectAgentOptions {
  manageApis?: boolean;
  includeDatabase: boolean;
  connectionIds?: string[];
}

export interface ProjectAgentPreview {
  savedDatabaseOptions?: ProjectAgentOptions;
  filePath: string;
  before: string;
  after: string;
  exists: boolean;
  hash: string;
}

export interface ProjectAgentClient {
  status(projectId: string): Promise<ProjectAgentStatus>;
  enable(projectId: string): Promise<ProjectAgentStatus>;
  disable(projectId: string): Promise<ProjectAgentStatus>;
  previewImport(projectId: string): Promise<KnowledgeImportPreview>;
  applyImport(projectId: string, entries: KnowledgeImportEntry[]): Promise<KnowledgeImportResult>;
  suggestImport(projectId: string, rows: {path:string; title:string}[]): Promise<{path:string; category:DocumentCategory; module:string}[]>;
  setupClient(projectId: string, input: McpClientSetupInput): Promise<McpClientSetupPreview>;
  copyConfig(projectId: string): Promise<void>;
  preview(projectId: string, options: ProjectAgentOptions): Promise<ProjectAgentPreview>;
  apply(projectId: string, options: ProjectAgentOptions, previewHash: string): Promise<void>;
}
