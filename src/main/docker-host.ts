import { execFile } from 'node:child_process';
import { success } from '../contracts/result';
import type { Result } from '../contracts/result';
import type { DockerContainer, DockerSnapshot } from '../contracts/docker';
import { validateDockerInput } from '../contracts/docker-wire';
import type { DockerOperation } from '../contracts/docker-wire';

export type DockerExec = (args: string[], options: { env: NodeJS.ProcessEnv; timeoutMs: number }) =>
  Promise<{ code: number | 'missing'; stdout: string; stderr: string }>;

/** No shell: fixed arguments go straight to the `docker` found on the login PATH. */
const runDocker: DockerExec = (args, { env, timeoutMs }) => new Promise(resolve => {
  execFile('docker', args, { env, timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' }, (error, stdout, stderr) => {
    if (!error) { resolve({ code: 0, stdout, stderr }); return; }
    const failure = error as NodeJS.ErrnoException;
    resolve({ code: failure.code === 'ENOENT' ? 'missing' : typeof failure.code === 'number' ? failure.code : 1, stdout: stdout ?? '', stderr: stderr || failure.message });
  });
});

const LIST_TIMEOUT_MS = 10_000, ACTION_TIMEOUT_MS = 60_000;
/** Several cards polling at once share one `docker ps`. */
const LIST_REUSE_MS = 2000;

const text = (value: unknown) => typeof value === 'string' ? value : '';
/** `Labels` is one `key=value,key=value` string; values may themselves hold commas, so look the key up instead of splitting pairs. */
function label(labels: string, key: string): string | null {
  const entry = labels.split(',').find(part => part.startsWith(`${key}=`));
  return entry ? entry.slice(key.length + 1) || null : null;
}

/** One JSON object per line from `docker ps -a --format json` (docker/cli container_ls reference). Unreadable lines are skipped. */
export function parseDockerPs(stdout: string): DockerContainer[] {
  const containers: DockerContainer[] = [];
  for (const line of stdout.split('\n')) {
    if (!line.trim()) continue;
    let row: Record<string, unknown>;
    try { row = JSON.parse(line) as Record<string, unknown>; } catch { continue; }
    const id = text(row.ID), name = text(row.Names).split(',')[0] ?? '';
    if (!/^[a-f0-9]{12,64}$/.test(id) || !name) continue;
    const health = text(row.HealthStatus), labels = text(row.Labels);
    containers.push({ id, name, image: text(row.Image), state: text(row.State), status: text(row.Status),
      health: health === 'healthy' || health === 'unhealthy' || health === 'starting' ? health : null, ports: text(row.Ports),
      composeProject: label(labels, 'com.docker.compose.project'), composeService: label(labels, 'com.docker.compose.service') });
  }
  return containers.sort((a, b) => a.name.localeCompare(b.name));
}

/** DASH-R8: lists local containers and starts, stops or restarts one. Nothing here removes or creates anything. */
export class DockerHost {
  private recent: { at: number; snapshot: Promise<DockerSnapshot> } | undefined;

  constructor(private readonly ports: { environment(): Promise<NodeJS.ProcessEnv>; exec?: DockerExec; now?: () => number }) {}

  async request(operation: DockerOperation, input: unknown): Promise<Result<DockerSnapshot>> {
    const validated = validateDockerInput(operation, input); if (!validated.ok) return validated as Result<never>;
    if (operation === 'docker.list') return success(await this.list());
    const { containerId } = validated.value as { containerId: string };
    const done = await this.run([operation.slice('docker.'.length), containerId], ACTION_TIMEOUT_MS);
    this.recent = undefined;
    if (done.code !== 0) return { ok: false, error: { code: 'FILE_OPERATION_FAILED', writeOutcome: 'not_committed',
      message: done.code === 'missing' ? '没有找到 docker 命令。' : `Docker 没有完成这个操作：${firstLine(done.stderr)}` } };
    return success(await this.list());
  }

  private list(): Promise<DockerSnapshot> {
    const now = (this.ports.now ?? Date.now)();
    if (this.recent && now - this.recent.at < LIST_REUSE_MS) return this.recent.snapshot;
    const snapshot = this.run(['ps', '-a', '--format', 'json'], LIST_TIMEOUT_MS).then((done): DockerSnapshot =>
      done.code === 'missing' ? { state: 'not_installed' }
        : done.code !== 0 ? { state: 'unavailable', message: firstLine(done.stderr) }
          : { state: 'ready', containers: parseDockerPs(done.stdout) });
    this.recent = { at: now, snapshot };
    return snapshot;
  }

  private async run(args: string[], timeoutMs: number) {
    return (this.ports.exec ?? runDocker)(args, { env: await this.ports.environment(), timeoutMs });
  }
}

const firstLine = (output: string) => output.trim().split('\n')[0]?.slice(0, 300) || '没有返回说明。';
