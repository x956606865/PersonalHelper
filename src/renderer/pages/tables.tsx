import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { newTableEntityId, tableIcons } from '../../contracts/tables';
import type {
  TableCommand,
  TableDocument,
  TableHistoryState,
  TableIcon,
  TableRow,
  TableSummary,
  ViewKind,
} from '../../contracts/tables';
import { applyTableCommand, countDescendantRows } from '../../core/tables-commands';
import { projectTableView } from '../../core/tables-projection';
import type { Navigate } from '../app';
import { Icon } from '../components/icon';
import { Dialog, LoadError, Skeleton, useAction, useToast } from '../components/ui';
import { api, errorText } from '../lib/bridge';
import { useLive } from '../lib/live';
import { TablesBoard } from './tables-board';
import { TablesDrawer } from './tables-drawer';
import { TablesGrid } from './tables-grid';
import type { GridCellCoord } from './tables-grid';
import { TablesToolbar } from './tables-toolbar';
import type { ColumnDialogOpenRequest } from './tables-toolbar';
import './tables.css';

const SIDEBAR_STORAGE_KEY = 'reipanel.tables.sidebar';

function readSidebarOpen(): boolean {
  try {
    return localStorage.getItem(SIDEBAR_STORAGE_KEY) !== 'closed';
  } catch {
    return true;
  }
}

