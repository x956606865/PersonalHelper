import { useCallback, useEffect, useState } from 'react';
import type { DatabaseProfile } from '../../contracts/database';
import type { DatabaseSandboxView, SandboxReply } from '../../contracts/database-sandbox';
import type { DriftResolution, SandboxSliceHistoryEntry, SlicePlanView } from '../../contracts/database-slice';
import { Dialog, Notice, useToast } from '../components/ui';
import { Icon } from '../components/icon';
import { api } from '../lib/bridge';

const db = api.database;
const message = (e: unknown) => String(e).replace(/^Error: (Error invoking remote method '[^']+': (Error: )?)?/, '');

const stateLabel: Record<DatabaseSandboxView['runtimeState'], string> = {
  running: '运行中',
  stopped: '已停止',
  missing: '容器已缺失',
  docker_not_installed: '未安装 Docker',
  docker_unavailable: 'Docker 未运行',
};

const planStatusLabel: Record<SlicePlanView['status'], string> = {
  pending: '待审批',
  running: '执行中',
  succeeded: '已完成',
  denied: '已拒绝',
  failed: '执行失败',
};

const strategyLabel = { full: '全量小表', query: '条件锚点', expand: '关联展开' } as const;

const stateTone = (state: DatabaseSandboxView['runtimeState']) =>
  state === 'running' ? 'on' : state === 'stopped' ? 'idle' : 'off';

const planTone = (status: SlicePlanView['status']) =>
  status === 'succeeded' ? 'on' : status === 'denied' || status === 'failed' ? 'off' : 'wait';

async function writeClipboardText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    if (!ok) throw new Error('复制到剪贴板失败。');
  }
}

