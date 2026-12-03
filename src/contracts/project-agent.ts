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

export interface ProjectAgentStatus extends ProjectAgentDirectory {
  enabled: boolean;
}

export interface ProjectAgentOptions {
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
  copyConfig(projectId: string): Promise<void>;
  preview(projectId: string, options: ProjectAgentOptions): Promise<ProjectAgentPreview>;
  apply(projectId: string, options: ProjectAgentOptions, previewHash: string): Promise<void>;
}
