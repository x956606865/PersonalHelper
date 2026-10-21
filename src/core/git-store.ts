import { success, validate } from '../contracts/result';
import type { Result, TaskError } from '../contracts/result';
import { gitRepositoryRefSchema, gitRepositorySchema, listGitRepositoriesSchema, renameGitRepositorySchema,
  unregisterGitRepositorySchema } from '../contracts/git';
import type { GitRepository } from '../contracts/git';
import { registerGitRootSchema } from '../contracts/git-wire';
import type { ResourcePorts } from './project-resource-ports';

interface RepositoryRow { id: string; project_id: string; name: string; root: string; revision: number }
const reject = <T>(error: TaskError): Result<T> => ({ ok: false, error });
const toRepository = (row: RepositoryRow): GitRepository =>
  gitRepositorySchema.parse({ id: row.id, projectId: row.project_id, name: row.name, root: row.root, revision: row.revision });
const notFound = <T>(repositoryId: string): Result<T> =>
  reject({ code: 'GIT_REPOSITORY_NOT_FOUND', writeOutcome: 'not_committed', repositoryId, message: '仓库登记不存在。' });

/** GIT-R1: registrations only. Branches, status and history are read from git each time, never stored. */
export class GitStore {
  constructor(private readonly ports: ResourcePorts) {}

  private find(id: string, expectedRevision?: number): Result<GitRepository> {
    const row = this.ports.db.prepare('SELECT * FROM git_repositories WHERE id = ?').get(id) as RepositoryRow | undefined;
    if (!row) return notFound(id);
    if (expectedRevision !== undefined && row.revision !== expectedRevision) return reject({ code: 'GIT_REPOSITORY_CONFLICT',
      writeOutcome: 'not_committed', repositoryId: id, expectedRevision, currentRevision: row.revision, message: '仓库登记已发生变化，请重新读取。' });
    return success(toRepository(row));
  }

  list(input: unknown): Result<GitRepository[]> {
    const parsed = validate(listGitRepositoriesSchema, input); if (!parsed.ok) return parsed;
    return this.ports.read(() => {
      const project = this.ports.findProject(parsed.value.projectId); if (!project.ok) return project;
      return success((this.ports.db.prepare('SELECT * FROM git_repositories WHERE project_id = ? ORDER BY name, id')
        .all(parsed.value.projectId) as RepositoryRow[]).map(toRepository));
    });
  }

  get(input: unknown): Result<GitRepository> {
    const parsed = validate(gitRepositoryRefSchema, input); if (!parsed.ok) return parsed;
    return this.ports.read(() => this.find(parsed.value.repositoryId));
  }

  /** The same repository can belong to one project only; registering it again names the existing registration. */
  registerRoot(input: unknown): Result<GitRepository> {
    const parsed = validate(registerGitRootSchema, input); if (!parsed.ok) return parsed;
    const { id, projectId, root } = parsed.value;
    return this.ports.transaction((markWrite, events) => {
      const existing = this.ports.db.prepare('SELECT id FROM git_repositories WHERE root = ? OR id = ?').get(root, id) as { id: string } | undefined;
      if (existing) return reject({ code: 'GIT_REPOSITORY_EXISTS', writeOutcome: 'not_committed', repositoryId: existing.id,
        message: '该仓库已经登记过。' });
      const project = this.ports.findProject(projectId); if (!project.ok) return project;
      const name = parsed.value.name ?? root.split('/').filter(Boolean).at(-1)!.slice(0, 80);
      markWrite();
      this.ports.db.prepare('INSERT INTO git_repositories (id, project_id, name, root, revision) VALUES (?, ?, ?, ?, 1)').run(id, projectId, name, root);
      events.push({ type: 'git.changed', projectId, repositoryId: id, reason: 'registered' });
      return this.find(id);
    });
  }

  rename(input: unknown): Result<GitRepository> {
    const parsed = validate(renameGitRepositorySchema, input); if (!parsed.ok) return parsed;
    const { id, expectedRevision, name } = parsed.value;
    return this.ports.transaction((markWrite, events) => {
      const found = this.find(id, expectedRevision); if (!found.ok) return found;
      if (found.value.name === name) return found;
      markWrite();
      this.ports.db.prepare('UPDATE git_repositories SET name = ?, revision = revision + 1 WHERE id = ?').run(name, id);
      events.push({ type: 'git.changed', projectId: found.value.projectId, repositoryId: id, reason: 'renamed' });
      return this.find(id);
    });
  }

  /** Removes the registration only; the repository on disk is never touched. */
  unregister(input: unknown): Result<{ id: string; projectId: string }> {
    const parsed = validate(unregisterGitRepositorySchema, input); if (!parsed.ok) return parsed;
    const { id, expectedRevision } = parsed.value;
    return this.ports.transaction((markWrite, events) => {
      const found = this.find(id, expectedRevision); if (!found.ok) return found;
      markWrite();
      this.ports.db.prepare('DELETE FROM git_repositories WHERE id = ?').run(id);
      events.push({ type: 'git.changed', projectId: found.value.projectId, repositoryId: id, reason: 'unregistered' });
      return success({ id, projectId: found.value.projectId });
    });
  }
}
