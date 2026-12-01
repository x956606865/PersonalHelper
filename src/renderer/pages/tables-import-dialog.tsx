import { useMemo, useRef, useState } from 'react';
import { inspectDelimitedText } from '../../core/tables-import';
import { formatSaveTemplateRowLabel } from '../../core/tables-templates';
import { Icon } from '../components/icon';
import { Dialog } from '../components/ui';

export function ImportCsvDialog({
  currentTableName,
  onClose,
  onAppendToCurrent,
  onCreateNewTable,
}: {
  currentTableName: string;
  onClose: () => void;
  onAppendToCurrent: (csvText: string, hasHeader: boolean) => void;
  onCreateNewTable: (values: { name: string; csvText: string; hasHeader: boolean }) => void;
}) {
  const [mode, setMode] = useState<'append' | 'create'>('append');
  const [newTableName, setNewTableName] = useState('');
  const [csvText, setCsvText] = useState('');
  const [hasHeader, setHasHeader] = useState(true);
  const [fileName, setFileName] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const inspected = useMemo(() => inspectDelimitedText(csvText, 'auto', hasHeader), [csvText, hasHeader]);
  const parsedGrid = inspected.rows;
  const dataRowCount = inspected.dataRowCount;
  const overflowError = inspected.charLimitExceeded
    ? '文件超过单次导入 2 MB 大小上限，请拆分文件后再导入。'
    : inspected.overflowRowCount > 0
      ? `检测到共 ${(dataRowCount + inspected.overflowRowCount).toLocaleString('en-US')} 行数据，超过单次导入 5,000 行上限（超出 ${inspected.overflowRowCount.toLocaleString('en-US')} 行），请拆分文件后再导入。`
      : null;
  const colCount = parsedGrid.length > 0 ? Math.max(...parsedGrid.map((r) => r.length)) : 0;
  const previewHeaders = useMemo(() => {
    if (colCount === 0) return [];
    const limit = Math.min(colCount, 6);
    return hasHeader
      ? Array.from({ length: limit }, (_, i) => parsedGrid[0]?.[i]?.trim() || `列 ${i + 1}`)
      : Array.from({ length: limit }, (_, i) => (i === 0 ? '标题' : `字段 ${i}`));
  }, [colCount, hasHeader, parsedGrid]);
  const previewRows = useMemo(() => {
    const start = hasHeader ? 1 : 0;
    return parsedGrid.slice(start, start + 4);
  }, [hasHeader, parsedGrid]);

  const canSubmit =
    !overflowError && dataRowCount > 0 && (mode === 'append' || newTableName.trim().length > 0);

  const handleChooseFile = async (file: File | undefined) => {
    if (!file) return;
    const text = await file.text();
    setFileName(file.name);
    setCsvText(text.slice(0, 2_000_001));
    const baseName = file.name.replace(/\.(csv|tsv|txt)$/i, '').trim();
    if (baseName && !newTableName.trim()) {
      setNewTableName(baseName.slice(0, 80));
    }
  };

  const handleSubmit = () => {
    if (!canSubmit) return;
    if (mode === 'append') {
      onAppendToCurrent(csvText, hasHeader);
    } else {
      onCreateNewTable({
        name: newTableName.trim(),
        csvText,
        hasHeader,
      });
    }
  };

  return (
    <Dialog
      title="导入 CSV / TSV 数据"
      description="支持标准 CSV 与制表符分隔文本（含双引号转义、单元格换行及「层级」列父子树还原）。"
      closeLabel="关闭 CSV 导入"
      wide
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            取消
          </button>
          <button type="button" className="btn btn-primary" disabled={!canSubmit} onClick={handleSubmit}>
            {mode === 'append' ? `追加 ${dataRowCount} 行到当前表` : `创建新表并导入 ${dataRowCount} 行`}
          </button>
        </>
      }
    >
      <div className="tbl-form-stack">
        <div className="field">
          <span className="field-label">导入目标</span>
          <div className="segmented" role="group" aria-label="导入方式">
            <button
              type="button"
              aria-pressed={mode === 'append'}
              onClick={() => setMode('append')}
            >
              追加到「{currentTableName}」
            </button>
            <button
              type="button"
              aria-pressed={mode === 'create'}
              onClick={() => setMode('create')}
            >
              导入为新表格（自动推断列类型）
            </button>
          </div>
        </div>

        {mode === 'create' && (
          <label className="field">
            <span className="field-label">新表格名称</span>
            <input
              type="text"
              className="input full"
              aria-label="导入新表格名称"
              placeholder="例如：2026 年度账单汇总"
              value={newTableName}
              onChange={(e) => setNewTableName(e.target.value)}
            />
          </label>
        )}

        <div className="tbl-csv-source-bar">
          <input
            ref={fileInputRef}
            type="file"
            accept=".csv,.tsv,text/csv,text/tab-separated-values"
            className="sr-only"
            aria-label="选择 CSV 文件"
            onChange={(e) => {
              const file = e.target.files?.[0];
              void handleChooseFile(file);
              e.target.value = '';
            }}
          />
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => fileInputRef.current?.click()}
          >
            <Icon name="upload" size={14} />
            <span>选择 .csv / .tsv 文件</span>
          </button>
          {fileName && <span className="badge">{fileName}</span>}
          <div className="grow" />
          <label className="tbl-inline-check">
            <input
              type="checkbox"
              checked={hasHeader}
              onChange={(e) => setHasHeader(e.target.checked)}
            />
            <span>首行作为列标题（表头）</span>
          </label>
        </div>

        <label className="field">
          <span className="field-label">或直接粘贴 CSV / Excel 制表符文本</span>
          <textarea
            className="textarea tbl-csv-textarea"
            aria-label="CSV 文本内容"
            placeholder={'标题,分类,年度开销,核对完成\niCloud+ 2TB,云服务,¥816,是\n1Password,效率工具,¥258,是'}
            value={csvText}
            onChange={(e) => setCsvText(e.target.value)}
          />
        </label>

        {overflowError && (
          <p role="alert" className="danger-text">
            {overflowError}
          </p>
        )}

        {parsedGrid.length > 0 && (
          <div className="tbl-csv-preview" role="region" aria-label="CSV 解析预览">
            <div className="tbl-csv-preview-head">
              <span className="caption">
                已解析 <strong>{dataRowCount}</strong> 行数据 · <strong>{colCount}</strong> 列
                {colCount > 6 ? '（预览前 6 列）' : ''}
              </span>
            </div>
            {previewHeaders.length > 0 && previewRows.length > 0 && (
              <div className="tbl-csv-preview-scroll">
                <table className="tbl-csv-preview-table">
                  <thead>
                    <tr>
                      {previewHeaders.map((h, idx) => (
                        <th key={idx}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {previewRows.map((r, rIdx) => (
                      <tr key={rIdx}>
                        {previewHeaders.map((_, cIdx) => (
                          <td key={cIdx} className="ellipsis">
                            {r[cIdx] ?? ''}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}

export function SaveTemplateDialog({
  tableName,
  rowCount,
  onClose,
  onSave,
}: {
  tableName: string;
  rowCount: number;
  onClose: () => void;
  onSave: (values: { name: string; description: string | null; includeRows: boolean }) => void;
}) {
  const [name, setName] = useState(`${tableName} 模板`.slice(0, 60));
  const [description, setDescription] = useState('');
  const [includeRows, setIncludeRows] = useState(false);

  const submit = () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    onSave({
      name: trimmed,
      description: description.trim() || null,
      includeRows,
    });
  };

  return (
    <Dialog
      title="将当前表另存为模板"
      description="保存当前表的全部字段类型、单选/多选配色、父行汇总规则与多视图配置，方便日后一键复用。"
      closeLabel="关闭另存为模板"
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            取消
          </button>
          <button type="button" className="btn btn-primary" disabled={!name.trim()} onClick={submit}>
            保存模板
          </button>
        </>
      }
    >
      <div className="tbl-form-stack">
        <label className="field">
          <span className="field-label">模板名称</span>
          <input
            type="text"
            className="input full"
            aria-label="模板名称"
            placeholder="例如：月度家庭开销模板 / 外设比价模板"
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

        <label className="field">
          <span className="field-label">模板说明（可选）</span>
          <input
            type="text"
            className="input full"
            aria-label="模板说明"
            placeholder="简述适用场景，例如：含最低价汇总与候选状态看板"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </label>

        <label className="tbl-inline-check">
          <input
            type="checkbox"
            checked={includeRows}
            onChange={(e) => setIncludeRows(e.target.checked)}
          />
          <span>{formatSaveTemplateRowLabel(rowCount)}</span>
        </label>
      </div>
    </Dialog>
  );
}
