import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readdir, unlink } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { escapeIdentifier, escapeLiteral } from 'pg';
import type { DatabaseProfile } from '../contracts/database';
import type { DatabaseSandboxRecord, DatabaseSandboxView, SandboxAction, SandboxReply, SandboxRuntimeState } from '../contracts/database-sandbox';
import type { DriftResolution, SliceManifestV1, SlicePlanView } from '../contracts/database-slice';
import { databaseSandboxRecord } from '../contracts/database-sandbox';
import { parseDockerPs } from './docker-host';
import { readJsonFile, writeJsonFile } from './json-file';
import { startSandboxDumpProxy, type ProxyUpstream } from './database-sandbox-proxy';

export interface SandboxDockerExecResult {
  code: number | 'missing';
  stdout: string;
  stderr: string;
}

export type SandboxDockerExec = (
  args: string[],
  options: {
    env: NodeJS.ProcessEnv;
    timeoutMs: number;
    stdin?: string;
    onProgress?: (info: { stdoutBytes: number; lastLine?: string }) => void;
  },
) => Promise<SandboxDockerExecResult>;

const defaultDockerExec: SandboxDockerExec = (args, { env, timeoutMs, stdin, onProgress }) => new Promise(resolve => {
  const child = spawn('docker', args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
  const stdoutChunks: Buffer[] = [];
  const stderrChunks: Buffer[] = [];
  let stdoutBytes = 0;
  let stderrBytes = 0;
  let lastProgressAt = 0;
  let lastStderrLine: string | undefined;
  const maxStdout = 32 * 1024 * 1024;
  const maxStderr = 4 * 1024 * 1024;
  let settled = false;

  const emitProgress = (force = false) => {
    if (!onProgress) return;
    const now = Date.now();
    if (!force && now - lastProgressAt < 500) return;
    lastProgressAt = now;
    onProgress({ stdoutBytes, lastLine: lastStderrLine });
  };

  const finish = (result: SandboxDockerExecResult) => {
    if (settled) return;
    settled = true;
    clearTimeout(timer);
    resolve(result);
  };

  const timer = setTimeout(() => {
    child.kill('SIGKILL');
    finish({ code: 1, stdout: Buffer.concat(stdoutChunks).toString('utf8'), stderr: 'Docker 命令执行超时。' });
  }, timeoutMs);

  child.stdout.on('data', (chunk: Buffer) => {
    if (stdoutBytes < maxStdout) {
      stdoutChunks.push(chunk);
      stdoutBytes += chunk.length;
    }
    emitProgress();
  });
  child.stderr.on('data', (chunk: Buffer) => {
    if (stderrBytes < maxStderr) {
      stderrChunks.push(chunk);
      stderrBytes += chunk.length;
    }
    const text = chunk.toString('utf8');
    const lines = text.split(/[\r\n]+/).map(l => l.trim()).filter(Boolean);
    if (lines.length) {
      lastStderrLine = lines[lines.length - 1]!.slice(0, 140);
      emitProgress();
    }
  });
  child.on('error', err => {
    const code = (err as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 1;
    finish({ code, stdout: Buffer.concat(stdoutChunks).toString('utf8'), stderr: err.message });
  });
  child.on('close', code => {
    finish({
      code: typeof code === 'number' ? code : 1,
      stdout: Buffer.concat(stdoutChunks).toString('utf8'),
      stderr: Buffer.concat(stderrChunks).toString('utf8'),
    });
  });

  if (stdin !== undefined) {
    child.stdin.end(stdin, 'utf8');
  } else {
    child.stdin.end();
  }
});

export interface SandboxSourceAccess {
  loadProfile(profileId: string): Promise<DatabaseProfile | undefined>;
  inspectSourceVersion(owner: number, profileId: string): Promise<{ pgMajor: number; database: string }>;
  openSourceTunnel(owner: number, profileId: string): Promise<{
    upstream: ProxyUpstream;
    user: string;
    database: string;
    password: string;
    sslMode: string;
    close(): void;
  }>;
  saveManagedProfile(profile: DatabaseProfile, password: string): Promise<void>;
  deleteManagedProfile(profileId: string): Promise<void>;
}

const DEFAULT_BASE_PORT = 54330;
const READY_TIMEOUT_MS = 60_000;
const DOCKER_LIST_TIMEOUT_MS = 10_000;
const DOCKER_ACTION_TIMEOUT_MS = 120_000;
const DOCKER_PULL_TIMEOUT_MS = 15 * 60_000;
const DOCKER_DUMP_TIMEOUT_MS = 10 * 60_000;

function firstLine(text: string): string {
  return text.trim().split('\n')[0]?.slice(0, 300) || '没有返回详细错误。';
}

function maintenanceDb(targetDb: string): string {
  return targetDb === 'postgres' ? 'template1' : 'postgres';
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function buildConnectionUrl(record: DatabaseSandboxRecord): string {
  const user = encodeURIComponent(record.user);
  const password = encodeURIComponent(record.password);
  const db = encodeURIComponent(record.database);
  return `postgresql://${user}:${password}@127.0.0.1:${record.port}/${db}`;
}

export function sslModeFromProfile(tls: DatabaseProfile['tls']): string {
  if (tls === false) return 'disable';
  if (tls === true) return 'verify-full';
  return tls;
}

export function parsePgMajorVersion(versionNum: string | number): number {
  const parsed = Number(versionNum);
  if (!Number.isFinite(parsed) || parsed < 90000) return 16;
  const major = Math.floor(parsed / 10000);
  return Math.min(99, Math.max(9, major));
}

function isPortAvailable(port: number): Promise<boolean> {
  return new Promise(resolve => {
    const server = createServer();
    server.once('error', () => resolve(false));
    server.once('listening', () => server.close(() => resolve(true)));
    server.listen(port, '127.0.0.1');
  });
}

async function allocateLocalPort(usedPorts: Set<number>, requested?: number): Promise<number> {
  if (requested !== undefined) {
    if (usedPorts.has(requested) || !(await isPortAvailable(requested))) {
      throw new Error(`端口 ${requested} 已被占用，请更换其他端口。`);
    }
    return requested;
  }
  for (let port = DEFAULT_BASE_PORT; port < DEFAULT_BASE_PORT + 200; port++) {
    if (!usedPorts.has(port) && await isPortAvailable(port)) return port;
  }
  throw new Error('未能找到可用的本机回环端口（54330–54529），请手动指定端口。');
}

function extractPsqlWarnings(stderr: string): string[] {
  const lines = stderr.split('\n').map(l => l.trim()).filter(Boolean);
  const warnings: string[] = [];
  for (const line of lines) {
    if (/^(ERROR|WARNING):/i.test(line) || /could not open extension control file/i.test(line)) {
      if (!warnings.includes(line)) warnings.push(line.slice(0, 900));
      if (warnings.length >= 30) break;
    }
  }
  return warnings;
}

export class DatabaseSandboxManager {
  private directory: string;
  private environment: () => Promise<NodeJS.ProcessEnv>;
  private exec: SandboxDockerExec;
  private hostGateway: string;

  constructor(
    root: string,
    private readonly source: SandboxSourceAccess,
    options?: {
      environment?: () => Promise<NodeJS.ProcessEnv>;
      exec?: SandboxDockerExec;
      hostGateway?: string;
    },
  ) {
    this.directory = join(root, 'database-sandboxes');
    this.environment = options?.environment ?? (() => Promise.resolve({ ...process.env }));
    this.exec = options?.exec ?? defaultDockerExec;
    this.hostGateway = options?.hostGateway ?? 'host.docker.internal';
  }

  setEnvironment(environment: () => Promise<NodeJS.ProcessEnv>) {
    this.environment = environment;
  }

  async getLocalPassword(sandboxId: string): Promise<string | undefined> {
    const record = await this.loadRecord(sandboxId);
    return record?.password;
  }

  async ensureSandboxReady(
    owner: number,
    manifest: SliceManifestV1,
    driftResolution?: DriftResolution,
    onStage?: (stage: string) => void,
  ): Promise<DatabaseSandboxView> {
    let sandboxId = manifest.targetSandboxId;
    if (manifest.mode === 'bootstrap' && !sandboxId) {
      // Reuse an existing managed sandbox with the same source and name (e.g. after a failed earlier bootstrap)
      // instead of spawning duplicate same-named containers and connections.
      const sourceProfile = await this.source.loadProfile(manifest.sourceConnectionId);
      const desiredName = manifest.sandboxOptions?.name ?? (sourceProfile ? `${sourceProfile.name} · 本地 DB` : undefined);
      if (desiredName) {
        const current = await this.list();
        const existingSame = current.sandboxes.find(
          s => s.sourceProfileId === manifest.sourceConnectionId
            && s.name === desiredName
            && s.runtimeState !== 'missing',
        );
        if (existingSame) sandboxId = existingSame.id;
      }
    }

    if (manifest.mode === 'bootstrap' && !sandboxId) {
      const reply = await this.request(owner, {
        action: 'create',
        sourceProfileId: manifest.sourceConnectionId,
        name: manifest.sandboxOptions?.name,
        image: manifest.sandboxOptions?.image,
        port: manifest.sandboxOptions?.port,
        cloneSchema: true,
      }, onStage);
      if (reply.kind !== 'sandboxes' || !reply.created) {
        throw new Error('创建本地 Docker PG 环境失败。');
      }
      if (reply.schemaCloneSummary?.error) {
        throw new Error(reply.schemaCloneSummary.error);
      }
      return reply.created;
    }

    if (!sandboxId) throw new Error('未指定目标本地 DB 库。');
    const current = await this.list();
    if (current.kind !== 'sandboxes') throw new Error('无法读取本地 DB 库列表。');
    const target = current.sandboxes.find(s => s.id === sandboxId);
    if (!target) throw new Error('目标本地 DB 库不存在。');

    if (target.runtimeState === 'stopped') {
      onStage?.(`正在启动本地容器 ${target.containerName}…`);
      await this.request(owner, { action: 'start', id: sandboxId }, onStage);
    } else if (target.runtimeState !== 'running') {
      throw new Error(`本地 DB 库「${target.name}」当前不可用（${target.runtimeState}），请先检查 Docker 状态。`);
    }

    if (driftResolution === 'rebuild' || manifest.mode === 'bootstrap') {
      const cloned = await this.request(owner, { action: 'cloneSchema', id: sandboxId }, onStage);
      if (cloned.kind === 'sandboxes' && cloned.schemaCloneSummary?.error) {
        throw new Error(cloned.schemaCloneSummary.error);
      }
    }

    const refreshed = await this.list();
    if (refreshed.kind !== 'sandboxes') throw new Error('无法刷新本地 DB 库状态。');
    const ready = refreshed.sandboxes.find(s => s.id === sandboxId);
    if (!ready) throw new Error('目标本地 DB 库不存在。');
    return ready;
  }

  private file(id: string) {
    return join(this.directory, `${id}.json`);
  }

  private async loadAllRecords(): Promise<DatabaseSandboxRecord[]> {
    let names: string[];
    try {
      names = await readdir(this.directory);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    const items = await Promise.all(
      names
        .filter(n => n.endsWith('.json') && !n.endsWith('.slices.json') && n !== 'plans.json')
        .map(n => readJsonFile(join(this.directory, n), databaseSandboxRecord)),
    );
    return items.filter((item): item is DatabaseSandboxRecord => !!item).sort((a, b) => b.createdAt - a.createdAt);
  }

  private async loadRecord(id: string): Promise<DatabaseSandboxRecord | undefined> {
    return readJsonFile(this.file(id), databaseSandboxRecord);
  }

  private async saveRecord(record: DatabaseSandboxRecord): Promise<void> {
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    await writeJsonFile(this.file(record.id), record);
  }

  private async runDocker(
    args: string[],
    timeoutMs: number,
    stdin?: string,
    onProgress?: (info: { stdoutBytes: number; lastLine?: string }) => void,
  ): Promise<SandboxDockerExecResult> {
    return this.exec(args, { env: await this.environment(), timeoutMs, stdin, onProgress });
  }

  private async inspectDockerContainers(): Promise<{
    dockerState: 'ready' | 'not_installed' | 'unavailable';
    dockerMessage?: string;
    containers: Map<string, string>;
  }> {
    const done = await this.runDocker(
      ['ps', '-a', '--filter', 'label=reipanel.managed=true', '--format', 'json'],
      DOCKER_LIST_TIMEOUT_MS,
    );
    if (done.code === 'missing') {
      return { dockerState: 'not_installed', dockerMessage: '未找到 docker 命令，请先安装 Docker Desktop / OrbStack / Colima。', containers: new Map() };
    }
    if (done.code !== 0) {
      return { dockerState: 'unavailable', dockerMessage: `Docker 不可用：${firstLine(done.stderr)}`, containers: new Map() };
    }
    const map = new Map<string, string>();
    for (const container of parseDockerPs(done.stdout)) {
      map.set(container.name, container.state);
    }
    return { dockerState: 'ready', containers: map };
  }

  private toView(
    record: DatabaseSandboxRecord,
    dockerState: 'ready' | 'not_installed' | 'unavailable',
    containers: Map<string, string>,
    dockerMessage?: string,
  ): DatabaseSandboxView {
    let runtimeState: SandboxRuntimeState;
    if (dockerState === 'not_installed') runtimeState = 'docker_not_installed';
    else if (dockerState === 'unavailable') runtimeState = 'docker_unavailable';
    else {
      const state = containers.get(record.containerName);
      runtimeState = state === 'running' ? 'running' : state ? 'stopped' : 'missing';
    }
    return {
      id: record.id,
      name: record.name,
      sourceProfileId: record.sourceProfileId,
      sourceName: record.sourceName,
      projectId: record.projectId,
      registeredProfileId: record.registeredProfileId,
      containerName: record.containerName,
      volumeName: record.volumeName,
      image: record.image,
      pgMajor: record.pgMajor,
      port: record.port,
      database: record.database,
      user: record.user,
      connectionUrl: buildConnectionUrl(record),
      createdAt: record.createdAt,
      lastSchemaSyncAt: record.lastSchemaSyncAt,
      lastSchemaError: record.lastSchemaError,
      schemaWarnings: record.schemaWarnings,
      snapshots: record.snapshots ?? [],
      runtimeState,
      dockerMessage: dockerState === 'ready' ? undefined : dockerMessage,
    };
  }

  async list(plans?: SlicePlanView[]): Promise<Extract<SandboxReply, { kind: 'sandboxes' }>> {
    const [records, docker] = await Promise.all([this.loadAllRecords(), this.inspectDockerContainers()]);
    return {
      kind: 'sandboxes',
      dockerState: docker.dockerState,
      dockerMessage: docker.dockerMessage,
      sandboxes: records.map(r => this.toView(r, docker.dockerState, docker.containers, docker.dockerMessage)),
      ...(plans ? { plans } : {}),
    };
  }

  private async waitUntilReady(record: DatabaseSandboxRecord): Promise<void> {
    const deadline = Date.now() + READY_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const ready = await this.runDocker(
        ['exec', record.containerName, 'pg_isready', '-U', record.user, '-d', record.database],
        5_000,
      );
      if (ready.code === 0) return;
      const inspect = await this.runDocker(['inspect', '-f', '{{.State.Running}}', record.containerName], 5_000);
      if (inspect.code === 0 && inspect.stdout.trim() === 'false') {
        const logs = await this.runDocker(['logs', '--tail', '25', record.containerName], 5_000);
        throw new Error(`本地 PostgreSQL 容器启动后意外退出：${firstLine(logs.stderr || logs.stdout)}`);
      }
      await delay(500);
    }
    throw new Error(`等待本地 PostgreSQL 容器 ${record.containerName} 就绪超时。`);
  }

  private async ensureImageAvailable(image: string, onStage?: (stage: string) => void): Promise<void> {
    const inspect = await this.runDocker(['image', 'inspect', image], DOCKER_LIST_TIMEOUT_MS);
    if (inspect.code === 0) return;
    onStage?.(`本地未找到镜像 ${image}，正在拉取（首次下载可能耗时数分钟）…`);
    const pulled = await this.runDocker(['pull', image], DOCKER_PULL_TIMEOUT_MS, undefined, info => {
      if (info.lastLine) onStage?.(`正在拉取镜像 ${image}：${info.lastLine}`);
    });
    if (pulled.code !== 0) {
      throw new Error(`拉取 Docker 镜像 ${image} 失败：${firstLine(pulled.stderr || pulled.stdout)}。你可以在重试时改用本机已有的 postgres 镜像。`);
    }
  }

  async request(owner: number, action: SandboxAction, onStage?: (stage: string) => void): Promise<SandboxReply> {
    if (action.action === 'list') return this.list();

    if (action.action === 'create') {
      const sourceProfile = await this.source.loadProfile(action.sourceProfileId);
      if (!sourceProfile) throw new Error('源数据库连接不存在或已被删除。');
      if (sourceProfile.managedSandboxId) throw new Error('不能把已托管的本地 DB 库作为源库再次克隆。');

      const docker = await this.inspectDockerContainers();
      if (docker.dockerState !== 'ready') {
        throw new Error(docker.dockerMessage || 'Docker 当前不可用，请先启动 Docker。');
      }

      const { pgMajor, database } = await this.source.inspectSourceVersion(owner, sourceProfile.id);
      const existing = await this.loadAllRecords();
      const usedPorts = new Set(existing.map(r => r.port));
      const port = await allocateLocalPort(usedPorts, action.port);

      const id = randomUUID();
      const shortId = id.slice(0, 8);
      const registeredProfileId = randomUUID();
      const containerName = `reipanel-pg-${shortId}`;
      const volumeName = `reipanel-pg-${shortId}`;
      const image = action.image ?? `postgres:${pgMajor}`;
      const name = action.name ?? `${sourceProfile.name} · 本地 DB`;
      const user = 'postgres';
      const password = randomBytes(18).toString('base64url');

      await this.ensureImageAvailable(image, onStage);
      onStage?.(`正在启动本地容器 ${containerName}（${image}）…`);

      const runArgs = [
        'run', '-d',
        '--name', containerName,
        '--label', 'reipanel.managed=true',
        '--label', `reipanel.sandboxId=${id}`,
        '--label', `reipanel.sourceProfileId=${sourceProfile.id}`,
        ...(sourceProfile.projectId ? ['--label', `reipanel.projectId=${sourceProfile.projectId}`] : []),
        '--add-host', 'host.docker.internal:host-gateway',
        '-p', `127.0.0.1:${port}:5432`,
        '-v', `${volumeName}:/var/lib/postgresql/data`,
        '-e', `POSTGRES_USER=${user}`,
        '-e', `POSTGRES_PASSWORD=${password}`,
        '-e', `POSTGRES_DB=${database}`,
        image,
      ];

      const started = await this.runDocker(runArgs, DOCKER_ACTION_TIMEOUT_MS);
      if (started.code !== 0) {
        throw new Error(`创建本地 Docker PG 容器失败：${firstLine(started.stderr)}`);
      }

      const record: DatabaseSandboxRecord = {
        id,
        name,
        sourceProfileId: sourceProfile.id,
        sourceName: sourceProfile.name,
        projectId: sourceProfile.projectId,
        registeredProfileId,
        containerName,
        volumeName,
        image,
        pgMajor,
        port,
        database,
        user,
        password,
        createdAt: Date.now(),
      };

      try {
        await this.waitUntilReady(record);
      } catch (error) {
        await this.runDocker(['rm', '-f', containerName], 15_000).catch(() => {});
        throw error;
      }

      await this.saveRecord(record);
      await this.source.saveManagedProfile(
        {
          id: registeredProfileId,
          projectId: sourceProfile.projectId,
          managedSandboxId: id,
          name,
          host: '127.0.0.1',
          port,
          database,
          user,
          schema: sourceProfile.schema,
          tls: false,
        },
        password,
      );

      let schemaCloneSummary: { warnings: string[]; error?: string } | undefined;
      if (action.cloneSchema) {
        schemaCloneSummary = await this.cloneSchemaInternal(owner, record, onStage);
      }

      const reply = await this.list();
      const created = reply.sandboxes.find(s => s.id === id);
      return { ...reply, created, schemaCloneSummary };
    }

    if (action.action === 'submitPlan' || action.action === 'approvePlan' || action.action === 'retryPlan' || action.action === 'denyPlan' || action.action === 'sliceHistory') {
      throw new Error('切片计划操作应由切片协调器处理。');
    }

    const record = await this.loadRecord(action.id);
    if (!record) throw new Error('本地 DB 库记录不存在。');

    if (action.action === 'start' || action.action === 'stop' || action.action === 'restart') {
      const done = await this.runDocker([action.action, record.containerName], DOCKER_ACTION_TIMEOUT_MS);
      if (done.code !== 0) {
        throw new Error(`Docker ${action.action} 失败：${firstLine(done.stderr)}`);
      }
      if (action.action === 'start' || action.action === 'restart') {
        await this.waitUntilReady(record);
      }
      return this.list();
    }

    if (action.action === 'cloneSchema') {
      const docker = await this.inspectDockerContainers();
      if (docker.dockerState !== 'ready') throw new Error(docker.dockerMessage || 'Docker 当前不可用。');
      const state = docker.containers.get(record.containerName);
      if (!state) throw new Error(`容器 ${record.containerName} 不存在，请先销毁记录后重新创建。`);
      if (state !== 'running') {
        const started = await this.runDocker(['start', record.containerName], DOCKER_ACTION_TIMEOUT_MS);
        if (started.code !== 0) throw new Error(`启动容器失败：${firstLine(started.stderr)}`);
        await this.waitUntilReady(record);
      }
      const schemaCloneSummary = await this.cloneSchemaInternal(owner, record, onStage);
      const reply = await this.list();
      return { ...reply, schemaCloneSummary };
    }

    if (action.action === 'createSnapshot' || action.action === 'restoreSnapshot' || action.action === 'deleteSnapshot') {
      const docker = await this.inspectDockerContainers();
      if (docker.dockerState !== 'ready') throw new Error(docker.dockerMessage || 'Docker 当前不可用。');
      const state = docker.containers.get(record.containerName);
      if (!state) throw new Error(`容器 ${record.containerName} 不存在。`);
      if (state !== 'running') {
        const started = await this.runDocker(['start', record.containerName], DOCKER_ACTION_TIMEOUT_MS);
        if (started.code !== 0) throw new Error(`启动容器失败：${firstLine(started.stderr)}`);
        await this.waitUntilReady(record);
      }
      const existing = record.snapshots ?? [];
      const adminDb = maintenanceDb(record.database);
      if (action.action === 'createSnapshot') {
        if (existing.some(s => s.name === action.name)) {
          throw new Error(`快照「${action.name}」已存在，请换一个名称或先删除旧快照。`);
        }
        if (existing.length >= 20) {
          throw new Error('单个本地 DB 库最多保留 20 个快照，请先删除不需要的旧快照。');
        }
        const hash = createHash('sha256').update(`${record.id}:${action.name}`).digest('hex').slice(0, 12);
        const dbName = `reipanel_snap_${hash}`;
        const sql = [
          `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = ${escapeLiteral(record.database)} AND pid <> pg_backend_pid();`,
          `DROP DATABASE IF EXISTS ${escapeIdentifier(dbName)} WITH (FORCE);`,
          `CREATE DATABASE ${escapeIdentifier(dbName)} WITH TEMPLATE ${escapeIdentifier(record.database)};`,
        ].join('\n') + '\n';
        const done = await this.runDocker(
          ['exec', '-i', record.containerName, 'psql', '-U', record.user, '-d', adminDb, '-v', 'ON_ERROR_STOP=1'],
          DOCKER_ACTION_TIMEOUT_MS,
          sql,
        );
        if (done.code !== 0) throw new Error(`创建本地快照失败：${firstLine(done.stderr)}`);
        record.snapshots = [{ name: action.name, dbName, createdAt: Date.now() }, ...existing];
        await this.saveRecord(record);
        return this.list();
      }
      const target = existing.find(s => s.name === action.name);
      if (!target) throw new Error(`未找到名为「${action.name}」的快照。`);
      if (action.action === 'restoreSnapshot') {
        const sql = [
          `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname IN (${escapeLiteral(record.database)}, ${escapeLiteral(target.dbName)}) AND pid <> pg_backend_pid();`,
          `DROP DATABASE IF EXISTS ${escapeIdentifier(record.database)} WITH (FORCE);`,
          `CREATE DATABASE ${escapeIdentifier(record.database)} WITH TEMPLATE ${escapeIdentifier(target.dbName)};`,
        ].join('\n') + '\n';
        const done = await this.runDocker(
          ['exec', '-i', record.containerName, 'psql', '-U', record.user, '-d', adminDb, '-v', 'ON_ERROR_STOP=1'],
          DOCKER_ACTION_TIMEOUT_MS,
          sql,
        );
        if (done.code !== 0) throw new Error(`恢复本地快照失败：${firstLine(done.stderr)}`);
        return this.list();
      }
      const sql = `DROP DATABASE IF EXISTS ${escapeIdentifier(target.dbName)} WITH (FORCE);\n`;
      const done = await this.runDocker(
        ['exec', '-i', record.containerName, 'psql', '-U', record.user, '-d', adminDb, '-v', 'ON_ERROR_STOP=1'],
        DOCKER_ACTION_TIMEOUT_MS,
        sql,
      );
      if (done.code !== 0) throw new Error(`删除本地快照失败：${firstLine(done.stderr)}`);
      record.snapshots = existing.filter(s => s.name !== action.name);
      await this.saveRecord(record);
      return this.list();
    }

    if (action.action === 'remove') {
      await this.runDocker(['rm', '-f', record.containerName], 30_000).catch(() => {});
      if (action.removeVolume) {
        await this.runDocker(['volume', 'rm', '-f', record.volumeName], 30_000).catch(() => {});
      }
      await this.source.deleteManagedProfile(record.registeredProfileId).catch(() => {});
      await unlink(this.file(record.id)).catch(err => {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      });
      await unlink(join(this.directory, `${record.id}.slices.json`)).catch(err => {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      });
      return this.list();
    }

    throw new Error('未知的本地 DB 库操作。');
  }

  private async cloneSchemaInternal(
    owner: number,
    record: DatabaseSandboxRecord,
    onStage?: (stage: string) => void,
  ): Promise<{ warnings: string[]; error?: string }> {
    let tunnel: Awaited<ReturnType<SandboxSourceAccess['openSourceTunnel']>> | undefined;
    let proxy: Awaited<ReturnType<typeof startSandboxDumpProxy>> | undefined;
    try {
      onStage?.('正在从源库导出 Schema（多 Schema 大库或高延迟网络可能需要数分钟）…');
      tunnel = await this.source.openSourceTunnel(owner, record.sourceProfileId);
      proxy = await startSandboxDumpProxy(tunnel.upstream);

      const dump = await this.runDocker(
        [
          'exec',
          '-e', `PGPASSWORD=${tunnel.password}`,
          '-e', `PGSSLMODE=${tunnel.sslMode}`,
          '-e', 'PGOPTIONS=-c default_transaction_read_only=on',
          record.containerName,
          'pg_dump',
          '--schema-only',
          '--no-owner',
          '--no-privileges',
          '--verbose',
          '--lock-wait-timeout=30000',
          '--host', this.hostGateway,
          '--port', String(proxy.port),
          '--username', tunnel.user,
          '--dbname', tunnel.database,
        ],
        DOCKER_DUMP_TIMEOUT_MS,
        undefined,
        info => {
          const detail = info.lastLine ? `：${info.lastLine}` : '';
          onStage?.(`正在导出 Schema（已接收 ${formatBytes(info.stdoutBytes)}）${detail}`);
        },
      );

      if (dump.code !== 0 || !dump.stdout.trim()) {
        const errMsg = `从源库导出 Schema 失败：${firstLine(dump.stderr || dump.stdout)}`;
        record.lastSchemaError = errMsg;
        await this.saveRecord(record);
        return { warnings: [], error: errMsg };
      }

      onStage?.(`导出完成（共 ${formatBytes(Buffer.byteLength(dump.stdout, 'utf8'))}），正在重置并导入到本地库…`);

      const dbIdent = escapeIdentifier(record.database);
      const adminDb = maintenanceDb(record.database);
      const resetSql = [
        `DROP DATABASE IF EXISTS ${dbIdent} WITH (FORCE);`,
        `CREATE DATABASE ${dbIdent} TEMPLATE template0;`,
      ].join('\n') + '\n';
      const reset = await this.runDocker(
        ['exec', '-i', record.containerName, 'psql', '-U', record.user, '-d', adminDb, '-v', 'ON_ERROR_STOP=1'],
        DOCKER_ACTION_TIMEOUT_MS,
        resetSql,
      );
      if (reset.code !== 0) {
        const errMsg = `重置本地数据库 ${record.database} 失败：${firstLine(reset.stderr)}`;
        record.lastSchemaError = errMsg;
        await this.saveRecord(record);
        return { warnings: [], error: errMsg };
      }

      const restore = await this.runDocker(
        ['exec', '-i', record.containerName, 'psql', '-U', record.user, '-d', record.database, '-v', 'ON_ERROR_STOP=0'],
        DOCKER_DUMP_TIMEOUT_MS,
        dump.stdout,
      );

      const warnings = extractPsqlWarnings(restore.stderr);
      if (restore.code !== 0 && !warnings.length) {
        const errMsg = `导入 Schema 到本地容器失败：${firstLine(restore.stderr)}`;
        record.lastSchemaError = errMsg;
        await this.saveRecord(record);
        return { warnings, error: errMsg };
      }

      record.lastSchemaSyncAt = Date.now();
      record.lastSchemaError = undefined;
      record.schemaWarnings = warnings.length ? warnings : undefined;
      await this.saveRecord(record);
      return { warnings };
    } catch (error) {
      const errMsg = error instanceof Error ? error.message : String(error);
      record.lastSchemaError = errMsg;
      await this.saveRecord(record);
      return { warnings: [], error: errMsg };
    } finally {
      if (proxy) await proxy.close().catch(() => {});
      tunnel?.close();
    }
  }
}