export function TablesPage({
  requestedTableId,
  navigate,
}: {
  requestedTableId?: string;
  navigate: Navigate;
}) {
  const tablesClient = api.tables!;
  const [sidebarOpen, setSidebarOpen] = useState(readSidebarOpen);
  const [sidebarFilter, setSidebarFilter] = useState('');
  const [selectedTableId, setSelectedTableId] = useState<string | undefined>(requestedTableId);
  const [activeViewId, setActiveViewId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [drawerRowId, setDrawerRowId] = useState<string | null>(null);
  const [activeCell, setActiveCell] = useState<GridCellCoord | null>(null);
  const [editingCell, setEditingCell] = useState<GridCellCoord | null>(null);

  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [editingMeta, setEditingMeta] = useState<TableSummary | null>(null);
  const [deletingTable, setDeletingTable] = useState<TableSummary | null>(null);
  const [addingViewOpen, setAddingViewOpen] = useState(false);
  const [columnDialogRequest, setColumnDialogRequest] = useState<ColumnDialogOpenRequest | null>(null);
  const [pendingCascadeDelete, setPendingCascadeDelete] = useState<{
    row: TableRow;
    descendantCount: number;
  } | null>(null);
  const [historyState, setHistoryState] = useState<TableHistoryState>({ canUndo: false, canRedo: false });

  const { run, pending } = useAction();
  const toast = useToast();

  useEffect(() => {
    if (requestedTableId) setSelectedTableId(requestedTableId);
  }, [requestedTableId]);

  const listState = useLive(() => tablesClient.list(), [tablesClient.subscribe], []);
  const projectsState = useLive(
    () => api.projects.list({ status: 'active', category: null, limit: 200 }),
    [(l) => api.projects.subscribe(l)],
    [],
  );

  const summaries = listState.data ?? [];
  const effectiveTableId = useMemo(() => {
    if (selectedTableId && summaries.some((s) => s.id === selectedTableId)) return selectedTableId;
    return summaries[0]?.id;
  }, [selectedTableId, summaries]);

  const mutationSeqRef = useRef(0);
  const [optimisticDoc, setOptimisticDoc] = useState<TableDocument | null>(null);
  const latestDocRef = useRef<TableDocument | null>(null);
  const inFlightRef = useRef(0);
  const mutationQueueRef = useRef<Promise<void>>(Promise.resolve());

  const docState = useLive(
    async () => {
      if (!effectiveTableId) return { ok: true as const, value: null as TableDocument | null };
      const seqBeforeRead = mutationSeqRef.current;
      const [res, histRes] = await Promise.all([
        tablesClient.get(effectiveTableId),
        tablesClient.history(effectiveTableId),
      ]);
      if (res.ok && seqBeforeRead === mutationSeqRef.current && inFlightRef.current === 0) {
        latestDocRef.current = res.value;
        setOptimisticDoc(res.value);
        if (histRes.ok) setHistoryState(histRes.value);
      }
      return res;
    },
    [tablesClient.subscribe],
    [effectiveTableId],
  );

  const doc = optimisticDoc;

  useEffect(() => {
    setSearchQuery('');
    setDrawerRowId(null);
    setActiveCell(null);
    setEditingCell(null);
    setPendingCascadeDelete(null);
    setHistoryState({ canUndo: false, canRedo: false });
    if (!effectiveTableId) {
      latestDocRef.current = null;
      setOptimisticDoc(null);
    }
  }, [effectiveTableId]);

  const activeView = useMemo(() => {
    if (!doc) return null;
    return doc.views.find((v) => v.id === activeViewId) ?? doc.views[0] ?? null;
  }, [doc, activeViewId]);

  const projection = useMemo(() => {
    if (!doc || !activeView) return null;
    return projectTableView(doc, activeView, searchQuery);
  }, [doc, activeView, searchQuery]);

  const drawerRow = useMemo(() => {
    if (!doc || !drawerRowId) return null;
    return doc.rows.find((r) => r.id === drawerRowId) ?? null;
  }, [doc, drawerRowId]);

  const toggleSidebar = (open: boolean) => {
    setSidebarOpen(open);
    try {
      localStorage.setItem(SIDEBAR_STORAGE_KEY, open ? 'open' : 'closed');
    } catch {
      /* ignore local preference error */
    }
  };

  const executeCommand = useCallback((rawCommand: TableCommand, opts?: { notifyLeafDelete?: boolean }) => {
    const current = latestDocRef.current;
    if (!current) return;
    const command: TableCommand =
      rawCommand.kind === 'row.add' && !rawCommand.id
        ? { ...rawCommand, id: newTableEntityId() }
        : rawCommand.kind === 'column.add' && !rawCommand.id
          ? { ...rawCommand, id: newTableEntityId() }
          : rawCommand.kind === 'view.add' && !rawCommand.id
            ? { ...rawCommand, id: newTableEntityId() }
            : rawCommand.kind === 'column.addOption' && !rawCommand.optionId
              ? { ...rawCommand, optionId: newTableEntityId() }
              : rawCommand;
    const local = applyTableCommand(current, command, new Date().toISOString());
    if (!local.ok) {
      toast('error', errorText(local.error));
      return;
    }
    const prevIds = command.kind === 'row.add' ? new Set(current.rows.map((r) => r.id)) : null;
    mutationSeqRef.current += 1;
    latestDocRef.current = local.value;
    setOptimisticDoc(local.value);
    setHistoryState({ canUndo: true, canRedo: false });

    if (command.kind === 'row.delete') {
      const remainingIds = new Set(local.value.rows.map((r) => r.id));
      setDrawerRowId((cur) => (cur && !remainingIds.has(cur) ? null : cur));
      setActiveCell((cur) => (cur && !remainingIds.has(cur.rowId) ? null : cur));
      setEditingCell(null);
      if (opts?.notifyLeafDelete) {
        toast('info', '已删除条目（可按 ⌘Z 撤销）');
      }
    }

    if (command.kind === 'row.add' && prevIds && activeView?.kind === 'table') {
      const added = local.value.rows.find((r) => !prevIds.has(r.id));
      if (added) {
        setActiveCell({ rowId: added.id, columnId: 'title' });
        if (!command.title) setEditingCell({ rowId: added.id, columnId: 'title' });
      }
    }

    const tableId = current.id;
    inFlightRef.current += 1;
    const job = mutationQueueRef.current.then(async () => {
      try {
        const result = await tablesClient.apply(tableId, command);
        if (!result.ok) {
          toast('error', errorText(result.error));
          docState.reload();
          return;
        }
        if (inFlightRef.current === 1 && latestDocRef.current?.id === tableId) {
          latestDocRef.current = result.value;
          setOptimisticDoc(result.value);
          const histRes = await tablesClient.history(tableId);
          if (histRes.ok && latestDocRef.current?.id === tableId) {
            setHistoryState(histRes.value);
          }
        }
      } catch {
        docState.reload();
      } finally {
        inFlightRef.current = Math.max(0, inFlightRef.current - 1);
      }
    });
    mutationQueueRef.current = job.then(() => undefined, () => undefined);
  }, [activeView?.kind, docState, tablesClient, toast]);

  const dispatchCommand = useCallback((rawCommand: TableCommand) => {
    const current = latestDocRef.current;
    if (!current) return;
    if (rawCommand.kind === 'row.delete') {
      const targetRow = current.rows.find((r) => r.id === rawCommand.rowId);
      if (!targetRow) return;
      const descendantCount = countDescendantRows(current.rows, targetRow.id);
      if (descendantCount > 0) {
        setPendingCascadeDelete({ row: targetRow, descendantCount });
        return;
      }
      executeCommand(rawCommand, { notifyLeafDelete: true });
      return;
    }
    executeCommand(rawCommand);
  }, [executeCommand]);

  const handleUndo = useCallback(() => {
    const current = latestDocRef.current;
    if (!current || !historyState.canUndo) return;
    const tableId = current.id;
    mutationSeqRef.current += 1;
    inFlightRef.current += 1;
    setEditingCell(null);
    const job = mutationQueueRef.current.then(async () => {
      try {
        const res = await tablesClient.undo(tableId);
        const histRes = await tablesClient.history(tableId);
        if (!res.ok) {
          toast('error', errorText(res.error));
          return;
        }
        if (latestDocRef.current?.id === tableId) {
          latestDocRef.current = res.value;
          setOptimisticDoc(res.value);
          if (histRes.ok) setHistoryState(histRes.value);
        }
      } catch {
        docState.reload();
      } finally {
        inFlightRef.current = Math.max(0, inFlightRef.current - 1);
      }
    });
    mutationQueueRef.current = job.then(() => undefined, () => undefined);
  }, [docState, historyState.canUndo, tablesClient, toast]);

  const handleRedo = useCallback(() => {
    const current = latestDocRef.current;
    if (!current || !historyState.canRedo) return;
    const tableId = current.id;
    mutationSeqRef.current += 1;
    inFlightRef.current += 1;
    setEditingCell(null);
    const job = mutationQueueRef.current.then(async () => {
      try {
        const res = await tablesClient.redo(tableId);
        const histRes = await tablesClient.history(tableId);
        if (!res.ok) {
          toast('error', errorText(res.error));
          return;
        }
        if (latestDocRef.current?.id === tableId) {
          latestDocRef.current = res.value;
          setOptimisticDoc(res.value);
          if (histRes.ok) setHistoryState(histRes.value);
        }
      } catch {
        docState.reload();
      } finally {
        inFlightRef.current = Math.max(0, inFlightRef.current - 1);
      }
    });
    mutationQueueRef.current = job.then(() => undefined, () => undefined);
  }, [docState, historyState.canRedo, tablesClient, toast]);

  // TABLE-R15: Global ⌘Z / ⇧⌘Z table undo/redo when focus is outside native text inputs.
  useEffect(() => {
    if (!effectiveTableId) return;
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.isComposing) return;
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.key.toLowerCase() !== 'z') return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      e.preventDefault();
      if (e.shiftKey) void handleRedo();
      else void handleUndo();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [effectiveTableId, handleRedo, handleUndo]);

  const projectMap = useMemo(() => {
    return new Map((projectsState.data?.items ?? []).map((p) => [p.id, p.name]));
  }, [projectsState.data]);

  const groupedSidebar = useMemo(() => {
    const q = sidebarFilter.trim().toLowerCase();
    const filtered = q
      ? summaries.filter((s) => s.name.toLowerCase().includes(q) || (s.group ?? '').toLowerCase().includes(q))
      : summaries;
    const byGroup = new Map<string, TableSummary[]>();
    const ungrouped: TableSummary[] = [];
    for (const item of filtered) {
      if (item.group) {
        const list = byGroup.get(item.group) ?? [];
        list.push(item);
        byGroup.set(item.group, list);
      } else {
        ungrouped.push(item);
      }
    }
    return { groups: [...byGroup.entries()], ungrouped };
  }, [summaries, sidebarFilter]);

  const activeSummary = summaries.find((s) => s.id === effectiveTableId) ?? null;
  const linkedProjectName = doc?.projectId ? projectMap.get(doc.projectId) : undefined;

  return (
    <div className="page flush tbl-page">
      {sidebarOpen && (
        <aside className="tbl-sidebar" aria-label="表格目录">
          <div className="tbl-side-head">
            <span className="tbl-side-heading">表格空间</span>
            <div className="field-row">
              <button
                type="button"
                className="btn btn-ghost btn-icon btn-sm"
                aria-label="新建表格"
                title="新建表格"
                onClick={() => setCreateDialogOpen(true)}
              >
                <Icon name="plus" size={16} />
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-icon btn-sm subtle"
                aria-label="收起表格目录"
                title="收起表格目录"
                onClick={() => toggleSidebar(false)}
              >
                <Icon name="chevronLeft" size={16} />
              </button>
            </div>
          </div>

          {summaries.length > 3 && (
            <div className="tbl-side-search">
              <input
                type="search"
                className="input full"
                placeholder="筛选表格…"
                aria-label="筛选表格列表"
                value={sidebarFilter}
                onChange={(e) => setSidebarFilter(e.target.value)}
              />
            </div>
          )}

          <nav className="tbl-side-nav" aria-label="全部表格">
            {groupedSidebar.groups.map(([groupName, items]) => (
              <div key={groupName} className="tbl-side-group">
                <div className="tbl-side-group-label ellipsis">{groupName}</div>
                {items.map((item) => (
                  <SidebarTableButton
                    key={item.id}
                    item={item}
                    current={item.id === effectiveTableId}
                    onSelect={() => setSelectedTableId(item.id)}
                  />
                ))}
              </div>
            ))}
            {groupedSidebar.ungrouped.length > 0 && (
              <div className="tbl-side-group">
                {groupedSidebar.groups.length > 0 && <div className="tbl-side-group-label">未分组</div>}
                {groupedSidebar.ungrouped.map((item) => (
                  <SidebarTableButton
                    key={item.id}
                    item={item}
                    current={item.id === effectiveTableId}
                    onSelect={() => setSelectedTableId(item.id)}
                  />
                ))}
              </div>
            )}
          </nav>

          <div className="tbl-side-foot">
            <button
              type="button"
              className="btn btn-secondary btn-sm tbl-full-btn"
              onClick={() => setCreateDialogOpen(true)}
            >
              <Icon name="plus" size={14} />新建多层级表格
            </button>
          </div>
        </aside>
      )}

      <main className="tbl-main">
        {listState.error && <LoadError message={errorText(listState.error)} onRetry={listState.reload} />}
        {!listState.data && !listState.error && (
          <div className="tbl-pad"><Skeleton rows={4} /></div>
        )}

        {listState.data && summaries.length === 0 && (
          <div className="tbl-empty-state">
            {!sidebarOpen && (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => toggleSidebar(true)}
              >
                展开目录
              </button>
            )}
            <Icon name="table" size={40} className="muted" />
            <h2>还没有数据表格</h2>
            <p className="muted">创建一张多层级表格，用来舒适地整理订阅账单、采购比价、读书清单或任意日常计划。</p>
            <div className="field-row">
              <button type="button" className="btn btn-primary" onClick={() => setCreateDialogOpen(true)}>
                <Icon name="plus" size={16} />新建表格
              </button>
            </div>
          </div>
        )}

        {doc && activeView && projection && (
          <>
            <header className="tbl-head">
              <div className="tbl-head-top">
                <div className="tbl-title-group">
                  {!sidebarOpen && (
                    <button
                      type="button"
                      className="btn btn-ghost btn-icon btn-sm subtle"
                      aria-label="展开表格目录"
                      title="展开表格目录"
                      onClick={() => toggleSidebar(true)}
                    >
                      <Icon name="menu" size={16} />
                    </button>
                  )}
                  <span className="tbl-doc-icon">
                    <Icon name={doc.icon} size={20} />
                  </span>
                  <h1 className="tbl-doc-title ellipsis">{doc.name}</h1>
                  {doc.group && <span className="badge">{doc.group}</span>}
                  {doc.projectId && (
                    <button
                      type="button"
                      className="badge badge-accent tbl-proj-badge"
                      title="跳转到关联项目"
                      onClick={() => navigate({ page: 'projects', projectId: doc.projectId! })}
                    >
                      <Icon name="folder" size={12} />
                      <span>{linkedProjectName ?? '已关联项目'}</span>
                    </button>
                  )}
                </div>

                <div className="head-actions">
                  {activeSummary && (
                    <>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm subtle"
                        onClick={() => setEditingMeta(activeSummary)}
                      >
                        <Icon name="pencil" size={14} />表格设置
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm subtle"
                        disabled={Boolean(pending.dup)}
                        onClick={() =>
                          void run('dup', () => tablesClient.duplicate(doc.id), {
                            success: '已复制表格',
                          }).then((copy) => {
                            if (copy) setSelectedTableId(copy.id);
                          })
                        }
                      >
                        <Icon name="copy" size={14} />复制表
                      </button>
                      <button
                        type="button"
                        className="btn btn-ghost btn-icon btn-sm subtle"
                        aria-label="删除当前表格"
                        title="删除当前表格"
                        onClick={() => setDeletingTable(activeSummary)}
                      >
                        <Icon name="trash" size={14} />
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => dispatchCommand({ kind: 'row.add', parentId: null, title: '' })}
                  >
                    <Icon name="plus" size={14} />新建行
                  </button>
                </div>
              </div>

              <div className="tbl-views-row">
                <div className="tbl-tabs-scroll" role="tablist" aria-label="表格视图切换">
                  {doc.views.map((v) => {
                    const selected = v.id === activeView.id;
                    return (
                      <button
                        key={v.id}
                        type="button"
                        role="tab"
                        aria-selected={selected}
                        className={`tbl-view-tab${selected ? ' is-active' : ''}`}
                        onClick={() => setActiveViewId(v.id)}
                      >
                        <Icon name={v.kind === 'board' ? 'grid' : 'table'} size={14} />
                        <span>{v.name}</span>
                      </button>
                    );
                  })}
                  <button
                    type="button"
                    className="tbl-view-add"
                    aria-label="新建视图"
                    title="保存新的表格或看板视图"
                    onClick={() => setAddingViewOpen(true)}
                  >
                    <Icon name="plus" size={14} />视图
                  </button>
                </div>

                {doc.views.length > 1 && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-xs subtle"
                    onClick={() => dispatchCommand({ kind: 'view.delete', viewId: activeView.id })}
                  >
                    删除此视图
                  </button>
                )}
              </div>
            </header>

            <TablesToolbar
              doc={doc}
              view={activeView}
              projection={projection}
              searchQuery={searchQuery}
              historyState={historyState}
              columnDialogRequest={columnDialogRequest}
              onSearchChange={setSearchQuery}
              onCommand={dispatchCommand}
              onUndo={() => void handleUndo()}
              onRedo={() => void handleRedo()}
              onCopyText={(text, successMessage) => {
                void tablesClient.copyText(text).then((r) => {
                  if (r.ok) toast('success', successMessage);
                  else toast('error', errorText(r.error));
                });
              }}
            />

            <div className="tbl-workspace">
              <div className="tbl-canvas">
                {activeView.kind === 'board' ? (
                  <TablesBoard
                    doc={doc}
                    projection={projection}
                    selectedRowId={drawerRowId}
                    onCommand={dispatchCommand}
                    onOpenRow={(rowId) => setDrawerRowId(rowId)}
                  />
                ) : (
                  <TablesGrid
                    doc={doc}
                    view={activeView}
                    projection={projection}
                    selectedRowId={drawerRowId}
                    activeCell={activeCell}
                    editingCell={editingCell}
                    onFocusCell={(coord) => {
                      setEditingCell(null);
                      setActiveCell(coord);
                    }}
                    onStartEdit={(coord) => {
                      setActiveCell(coord);
                      setEditingCell(coord);
                    }}
                    onStopEdit={() => setEditingCell(null)}
                    onCommand={dispatchCommand}
                    onOpenRow={(rowId) => setDrawerRowId(rowId)}
                    onOpenLink={(url) => void tablesClient.openLink(url)}
                    onCopyText={(text) => {
                      void tablesClient.copyText(text).then((r) => {
                        if (r.ok) toast('success', '已复制单元格内容');
                        else toast('error', errorText(r.error));
                      });
                    }}
                    onOpenColumnManager={(focusColumnId) =>
                      setColumnDialogRequest((cur) => ({
                        focusColumnId,
                        seq: (cur?.seq ?? 0) + 1,
                      }))
                    }
                  />
                )}
              </div>

              {drawerRow && (
                <TablesDrawer
                  doc={doc}
                  row={drawerRow}
                  onClose={() => setDrawerRowId(null)}
                  onSelectRow={(rowId) => setDrawerRowId(rowId)}
                  onCommand={dispatchCommand}
                  onOpenLink={(url) => void tablesClient.openLink(url)}
                />
              )}
            </div>
          </>
        )}
      </main>

      {createDialogOpen && (
        <TableMetaDialog
          mode="create"
          projects={projectsState.data?.items ?? []}
          onClose={() => setCreateDialogOpen(false)}
          onSubmit={(values) => {
            void run('createTable', () => tablesClient.create(values), { success: '已创建表格' }).then((created) => {
              if (created) {
                setSelectedTableId(created.id);
                setActiveViewId(created.views[0]?.id ?? null);
                setCreateDialogOpen(false);
              }
            });
          }}
        />
      )}

      {editingMeta && (
        <TableMetaDialog
          mode="edit"
          initial={editingMeta}
          projects={projectsState.data?.items ?? []}
          onClose={() => setEditingMeta(null)}
          onSubmit={(values) => {
            void run(
              'editMeta',
              () =>
                tablesClient.updateMeta({
                  tableId: editingMeta.id,
                  name: values.name,
                  icon: values.icon,
                  group: values.group ?? null,
                  projectId: values.projectId ?? null,
                }),
              { success: '已更新表格信息' },
            ).then((res) => {
              if (res) setEditingMeta(null);
            });
          }}
        />
      )}

      {deletingTable && (
        <Dialog
          title={`删除「${deletingTable.name}」？`}
          description="删除后该表格内的所有多层级行与视图将无法恢复。"
          onClose={() => setDeletingTable(null)}
          footer={
            <>
              <button type="button" className="btn btn-secondary" onClick={() => setDeletingTable(null)}>
                取消
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => {
                  const id = deletingTable.id;
                  void run('delTable', () => tablesClient.remove(id), { success: '已删除表格' }).then(() => {
                    setDeletingTable(null);
                  });
                }}
              >
                确认删除
              </button>
            </>
          }
        />
      )}

      {pendingCascadeDelete && (
        <Dialog
          title={`删除「${pendingCascadeDelete.row.title || '未命名条目'}」及其子项？`}
          description={`该条目下包含 ${pendingCascadeDelete.descendantCount} 个后代子条目，确认后将一并删除（删除后仍可通过 ⌘Z 撤销）。`}
          onClose={() => setPendingCascadeDelete(null)}
          footer={
            <>
              <button type="button" className="btn btn-secondary" onClick={() => setPendingCascadeDelete(null)}>
                取消
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => {
                  const rowId = pendingCascadeDelete.row.id;
                  const total = pendingCascadeDelete.descendantCount + 1;
                  setPendingCascadeDelete(null);
                  executeCommand({ kind: 'row.delete', rowId });
                  toast('info', `已级联删除 ${total} 项（可按 ⌘Z 撤销）`);
                }}
              >
                确认级联删除（共 {pendingCascadeDelete.descendantCount + 1} 项）
              </button>
            </>
          }
        />
      )}

      {addingViewOpen && doc && (
        <AddViewDialog
          onClose={() => setAddingViewOpen(false)}
          onCreate={(name, viewKind) => {
            const id = crypto.randomUUID();
            dispatchCommand({ kind: 'view.add', id, name, viewKind });
            setActiveViewId(id);
            setAddingViewOpen(false);
          }}
        />
      )}
    </div>
  );
}