function formatTime(ts?: number): string {
  if (!ts) return '尚未克隆';
  return new Date(ts).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

export function buildBootstrapPrompt(sourceName?: string): string {
  const target = sourceName ? `「${sourceName}」` : '<线上只读连接名>';
  return [
    `请基于 ReiPanel 中名为 ${target} 的只读数据库连接，帮我构建一个能在本地启动并跑通 <填写核心流程，如：登录、列表查询、下单> 的最小本地 Docker PG 开发环境。`,
    '',
    '要求：',
    '1. 先结合当前仓库代码（Model / Schema / 核心查询）和 MCP 工具 list_connections、list_tables、describe_table，分析跑通上述流程所需的最小表集合。',
    '2. 策略分工：字典/配置小表用 full；核心业务表用 query（加 WHERE / ORDER BY / LIMIT 挑少量样本）；明细/子表用 expand 展开；业务代码隐含但数据库未建物理外键的关联声明到 logicalForeignKeys（父表依赖由 ReiPanel 自动向上补齐）。',
    '3. 调用 submit_slice_plan（mode: "bootstrap"）提交计划，并用 slice_plan_status 等待我在 ReiPanel 中审批执行。',
    '4. 执行完成后调用 get_sandbox_connection 获取本地连接信息，并调用 manage_sandbox_snapshot 创建一个名为 base-dev 的初始快照。',
  ].join('\n');
}

export function buildAugmentPrompt(sandboxName?: string): string {
  const target = sandboxName ? `「${sandboxName}」` : '我现有的本地 DB 库';
  return [
    '线上客户反馈以下 Bug：<粘贴 Bug 现象、报错信息或订单/用户 ID>。',
    '',
    `请先调用 list_local_sandboxes 和 get_sandbox_slices 查看 ${target} 已导入的数据范围，再结合仓库代码分析复现该 Bug 还需要补充哪些表和记录（代码中隐含的关联请声明到 logicalForeignKeys）。`,
    '随后调用 submit_slice_plan（mode: "augment"）提交增量数据切片计划，并用 slice_plan_status 等待我在 ReiPanel 中审批完成后，再帮我在本地复现和定位问题。',
  ].join('\n');
}

function SlicePlanCard({
  plan,
  busy,
  onApprove,
  onRetry,
  onDeny,
  onCopyManifest,
}: {
  plan: SlicePlanView;
  busy: boolean;
  onApprove: (planId: string, driftResolution?: DriftResolution) => void;
  onRetry: (planId: string, image?: string, driftResolution?: DriftResolution) => void;
  onDeny: (planId: string) => void;
  onCopyManifest: (plan: SlicePlanView) => void;
}) {
  const isActive = plan.status === 'pending' || plan.status === 'running';
  const [expanded, setExpanded] = useState(isActive);
  const [showAllTables, setShowAllTables] = useState(false);
  const [resolution, setResolution] = useState<DriftResolution>('intersection');
  const [retryImage, setRetryImage] = useState(plan.manifest.sandboxOptions?.image ?? '');
  const hasDrift = plan.driftIssues.length > 0;
  const manifest = plan.manifest;
  const canRetry = plan.status === 'failed' || plan.status === 'denied';
  const visibleTables = showAllTables ? manifest.tables : manifest.tables.slice(0, 4);
  const hiddenCount = manifest.tables.length - visibleTables.length;

  useEffect(() => {
    if (isActive) setExpanded(true);
  }, [isActive]);

  if (!expanded) {
    return (
      <article className="db-slice-plan-card db-slice-plan-compact" data-status={plan.status}>
        <div className="db-slice-compact-row">
          <div className="db-slice-plan-title">
            <span className="db-sandbox-badge">{manifest.mode === 'bootstrap' ? '冷启动' : '增量'}</span>
            <strong>{manifest.purpose}</strong>
          </div>
          <span className="db-state" data-state={planTone(plan.status)}>{planStatusLabel[plan.status]}</span>
        </div>
        <div className="db-slice-compact-foot">
          <span className="db-sandbox-meta">
            {plan.sourceName} · {manifest.tables.length} 张表 · {formatTime(plan.createdAt)}
            {plan.report ? ` · 写入 ${plan.report.totalWritten} 行` : ''}
          </span>
          <div className="db-slice-compact-actions">
            {canRetry && (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={busy}
                onClick={() => onRetry(plan.id, retryImage.trim() || undefined, hasDrift ? resolution : undefined)}
              >
                {busy ? '重试中…' : '重试执行'}
              </button>
            )}
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setExpanded(true)}>
              展开详情
            </button>
          </div>
        </div>
        {plan.error && <Notice tone="error">{plan.error}</Notice>}
      </article>
    );
  }

  return (
    <article className="db-slice-plan-card" data-status={plan.status}>
      <header className="db-sandbox-card-head">
        <div>
          <div className="db-slice-plan-title">
            <span className="db-sandbox-badge">{manifest.mode === 'bootstrap' ? '冷启动最小集' : '增量补充'}</span>
            <strong>{manifest.purpose}</strong>
          </div>
          <span className="db-sandbox-meta">
            源库：{plan.sourceName} → 目标：{plan.targetSandboxName ?? manifest.sandboxOptions?.name ?? '新建本地 DB 库'}
            {' · '}冲突策略：{manifest.defaultConflict === 'upsert' ? '覆盖更新' : '保留本地'}
            {manifest.autoResolveParents ? ' · 自动补齐父依赖' : ''}
            {manifest.logicalForeignKeys.length > 0 ? ` · ${manifest.logicalForeignKeys.length} 条逻辑外键` : ''}
          </span>
        </div>
        <div className="db-slice-head-right">
          <span className="db-state" data-state={planTone(plan.status)}>{planStatusLabel[plan.status]}</span>
          {!isActive && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setExpanded(false)}>收起</button>
          )}
        </div>
      </header>

      <ul className="db-slice-table-list">
        {visibleTables.map((t, idx) => (
          <li key={`${t.schema}.${t.name}.${idx}`}>
            <code>{t.schema}.{t.name}</code>
            <span className="db-slice-tag">{strategyLabel[t.strategy]}</span>
            {'where' in t && t.where && <code className="db-slice-where">WHERE {t.where}</code>}
            <span className="db-sandbox-meta">上限 {t.limit} 行</span>
          </li>
        ))}
      </ul>
      {manifest.tables.length > 4 && (
        <button
          type="button"
          className="btn btn-ghost btn-sm db-slice-more-btn"
          onClick={() => setShowAllTables(v => !v)}
        >
          {showAllTables ? '收起表清单' : `展开其余 ${hiddenCount} 张表（共 ${manifest.tables.length} 张）`}
        </button>
      )}

      {hasDrift && (
        <div className="db-slice-drift">
          <Notice tone="error">
            检测到 {plan.driftIssues.length} 处表结构漂移：
            {plan.driftIssues.map(d =>
              d.kind === 'missing_table'
                ? `${d.schema}.${d.name}（本地缺表）`
                : `${d.schema}.${d.name}（本地缺列：${d.missingColumns?.join(', ')}）`,
            ).join('；')}
          </Notice>
          {plan.status === 'pending' && (
            <div className="db-slice-drift-choice">
              <label>
                <input type="radio" name={`drift-${plan.id}`} checked={resolution === 'intersection'} onChange={() => setResolution('intersection')} />
                仅按本地已有列同步（交集模式）
              </label>
              <label>
                <input type="radio" name={`drift-${plan.id}`} checked={resolution === 'rebuild'} onChange={() => setResolution('rebuild')} />
                先重建本地结构再导入
              </label>
            </div>
          )}
        </div>
      )}

      {plan.status === 'running' && plan.stage && (
        <p role="status" className="db-sandbox-muted">{plan.stage}</p>
      )}
      {plan.error && <Notice tone="error">{plan.error}</Notice>}

      {plan.report && (
        <div className="db-slice-report">
          <span>
            共拉取 {plan.report.totalFetched} 行，写入 {plan.report.totalWritten} 行，耗时 {(plan.report.elapsedMs / 1000).toFixed(1)}s
            {plan.report.truncatedByLimit ? '（已触发总行数上限）' : ''}
          </span>
          <div className="db-slice-report-tables">
            {plan.report.tables.map(t => (
              <span key={`${t.schema}.${t.name}`} className="db-slice-tag">
                {t.schema}.{t.name}{t.role === 'parent' ? ' (父补齐)' : ''}: {t.writtenRows}/{t.fetchedRows}
              </span>
            ))}
          </div>
        </div>
      )}

      {plan.status === 'pending' && (
        <div className="db-sandbox-actions">
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={busy}
            onClick={() => onApprove(plan.id, hasDrift ? resolution : undefined)}
          >
            {busy ? '正在执行…' : '批准并执行切片'}
          </button>
          <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => onDeny(plan.id)}>
            拒绝
          </button>
          <button type="button" className="btn btn-ghost btn-sm db-sandbox-remove-btn" disabled={busy} onClick={() => onCopyManifest(plan)}>
            复制 Manifest
          </button>
        </div>
      )}

      {canRetry && (
        <div className="db-slice-retry">
          {!manifest.targetSandboxId && (
            <input
              className="input"
              placeholder="可选：重试时改用本机已有镜像（如 postgres:16）"
              value={retryImage}
              disabled={busy}
              onChange={e => setRetryImage(e.target.value)}
            />
          )}
          <div className="db-sandbox-actions">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              disabled={busy}
              onClick={() => onRetry(plan.id, retryImage.trim() || undefined, hasDrift ? resolution : undefined)}
            >
              {busy ? '正在重试…' : '重试执行'}
            </button>
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => onCopyManifest(plan)}>
              复制 Manifest
            </button>
          </div>
        </div>
      )}

      {plan.status === 'succeeded' && (
        <div className="db-sandbox-actions">
          <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => onCopyManifest(plan)}>
            复制 Manifest
          </button>
        </div>
      )}
    </article>
  );
}

