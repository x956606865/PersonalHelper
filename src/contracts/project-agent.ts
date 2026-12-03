export const projectAgentServerName = (projectId: string) => 'rei-project-' + projectId.replaceAll('-', '').slice(0, 12);

export interface ProjectAgentConnection {
  id: string;
  name: string;
}

export interface ProjectAgentStatus {
  enabled: boolean;
  connections: ProjectAgentConnection[];
}

export interface ProjectAgentOptions {
  includeDatabase: boolean;
  connectionId?: string;
}

export interface ProjectAgentPreview {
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