function SidebarTableButton({
  item,
  current,
  onSelect,
}: {
  item: TableSummary;
  current: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      className="tbl-side-item"
      aria-current={current ? 'page' : undefined}
      onClick={onSelect}
    >
      <Icon name={item.icon} size={16} />
      <span className="grow ellipsis">{item.name}</span>
      <span className="tbl-side-count num">{item.rowCount}</span>
    </button>
  );
}

function TableMetaDialog({
  mode,
  initial,
  projects,
  onClose,
  onSubmit,
}: {
  mode: 'create' | 'edit';
  initial?: TableSummary;
  projects: ReadonlyArray<{ id: string; name: string }>;
  onClose: () => void;
  onSubmit: (values: {
    name: string;
    icon: TableIcon;
    group: string | null;
    projectId: string | null;
    template?: 'blank' | 'starter';
  }) => void;
}) {
  const [name, setName] = useState(initial?.name ?? '');
  const [icon, setIcon] = useState<TableIcon>(initial?.icon ?? 'table');
  const [group, setGroup] = useState(initial?.group ?? '');
  const [projectId, setProjectId] = useState(initial?.projectId ?? '');
  const [template, setTemplate] = useState<'blank' | 'starter'>('blank');

  const submit = () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    onSubmit({
      name: trimmed,
      icon,
      group: group.trim() || null,
      projectId: projectId || null,
      ...(mode === 'create' ? { template } : {}),
    });
  };

  return (
    <Dialog
      title={mode === 'create' ? '新建多层级表格' : '表格设置'}
      description="表格默认独立保存于个人空间，也可以按需关联到某个进行中的项目。"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={onClose}>取消</button>
          <button type="button" className="btn btn-primary" disabled={!name.trim()} onClick={submit}>
            {mode === 'create' ? '创建表格' : '保存设置'}
          </button>
        </>
      }
    >
      <div className="tbl-form-stack">
        <label className="field">
          <span className="field-label">表格名称</span>
          <input
            type="text"
            className="input full"
            placeholder="例如：家庭物品清单 / 年度订阅账单 / 读书笔记"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
          />
        </label>

        <div className="field">
          <span className="field-label">图标</span>
          <div className="field-row" role="group" aria-label="选择图标">
            {tableIcons.map((ic) => (
              <button
                key={ic}
                type="button"
                aria-label={ic}
                aria-pressed={icon === ic}
                className={`tbl-icon-choice${icon === ic ? ' active' : ''}`}
                onClick={() => setIcon(ic)}
              >
                <Icon name={ic} size={16} />
              </button>
            ))}
          </div>
        </div>

        <div className="tbl-form-two">
          <label className="field">
            <span className="field-label">目录分组（可选）</span>
            <input
              type="text"
              className="input full"
              placeholder="例如：个人日常 / 采购清单"
              value={group}
              onChange={(e) => setGroup(e.target.value)}
            />
          </label>

          <label className="field">
            <span className="field-label">关联项目（可选）</span>
            <select
              className="select full"
              value={projectId}
              onChange={(e) => setProjectId(e.target.value)}
            >
              <option value="">不关联（纯个人表格）</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          </label>
        </div>

        {mode === 'create' && (
          <div className="field">
            <span className="field-label">初始模板</span>
            <div className="segmented" role="group" aria-label="选择初始模板">
              <button
                type="button"
                aria-pressed={template === 'blank'}
                onClick={() => setTemplate('blank')}
              >
                精简空白表
              </button>
              <button
                type="button"
                aria-pressed={template === 'starter'}
                onClick={() => setTemplate('starter')}
              >
                带多层级示例数据
              </button>
            </div>
          </div>
        )}
      </div>
    </Dialog>
  );
}