export function DatabaseSandboxDialog({
  profiles: externalProfiles,
  defaultSourceId,
  onProfilesChanged,
  onSelectProfile,
  close,
}: {
  profiles?: DatabaseProfile[];
  defaultSourceId?: string;
  onProfilesChanged?: (profiles: DatabaseProfile[]) => void;
  onSelectProfile?: (profileId: string) => void;
  close: () => void;
}) {
  const toast = useToast();
  const [loadedProfiles, setLoadedProfiles] = useState<DatabaseProfile[]>(externalProfiles ?? []);
  const profiles = externalProfiles ?? loadedProfiles;
  const sourceProfiles = profiles.filter(p => !p.managedSandboxId);
  const initialSource = sourceProfiles.find(p => p.id === defaultSourceId)?.id ?? sourceProfiles[0]?.id ?? '';

  const [state, setState] = useState<Extract<SandboxReply, { kind: 'sandboxes' }>>();
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string>();
  const [error, setError] = useState('');
  const [showCreate, setShowCreate] = useState(false);

  const [sourceProfileId, setSourceProfileId] = useState(initialSource);
  const [name, setName] = useState('');
  const [image, setImage] = useState('');
  const [portText, setPortText] = useState('');
  const [cloneSchema, setCloneSchema] = useState(true);

  const [confirmRemoveId, setConfirmRemoveId] = useState<string>();
  const [removeVolume, setRemoveVolume] = useState(false);

  const [expandedHistoryId, setExpandedHistoryId] = useState<string>();
  const [historyBySandbox, setHistoryBySandbox] = useState<Record<string, SandboxSliceHistoryEntry[]>>({});
  const [expandedSnapId, setExpandedSnapId] = useState<string>();
  const [snapName, setSnapName] = useState('');
  const [confirmRestoreKey, setConfirmRestoreKey] = useState<string>();
  const [copiedTemplate, setCopiedTemplate] = useState<'bootstrap' | 'augment'>();
  const [activeTab, setActiveTab] = useState<'instances' | 'plans'>('instances');
  const [tabInitialized, setTabInitialized] = useState(false);

  const refreshProfiles = useCallback(async () => {
    const res = await db!.request({ kind: 'list' });
    if (res.kind === 'profiles') {
      setLoadedProfiles(res.profiles);
      onProfilesChanged?.(res.profiles);
    }
  }, [onProfilesChanged]);

  useEffect(() => {
    if (!externalProfiles) void refreshProfiles();
  }, [externalProfiles, refreshProfiles]);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await db!.request({ kind: 'sandbox', operation: { action: 'list' } });
      if (res.kind === 'sandboxes') {
        setState(res);
        if (!tabInitialized) {
          const hasActivePlan = (res.plans ?? []).some(p => p.status === 'pending' || p.status === 'running');
          setActiveTab(hasActivePlan ? 'plans' : 'instances');
          setTabInitialized(true);
        }
        if (res.sandboxes.length === 0 && (res.plans?.length ?? 0) === 0 && sourceProfiles.length > 0) setShowCreate(true);
      }
    } catch (e) {
      setError(message(e));
    } finally {
      setLoading(false);
    }
  }, [sourceProfiles.length, tabInitialized]);

  useEffect(() => {
    void load();
    const off = db?.onAccessChanged(() => { void load(); });
    return () => { off?.(); };
  }, [load]);

  async function toggleHistory(sandboxId: string) {
    if (expandedHistoryId === sandboxId) {
      setExpandedHistoryId(undefined);
      return;
    }
    setExpandedHistoryId(sandboxId);
    try {
      const res = await db!.request({ kind: 'sandbox', operation: { action: 'sliceHistory', sandboxId } });
      if (res.kind === 'sandboxSliceHistory') {
        setHistoryBySandbox(prev => ({ ...prev, [sandboxId]: res.entries }));
      }
    } catch (e) {
      setError(message(e));
    }
  }

  async function handleApprovePlan(planId: string, driftResolution?: DriftResolution) {
    if (busyId) return;
    setBusyId(`plan:${planId}`);
    setError('');
    try {
      const res = await db!.request({ kind: 'sandbox', operation: { action: 'approvePlan', planId, driftResolution } });
      if (res.kind === 'sandboxes') {
        setState(res);
        await refreshProfiles();
        const done = res.plans?.find(p => p.id === planId);
        if (done?.status === 'succeeded') toast('success', '数据切片已写入本地 DB 库。');
        else if (done?.status === 'failed') toast('error', done.error || '数据切片执行失败。');
      }
    } catch (e) {
      setError(message(e));
    } finally {
      setBusyId(undefined);
    }
  }

  async function handleRetryPlan(planId: string, retryImage?: string, driftResolution?: DriftResolution) {
    if (busyId) return;
    setBusyId(`plan:${planId}`);
    setError('');
    try {
      const res = await db!.request({ kind: 'sandbox', operation: { action: 'retryPlan', planId, image: retryImage, driftResolution } });
      if (res.kind === 'sandboxes') {
        setState(res);
        await refreshProfiles();
        const done = res.plans?.find(p => p.id === planId);
        if (done?.status === 'succeeded') toast('success', '数据切片重试成功并已写入本地 DB 库。');
        else if (done?.status === 'failed') toast('error', done.error || '数据切片重试失败。');
      }
    } catch (e) {
      setError(message(e));
    } finally {
      setBusyId(undefined);
    }
  }

  async function handleCopyManifest(plan: SlicePlanView) {
    try {
      await writeClipboardText(JSON.stringify(plan.manifest, null, 2));
      toast('success', '已复制完整 Manifest JSON。');
    } catch {
      toast('error', '复制到剪贴板失败。');
    }
  }

  async function handleDenyPlan(planId: string) {
    if (busyId) return;
    setBusyId(`plan:${planId}`);
    setError('');
    try {
      const res = await db!.request({ kind: 'sandbox', operation: { action: 'denyPlan', planId } });
      if (res.kind === 'sandboxes') {
        setState(res);
        toast('info', '已拒绝该数据切片计划。');
      }
    } catch (e) {
      setError(message(e));
    } finally {
      setBusyId(undefined);
    }
  }

  async function handleCreate() {
    if (!sourceProfileId || busyId) return;
    const parsedPort = portText.trim() ? Number(portText.trim()) : undefined;
    if (parsedPort !== undefined && (!Number.isInteger(parsedPort) || parsedPort < 1024 || parsedPort > 65535)) {
      setError('端口需为 1024–65535 之间的整数。');
      return;
    }
    setBusyId('create');
    setError('');
    try {
      const res = await db!.request({
        kind: 'sandbox',
        operation: {
          action: 'create',
          sourceProfileId,
          name: name.trim() || undefined,
          image: image.trim() || undefined,
          port: parsedPort,
          cloneSchema,
        },
      });
      if (res.kind === 'sandboxes') {
        setState(res);
        setShowCreate(false);
        setName('');
        setImage('');
        setPortText('');
        await refreshProfiles();
        if (res.schemaCloneSummary?.error) {
          toast('info', '本地容器已创建并注册，但结构克隆未完全成功，请在卡片中查看详情。');
        } else if (res.schemaCloneSummary?.warnings.length) {
          toast('info', `本地 DB 库已就绪，克隆结构时有 ${res.schemaCloneSummary.warnings.length} 条告警。`);
        } else {
          toast('success', '本地 DB 库已创建并注册到数据库连接列表。');
        }
      }
    } catch (e) {
      setError(message(e));
    } finally {
      setBusyId(undefined);
    }
  }

  async function handleAction(id: string, action: 'start' | 'stop' | 'restart' | 'cloneSchema') {
    if (busyId) return;
    setBusyId(`${action}:${id}`);
    setError('');
    try {
      const res = await db!.request({ kind: 'sandbox', operation: { action, id } });
      if (res.kind === 'sandboxes') {
        setState(res);
        if (action === 'cloneSchema') {
          if (res.schemaCloneSummary?.error) {
            toast('error', res.schemaCloneSummary.error);
          } else {
            toast('success', '已重新克隆线上结构到本地 DB 库。');
          }
        }
      }
    } catch (e) {
      setError(message(e));
    } finally {
      setBusyId(undefined);
    }
  }

  async function handleSnapshot(id: string, action: 'createSnapshot' | 'restoreSnapshot' | 'deleteSnapshot', targetName: string) {
    const trimmed = targetName.trim();
    if (!trimmed || busyId) return;
    setBusyId(`${action}:${id}`);
    setError('');
    try {
      const res = await db!.request({ kind: 'sandbox', operation: { action, id, name: trimmed } });
      if (res.kind === 'sandboxes') {
        setState(res);
        if (action === 'createSnapshot') {
          setSnapName('');
          toast('success', `已创建本地快照「${trimmed}」。`);
        } else if (action === 'restoreSnapshot') {
          setConfirmRestoreKey(undefined);
          toast('success', `已秒级恢复到快照「${trimmed}」。`);
        } else {
          toast('info', `已删除快照「${trimmed}」。`);
        }
      }
    } catch (e) {
      setError(message(e));
    } finally {
      setBusyId(undefined);
    }
  }

  async function handleRemove(id: string) {
    if (busyId) return;
    setBusyId(`remove:${id}`);
    setError('');
    try {
      const res = await db!.request({ kind: 'sandbox', operation: { action: 'remove', id, removeVolume } });
      if (res.kind === 'sandboxes') {
        setState(res);
        setConfirmRemoveId(undefined);
        setRemoveVolume(false);
        await refreshProfiles();
        toast('info', '已销毁托管本地 DB 库并移除对应连接。');
      }
    } catch (e) {
      setError(message(e));
    } finally {
      setBusyId(undefined);
    }
  }

  async function copyUrl(url: string) {
    try {
      await writeClipboardText(url);
      toast('success', '已复制本地 DATABASE_URL。');
    } catch {
      toast('error', '复制到剪贴板失败。');
    }
  }

  async function copyPromptTemplate(kind: 'bootstrap' | 'augment') {
    const activeSource = sourceProfiles.find(p => p.id === sourceProfileId)?.name ?? sourceProfiles[0]?.name;
    const activeSandbox = sandboxes[0]?.name;
    const text = kind === 'bootstrap' ? buildBootstrapPrompt(activeSource) : buildAugmentPrompt(activeSandbox);
    try {
      await writeClipboardText(text);
      setCopiedTemplate(kind);
      setTimeout(() => setCopiedTemplate(cur => (cur === kind ? undefined : cur)), 2000);
      toast('success', kind === 'bootstrap' ? '已复制最小启动环境提示词模板。' : '已复制 Bug 增量复现提示词模板。');
    } catch {
      toast('error', '复制到剪贴板失败。');
    }
  }

  const sandboxes = state?.sandboxes ?? [];
  const plans = state?.plans ?? [];
  const pendingCount = plans.filter(p => p.status === 'pending' || p.status === 'running').length;
  const dockerReady = state?.dockerState === 'ready';

  return (
    <Dialog
      title="本地 DB 库（Docker PG）"
      onClose={() => { if (!busyId) close(); }}
      footer={
        <>
          <button type="button" className="btn btn-secondary" disabled={!!busyId || loading} onClick={() => void load()}>
            <Icon name="refresh" size={14} />刷新状态
          </button>
          {sourceProfiles.length > 0 && (
            <button
              type="button"
              className="btn btn-secondary"
              disabled={!!busyId || !dockerReady}
              onClick={() => { setActiveTab('instances'); setShowCreate(v => !v); }}
            >
              <Icon name="plus" size={14} />{showCreate ? '收起新建表单' : '新建本地 DB 库'}
            </button>
          )}
          <button type="button" className="btn btn-primary" disabled={!!busyId} onClick={close}>完成</button>
        </>
      }
    >
      <div className="db-sandbox-dialog">
        {state && state.dockerState !== 'ready' && (
          <Notice tone="error">{state.dockerMessage || 'Docker 当前不可用，请先启动 Docker Desktop / OrbStack / Colima。'}</Notice>
        )}
        {error && <Notice tone="error">{error}</Notice>}

        <div className="db-sandbox-tabs" role="tablist" aria-label="本地 DB 库分区">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'instances'}
            aria-pressed={activeTab === 'instances'}
            onClick={() => setActiveTab('instances')}
          >
            本地实例 ({sandboxes.length})
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'plans'}
            aria-pressed={activeTab === 'plans'}
            onClick={() => setActiveTab('plans')}
          >
            切片计划 ({plans.length}){pendingCount > 0 && <span className="db-sandbox-tab-alert">待处理 {pendingCount}</span>}
          </button>
        </div>

        <section className="db-sandbox-prompts" aria-label="外部 AI 提示词模板">
          <div>
            <strong>外部 AI 提示词模板</strong>
            <span className="db-sandbox-meta">复制后直接发给外部 Code Agent，自动分析代码并提交数据切片</span>
          </div>
          <div className="db-sandbox-prompt-actions">
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => void copyPromptTemplate('bootstrap')}>
              {copiedTemplate === 'bootstrap' ? '已复制最小环境模板' : '复制最小环境提示词'}
            </button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => void copyPromptTemplate('augment')}>
              {copiedTemplate === 'augment' ? '已复制增量复现模板' : '复制 Bug 增量提示词'}
            </button>
          </div>
        </section>

        {activeTab === 'plans' && (
          plans.length === 0 ? (
            <div className="db-sandbox-empty">
              <p>还没有 AI 提交的数据切片计划。可以点击上方「复制最小环境提示词」发给外部 Code Agent。</p>
            </div>
          ) : (
            <section className="db-slice-plans" aria-label="AI 数据切片计划">
              {plans.map(plan => (
                <SlicePlanCard
                  key={plan.id}
                  plan={plan}
                  busy={busyId === `plan:${plan.id}`}
                  onApprove={(id, res) => void handleApprovePlan(id, res)}
                  onRetry={(id, img, res) => void handleRetryPlan(id, img, res)}
                  onDeny={id => void handleDenyPlan(id)}
                  onCopyManifest={p => void handleCopyManifest(p)}
                />
              ))}
            </section>
          )
        )}

        {activeTab === 'instances' && showCreate && (
          <section className="db-sandbox-create" aria-label="新建本地 DB 库">
            <h3>从已有连接创建本地 Docker PG</h3>
            <fieldset className="db-form" disabled={!!busyId || !dockerReady}>
              <label className="db-wide">
                源数据库连接（只读克隆结构）
                <select className="input" value={sourceProfileId} onChange={e => setSourceProfileId(e.target.value)}>
                  {sourceProfiles.map(p => (
                    <option key={p.id} value={p.id}>{p.name} · {p.database} ({p.host}:{p.port})</option>
                  ))}
                </select>
              </label>
              <label>
                本地 DB 库名称
                <input className="input" placeholder="留空自动按源连接命名" value={name} onChange={e => setName(e.target.value)} />
              </label>
              <label>
                本机端口
                <input className="input" type="number" min="1024" max="65535" placeholder="留空自动分配 (54330+)" value={portText} onChange={e => setPortText(e.target.value)} />
              </label>
              <label className="db-wide">
                自定义 Docker 镜像（可选）
                <input className="input" placeholder="留空自动匹配源库 PG 主版本，如 pgvector/pgvector:pg16" value={image} onChange={e => setImage(e.target.value)} />
              </label>
              <label className="db-check">
                <input type="checkbox" checked={cloneSchema} onChange={e => setCloneSchema(e.target.checked)} />
                创建后立即在容器内用 pg_dump --schema-only 克隆完整结构
              </label>
            </fieldset>
            <div className="db-sandbox-create-actions">
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={!!busyId || !dockerReady || !sourceProfileId}
                onClick={() => void handleCreate()}
              >
                {busyId === 'create' ? '正在创建容器并克隆结构…' : '创建并注册到本地连接'}
              </button>
            </div>
          </section>
        )}

        {activeTab === 'instances' && (loading && !state ? (
          <p role="status" className="db-sandbox-muted">正在检查托管 Docker PG 状态…</p>
        ) : sandboxes.length === 0 ? (
          <div className="db-sandbox-empty">
            <p>{sourceProfiles.length ? '还没有托管的本地 DB 库。可以从上面的源连接一键拉起本地 Docker PG，或由外部 Code Agent 通过 MCP 提交数据切片计划。' : '请先在数据库页面至少保存一个 PostgreSQL 源连接。'}</p>
          </div>
        ) : (
          <div className="db-sandbox-list">
            {sandboxes.map(item => {
              const isBusy = busyId?.endsWith(`:${item.id}`) ?? false;
              const historyOpen = expandedHistoryId === item.id;
              const historyEntries = historyBySandbox[item.id] ?? [];
              const snapOpen = expandedSnapId === item.id;
              return (
                <article key={item.id} className="db-sandbox-card">
                  <header className="db-sandbox-card-head">
                    <div>
                      <strong>{item.name}</strong>
                      <span className="db-sandbox-meta">源库：{item.sourceName} · 镜像：<code>{item.image}</code></span>
                    </div>
                    <span className="db-state" data-state={stateTone(item.runtimeState)}>{stateLabel[item.runtimeState]}</span>
                  </header>
                  <div className="db-sandbox-info">
                    <code>127.0.0.1:{item.port}/{item.database}</code>
                    <span>容器：{item.containerName}</span>
                    <span>最近结构克隆：{formatTime(item.lastSchemaSyncAt)}</span>
                  </div>
                  {item.lastSchemaError && <Notice tone="error">{item.lastSchemaError}</Notice>}
                  {item.schemaWarnings && item.schemaWarnings.length > 0 && (
                    <details className="db-sandbox-warnings">
                      <summary>结构克隆包含 {item.schemaWarnings.length} 条告警（常见原因：缺少自定义扩展，可更换镜像后重建）</summary>
                      <pre>{item.schemaWarnings.join('\n')}</pre>
                    </details>
                  )}
                  {(item.runtimeState === 'running' || item.runtimeState === 'stopped') && (
                    <div className="db-sandbox-primary-actions">
                      {item.runtimeState === 'running' ? (
                        <>
                          {onSelectProfile && (
                            <button
                              type="button"
                              className="btn btn-primary btn-sm"
                              disabled={!!busyId}
                              onClick={() => { onSelectProfile(item.registeredProfileId); close(); }}
                            >
                              打开本地库
                            </button>
                          )}
                          <button type="button" className="btn btn-secondary btn-sm" disabled={!!busyId} onClick={() => void copyUrl(item.connectionUrl)}>
                            复制连接串
                          </button>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            disabled={!!busyId}
                            onClick={() => void handleAction(item.id, 'cloneSchema')}
                          >
                            {busyId === `cloneSchema:${item.id}` ? '克隆中…' : '重克隆结构'}
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-sm"
                            disabled={!!busyId}
                            onClick={() => void handleAction(item.id, 'stop')}
                          >
                            {isBusy && busyId?.startsWith('stop:') ? '停止中…' : '停止'}
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          disabled={!!busyId || !dockerReady}
                          onClick={() => void handleAction(item.id, 'start')}
                        >
                          {isBusy && busyId?.startsWith('start:') ? '启动中…' : '启动容器'}
                        </button>
                      )}
                    </div>
                  )}

                  <div className="db-sandbox-secondary-actions">
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      disabled={!!busyId}
                      onClick={() => void toggleHistory(item.id)}
                    >
                      {historyOpen ? '收起切片历史' : '切片历史'}
                    </button>

                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      disabled={!!busyId}
                      onClick={() => { setExpandedSnapId(snapOpen ? undefined : item.id); setConfirmRestoreKey(undefined); }}
                    >
                      {snapOpen ? '收起快照' : `快照 (${item.snapshots.length})`}
                    </button>

                    {confirmRemoveId === item.id ? (
                      <div className="db-sandbox-confirm">
                        <label>
                          <input type="checkbox" checked={removeVolume} onChange={e => setRemoveVolume(e.target.checked)} />
                          同时删除数据卷
                        </label>
                        <button type="button" className="btn btn-danger btn-sm" disabled={!!busyId} onClick={() => void handleRemove(item.id)}>
                          {isBusy ? '销毁中…' : '确认销毁'}
                        </button>
                        <button type="button" className="btn btn-ghost btn-sm" disabled={!!busyId} onClick={() => { setConfirmRemoveId(undefined); setRemoveVolume(false); }}>
                          取消
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm db-sandbox-remove-btn"
                        disabled={!!busyId}
                        onClick={() => { setConfirmRemoveId(item.id); setRemoveVolume(false); }}
                      >
                        销毁
                      </button>
                    )}
                  </div>

                  {snapOpen && (
                    <div className="db-slice-history" aria-label="本地快照">
                      <div className="db-snap-create">
                        <input
                          className="input"
                          placeholder="输入快照名，如 base-dev 或 bug-4821"
                          value={snapName}
                          disabled={!!busyId || item.runtimeState !== 'running'}
                          onChange={e => setSnapName(e.target.value)}
                          onKeyDown={e => {
                            if (e.key === 'Enter' && snapName.trim() && item.runtimeState === 'running') {
                              e.preventDefault();
                              void handleSnapshot(item.id, 'createSnapshot', snapName);
                            }
                          }}
                        />
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          disabled={!!busyId || item.runtimeState !== 'running' || !snapName.trim()}
                          onClick={() => void handleSnapshot(item.id, 'createSnapshot', snapName)}
                        >
                          {busyId === `createSnapshot:${item.id}` ? '创建中…' : '创建快照'}
                        </button>
                      </div>
                      {item.snapshots.length === 0 ? (
                        <p className="db-sandbox-muted">暂无本地快照。创建基线快照后，复现 Bug 改脏数据可随时秒级回滚。</p>
                      ) : (
                        <ul className="db-snap-list">
                          {item.snapshots.map(snap => {
                            const key = `${item.id}:${snap.name}`;
                            return (
                              <li key={snap.name}>
                                <div>
                                  <code>{snap.name}</code>
                                  <span className="db-sandbox-meta">{formatTime(snap.createdAt)}</span>
                                </div>
                                <div className="db-snap-actions">
                                  {confirmRestoreKey === key ? (
                                    <>
                                      <button
                                        type="button"
                                        className="btn btn-primary btn-sm"
                                        disabled={!!busyId}
                                        onClick={() => void handleSnapshot(item.id, 'restoreSnapshot', snap.name)}
                                      >
                                        {busyId === `restoreSnapshot:${item.id}` ? '恢复中…' : '确认覆盖恢复'}
                                      </button>
                                      <button
                                        type="button"
                                        className="btn btn-ghost btn-sm"
                                        disabled={!!busyId}
                                        onClick={() => setConfirmRestoreKey(undefined)}
                                      >
                                        取消
                                      </button>
                                    </>
                                  ) : (
                                    <>
                                      <button
                                        type="button"
                                        className="btn btn-secondary btn-sm"
                                        disabled={!!busyId || item.runtimeState !== 'running'}
                                        onClick={() => setConfirmRestoreKey(key)}
                                      >
                                        恢复
                                      </button>
                                      <button
                                        type="button"
                                        className="btn btn-ghost btn-sm"
                                        disabled={!!busyId}
                                        onClick={() => void handleSnapshot(item.id, 'deleteSnapshot', snap.name)}
                                      >
                                        删除
                                      </button>
                                    </>
                                  )}
                                </div>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </div>
                  )}

                  {historyOpen && (
                    <div className="db-slice-history">
                      {historyEntries.length === 0 ? (
                        <p className="db-sandbox-muted">尚未通过 AI 数据切片导入过数据。</p>
                      ) : (
                        historyEntries.map(entry => (
                          <div key={entry.id} className="db-slice-history-item">
                            <div className="db-slice-history-head">
                              <span className="db-sandbox-badge">{entry.mode === 'bootstrap' ? '冷启动' : '增量'}</span>
                              <strong>{entry.purpose}</strong>
                              <span className="db-sandbox-meta">{formatTime(entry.createdAt)} · 写入 {entry.totalWritten}/{entry.totalFetched} 行</span>
                            </div>
                            <div className="db-slice-report-tables">
                              {entry.tables.map(t => (
                                <span key={`${t.schema}.${t.name}`} className="db-slice-tag">
                                  {t.schema}.{t.name}{t.role === 'parent' ? ' (父)' : ''}: {t.writtenRows}
                                </span>
                              ))}
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        ))}
      </div>
    </Dialog>
  );
}
