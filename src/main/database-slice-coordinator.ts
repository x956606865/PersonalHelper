import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { Client } from 'pg';
import { z } from 'zod';
import type { DatabaseSandboxView } from '../contracts/database-sandbox';
import {
  driftResolution as driftResolutionSchema,
  sandboxSliceHistoryEntry,
  schemaDriftIssue,
  sliceExecutionReport,
  sliceManifestV1,
  type DriftResolution,
  type SandboxSliceHistoryEntry,
  type SchemaDriftIssue,
  type SliceManifestV1,
  type SlicePlanView,
} from '../contracts/database-slice';
import { readJsonFile, writeJsonFile } from './json-file';
import {
  compileSliceClauses,
  detectSchemaDrift,
  executeSliceManifest,
  type SliceSqlClient,
} from './database-slice-engine';

const historyFileSchema = z.array(sandboxSliceHistoryEntry);
const persistedPlanSchema = z.object({
  id: z.uuid(),
  status: z.enum(['pending', 'running', 'succeeded', 'denied', 'failed']),
  manifest: sliceManifestV1,
  sourceName: z.string(),
  targetSandboxName: z.string().optional(),
  driftIssues: z.array(schemaDriftIssue).default([]),
  driftResolution: driftResolutionSchema.optional(),
  stage: z.string().optional(),
  createdAt: z.number().int().nonnegative(),
  decidedAt: z.number().int().nonnegative().optional(),
  completedAt: z.number().int().nonnegative().optional(),
  report: sliceExecutionReport.optional(),
  error: z.string().optional(),
});
const plansFileSchema = z.array(persistedPlanSchema);

export interface SliceCoordinatorPorts {
  listSandboxes(): Promise<DatabaseSandboxView[]>;
  getSourceName(profileId: string): Promise<string | undefined>;
  ensureSandboxReady(
    owner: number,
    manifest: SliceManifestV1,
    driftResolution?: DriftResolution,
    onStage?: (stage: string) => void,
  ): Promise<DatabaseSandboxView>;
  openSourceClient(owner: number, profileId: string): Promise<{ client: SliceSqlClient; close(): Promise<void> }>;
  openLocalClient(sandbox: DatabaseSandboxView): Promise<{ client: SliceSqlClient; close(): Promise<void> }>;
  onChanged(owner?: number, planId?: string): void;
}

interface PlanState {
  owner: number;
  credentialId?: string;
  view: SlicePlanView;
  waiters: Set<() => void>;
}

export function createLocalPgClient(sandbox: DatabaseSandboxView, password: string) {
  return async (): Promise<{ client: SliceSqlClient; close(): Promise<void> }> => {
    const client = new Client({
      host: '127.0.0.1',
      port: sandbox.port,
      user: sandbox.user,
      password,
      database: sandbox.database,
      application_name: 'reiPanel slice loader',
      connectionTimeoutMillis: 8000,
    });
    await client.connect();
    return {
      client,
      close: async () => { await client.end().catch(() => {}); },
    };
  };
}

export class DatabaseSliceCoordinator {
  private directory: string;
  private plans = new Map<string, PlanState>();
  private runningSources = new Set<string>();
  private loaded = false;

  constructor(
    root: string,
    private readonly ports: SliceCoordinatorPorts,
  ) {
    this.directory = join(root, 'database-sandboxes');
  }

  private historyFile(sandboxId: string) {
    return join(this.directory, `${sandboxId}.slices.json`);
  }

  private plansFile() {
    return join(this.directory, 'plans.json');
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    this.loaded = true;
    const saved = await readJsonFile(this.plansFile(), plansFileSchema);
    if (!saved) return;
    let dirty = false;
    for (const view of saved) {
      if (view.status === 'running') {
        view.status = 'failed';
        view.stage = '执行中断';
        view.error = '应用重启导致上次执行中断，可直接点击「重试执行」继续，无需重新分析代码。';
        view.completedAt = Date.now();
        dirty = true;
      }
      this.plans.set(view.id, { owner: 0, view, waiters: new Set() });
    }
    if (dirty) await this.persistPlans();
  }

  private async persistPlans(): Promise<void> {
    const items = [...this.plans.values()]
      .map(p => p.view)
      .sort((a, b) => b.createdAt - a.createdAt)
      .slice(0, 50);
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    await writeJsonFile(this.plansFile(), items);
  }

  async listHistory(sandboxId: string): Promise<SandboxSliceHistoryEntry[]> {
    const saved = await readJsonFile(this.historyFile(sandboxId), historyFileSchema);
    return saved ? [...saved].sort((a, b) => b.createdAt - a.createdAt) : [];
  }

  private async appendHistory(sandboxId: string, entry: SandboxSliceHistoryEntry): Promise<void> {
    const existing = await this.listHistory(sandboxId);
    const next = [entry, ...existing].slice(0, 100);
    await mkdir(this.directory, { recursive: true, mode: 0o700 });
    await writeJsonFile(this.historyFile(sandboxId), next);
  }