function AddViewDialog({
  onClose,
  onCreate,
}: {
  onClose: () => void;
  onCreate: (name: string, kind: ViewKind) => void;
}) {
  const [name, setName] = useState('');
  const [kind, setKind] = useState<ViewKind>('table');

  const submit = () => {
    const trimmed = name.trim() || (kind === 'board' ? '看板视图' : '筛选视图');
    onCreate(trimmed, kind);
  };

  return (
    <Dialog
      title="新建视图"
      description="多个视图共享同一份底层行数据，但各自保存独立的筛选、排序、分组和隐藏列设置。"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={onClose}>取消</button>
          <button type="button" className="btn btn-primary" onClick={submit}>添加视图</button>
        </>
      }
    >
      <div className="tbl-form-stack">
        <label className="field">
          <span className="field-label">视图名称</span>
          <input
            type="text"
            className="input full"
            placeholder="例如：待评估项 / 按分类汇总 / 进度看板"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
          />
        </label>
        <div className="field">
          <span className="field-label">视图形态</span>
          <div className="segmented" role="group" aria-label="视图类型">
            <button type="button" aria-pressed={kind === 'table'} onClick={() => setKind('table')}>
              多层级表格
            </button>
            <button type="button" aria-pressed={kind === 'board'} onClick={() => setKind('board')}>
              分栏看板
            </button>
          </div>
        </div>
      </div>
    </Dialog>
  );
}
