import type {
  CreateProjectGroupInput,
  DeleteProjectGroupInput,
  ReorderProjectGroupsInput,
  UpdateProjectGroupInput,
} from '../contracts/project-groups';
import { PROJECT_GROUPS_CHANGED_CHANNEL, validateProjectGroupsInput } from '../contracts/project-groups-wire';
import type { ProjectGroupsOperation, ProjectGroupsValue } from '../contracts/project-groups-wire';
import { success } from '../contracts/result';
import type { Result } from '../contracts/result';
import type { ProjectGroupsStore } from './project-groups-store';

export interface ProjectGroupsHostPorts {
  store: ProjectGroupsStore;
  broadcast(channel: string, payload: unknown): void;
}

export class ProjectGroupsHost {
  constructor(private readonly ports: ProjectGroupsHostPorts) {}

  async request(operation: ProjectGroupsOperation, input: unknown): Promise<Result<ProjectGroupsValue>> {
    const validated = validateProjectGroupsInput(operation, input);
    if (!validated.ok) return validated;
    switch (operation) {
      case 'projectGroups.list':
        return success(await this.ports.store.list());
      case 'projectGroups.create': {
        const result = await this.ports.store.create(validated.value as CreateProjectGroupInput);
        if (result.ok) await this.notifyChanged();
        return result;
      }
      case 'projectGroups.update': {
        const result = await this.ports.store.update(validated.value as UpdateProjectGroupInput);
        if (result.ok) await this.notifyChanged();
        return result;
      }
      case 'projectGroups.delete': {
        const result = await this.ports.store.delete(validated.value as DeleteProjectGroupInput);
        if (result.ok) await this.notifyChanged();
        return result;
      }
      case 'projectGroups.reorder': {
        const result = await this.ports.store.reorder(validated.value as ReorderProjectGroupsInput);
        if (result.ok) this.ports.broadcast(PROJECT_GROUPS_CHANGED_CHANNEL, result.value);
        return result;
      }
    }
  }

  private async notifyChanged(): Promise<void> {
    const groups = await this.ports.store.list();
    this.ports.broadcast(PROJECT_GROUPS_CHANGED_CHANNEL, groups);
  }
}