  async listPlans(): Promise<SlicePlanView[]> {
    await this.ensureLoaded();
    return [...this.plans.values()]
      .map(p => p.view)
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  pendingApprovals(): { owner: number; connection: string; database: string; id: string; revision: number; title: string }[] {
    return [...this.plans.values()]
      .filter(p => p.view.status === 'pending' && p.owner > 0)
      .map(p => ({
        owner: p.owner,
        connection: p.view.sourceName,
        database: p.view.targetSandboxName ?? p.view.manifest.sandboxOptions?.name ?? '新建本地 DB 库',
        id: `slice:${p.view.id}`,
        revision: 0,
        title: '本地 DB 库数据切片待审批',
      }));
  }

  private notify(plan: PlanState) {
    for (const wake of plan.waiters) wake();
    plan.waiters.clear();
    void this.persistPlans().catch(() => {});
    this.ports.onChanged(plan.owner, plan.view.id);
  }

  async submitPlan(
    owner: number,
    rawManifest: SliceManifestV1,
    credentialId?: string,
  ): Promise<SlicePlanView> {
    await this.ensureLoaded();
    const manifest = sliceManifestV1.parse(rawManifest);

    // Pre-validate all WHERE / ORDER BY / WHEN fragments before creating a pending approval card.
    for (const spec of manifest.tables) {
      if (spec.strategy === 'query' || spec.strategy === 'expand') {
        compileSliceClauses(spec.schema, spec.name, spec.where, spec.orderBy);
      }
    }
    for (const lfk of manifest.logicalForeignKeys) {
      if (lfk.when) compileSliceClauses(lfk.from.schema, lfk.from.name, lfk.when);
    }

    const sourceName = await this.ports.getSourceName(manifest.sourceConnectionId);
    if (!sourceName) throw new Error('源数据库连接不存在或已被删除。');

    let targetSandbox: DatabaseSandboxView | undefined;
    if (manifest.targetSandboxId) {
      const sandboxes = await this.ports.listSandboxes();
      targetSandbox = sandboxes.find(s => s.id === manifest.targetSandboxId);
      if (!targetSandbox) throw new Error('目标本地 DB 库不存在。');
    }

    // Best-effort schema drift pre-check for augment plans when target container is running.
    let driftIssues: SchemaDriftIssue[] = [];
    if (manifest.mode === 'augment' && targetSandbox && targetSandbox.runtimeState === 'running') {
      driftIssues = await this.checkDriftSafe(owner, manifest, targetSandbox);
    }

    const id = randomUUID();
    const view: SlicePlanView = {
      id,
      status: 'pending',
      manifest,
      sourceName,
      targetSandboxName: targetSandbox?.name,
      driftIssues,
      createdAt: Date.now(),
    };
    const state: PlanState = { owner, credentialId, view, waiters: new Set() };
    this.plans.set(id, state);
    await this.persistPlans();
    this.ports.onChanged(owner, id);
    return view;
  }

  private async checkDriftSafe(
    owner: number,
    manifest: SliceManifestV1,
    targetSandbox: DatabaseSandboxView,
  ): Promise<SchemaDriftIssue[]> {
    let src: { client: SliceSqlClient; close(): Promise<void> } | undefined;
    let loc: { client: SliceSqlClient; close(): Promise<void> } | undefined;
    try {
      [src, loc] = await Promise.all([
        this.ports.openSourceClient(owner, manifest.sourceConnectionId),
        this.ports.openLocalClient(targetSandbox),
      ]);
      const refs = manifest.tables.map(t => ({ schema: t.schema, name: t.name }));
      return await detectSchemaDrift(src.client, loc.client, refs);
    } catch {
      return [];
    } finally {
      await src?.close();
      await loc?.close();
    }
  }

  async waitStatus(planId: string, waitSeconds: number, signal?: AbortSignal): Promise<SlicePlanView> {
    await this.ensureLoaded();
    const state = this.plans.get(planId);
    if (!state) throw new Error('未找到对应的数据切片计划。');
    if ((state.view.status === 'pending' || state.view.status === 'running') && waitSeconds > 0 && !signal?.aborted) {
      await new Promise<void>(resolve => {
        const done = () => {
          clearTimeout(timer);
          signal?.removeEventListener('abort', done);
          state.waiters.delete(done);
          resolve();
        };
        const timer = setTimeout(done, waitSeconds * 1000);
        signal?.addEventListener('abort', done, { once: true });
        state.waiters.add(done);
      });
    }
    return state.view;
  }

  async denyPlan(planId: string, reason?: string): Promise<SlicePlanView> {
    await this.ensureLoaded();
    const state = this.plans.get(planId);
    if (!state) throw new Error('未找到对应的数据切片计划。');
    if (state.view.status !== 'pending') throw new Error('该切片计划已处理，无法拒绝。');
    state.view.status = 'denied';
    state.view.decidedAt = Date.now();
    state.view.completedAt = Date.now();
    if (reason) state.view.error = reason;
    await this.persistPlans();
    this.notify(state);
    return state.view;
  }

  async retryPlan(
    owner: number,
    planId: string,
    options?: { image?: string; driftResolution?: DriftResolution },
  ): Promise<SlicePlanView> {
    await this.ensureLoaded();
    const state = this.plans.get(planId);
    if (!state) throw new Error('未找到对应的数据切片计划。');
    if (state.view.status !== 'failed' && state.view.status !== 'denied') {
      throw new Error('只有执行失败或已拒绝的切片计划可以重试。');
    }
    if (options?.image) {
      state.view.manifest = {
        ...state.view.manifest,
        sandboxOptions: { ...state.view.manifest.sandboxOptions, image: options.image },
      };
    }
    state.owner = owner;
    state.view.status = 'pending';
    state.view.error = undefined;
    state.view.stage = undefined;
    state.view.completedAt = undefined;
    await this.persistPlans();
    return this.approvePlan(owner, planId, options?.driftResolution ?? state.view.driftResolution);
  }

  async approvePlan(owner: number, planId: string, driftResolution?: DriftResolution): Promise<SlicePlanView> {
    await this.ensureLoaded();
    const state = this.plans.get(planId);
    if (!state) throw new Error('未找到对应的数据切片计划。');
    if (state.view.status !== 'pending') throw new Error('该切片计划已处理或正在执行。');

    const sourceId = state.view.manifest.sourceConnectionId;
    if (this.runningSources.has(sourceId)) {
      throw new Error('该源数据库当前已有正在执行的数据切片任务，请等待其完成后再批准。');
    }

    this.runningSources.add(sourceId);
    state.owner = owner;
    state.view.status = 'running';
    state.view.decidedAt = Date.now();
    state.view.driftResolution = driftResolution;
    state.view.stage = '正在准备本地 Docker PG 环境…';
    this.notify(state);

    let src: { client: SliceSqlClient; close(): Promise<void> } | undefined;
    let loc: { client: SliceSqlClient; close(): Promise<void> } | undefined;
    try {
      const sandbox = await this.ports.ensureSandboxReady(
        owner,
        state.view.manifest,
        driftResolution,
        stage => {
          state.view.stage = stage;
          this.ports.onChanged(owner, planId);
        },
      );
      state.view.targetSandboxName = sandbox.name;
      // If bootstrap created a new sandbox, bind targetSandboxId so retries reuse it instead of creating duplicates.
      if (!state.view.manifest.targetSandboxId) {
        state.view.manifest = { ...state.view.manifest, targetSandboxId: sandbox.id };
      }

      state.view.stage = '正在连接源库与本地 DB 库…';
      this.ports.onChanged(owner, planId);

      [src, loc] = await Promise.all([
        this.ports.openSourceClient(owner, sourceId),
        this.ports.openLocalClient(sandbox),
      ]);

      // Enforce drift detection before writing when in augment mode without explicit resolution.
      if (state.view.manifest.mode === 'augment' && driftResolution !== 'rebuild') {
        const refs = state.view.manifest.tables.map(t => ({ schema: t.schema, name: t.name }));
        const issues = await detectSchemaDrift(src.client, loc.client, refs);
        state.view.driftIssues = issues;
        if (issues.length && !driftResolution) {
          throw new Error(
            `检测到本地 DB 库与源库存在 ${issues.length} 处表结构漂移，请重新审批并选择“交集列同步”或“重建本地结构”。`,
          );
        }
      }

      const report = await executeSliceManifest({
        manifest: state.view.manifest,
        sourceClient: src.client,
        localClient: loc.client,
        sandboxId: sandbox.id,
        registeredProfileId: sandbox.registeredProfileId,
        driftResolution,
        onStage: stage => {
          state.view.stage = stage;
          this.ports.onChanged(owner, planId);
        },
      });

      state.view.status = 'succeeded';
      state.view.stage = '已完成';
      state.view.report = report;
      state.view.completedAt = Date.now();

      await this.appendHistory(sandbox.id, {
        id: randomUUID(),
        planId: state.view.id,
        mode: state.view.manifest.mode,
        purpose: state.view.manifest.purpose,
        createdAt: state.view.completedAt,
        elapsedMs: report.elapsedMs,
        totalFetched: report.totalFetched,
        totalWritten: report.totalWritten,
        truncatedByLimit: report.truncatedByLimit,
        tables: report.tables,
        manifestSummary: state.view.manifest.tables.map(t => ({
          schema: t.schema,
          name: t.name,
          strategy: t.strategy,
          where: 'where' in t ? t.where : undefined,
          limit: t.limit,
        })),
      });
    } catch (error) {
      state.view.status = 'failed';
      state.view.stage = '执行失败';
      state.view.error = error instanceof Error ? error.message : String(error);
      state.view.completedAt = Date.now();
    } finally {
      await src?.close();
      await loc?.close();
      this.runningSources.delete(sourceId);
      await this.persistPlans().catch(() => {});
      this.notify(state);
    }
    return state.view;
  }
}
