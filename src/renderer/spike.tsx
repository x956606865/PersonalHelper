import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { DiagnosticResult } from '../contracts/diagnostics';
import './style.css';

const diagnostics = window.reiPanel.mode === 'storage-spike' ? window.reiPanel.diagnostics : undefined;
if (!diagnostics) throw new Error('Storage spike preload is missing.');

function Diagnostics() {
  const [result, setResult] = useState<DiagnosticResult>();
  const [bridgeError, setBridgeError] = useState<string>();
  useEffect(() => {
    let active = true;
    diagnostics!.read().then((value) => { if (active) setResult(value); })
      .catch((error: unknown) => { if (active) setBridgeError(String(error)); });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    if (result) void diagnostics!.rendered().catch((error: unknown) => setBridgeError(String(error)));
  }, [result]);

  const report = result?.ok ? result.report : undefined;
  const passed = report?.checks.filter((check) => check.passed).length;
  return <main>
    <p className="eyebrow">reiPanel / TECHNICAL VALIDATION</p>
    <h1>存储链路验证</h1>
    <p className="intro">Electron → 受控 preload → 核心 Worker → better-sqlite3</p>
    {bridgeError && <div className="error" role="alert">界面通信失败：{bridgeError}</div>}
    {!result && !bridgeError && <p role="status">正在打开独立验证数据库…</p>}
    {result && !result.ok && <div className="error" role="alert">
      <strong>{result.error.code}</strong><p>{result.error.message}</p><p>保留原数据。处理原因后关闭并重开应用。</p>
    </div>}
    {report && <>
      <section className="summary" aria-label="验证结果">
        <strong>{passed === report.checks.length ? '验证通过' : '存在失败项目'}</strong>
        <span>{passed} / {report.checks.length} 项 · 第 {report.launchNumber} 次验证启动</span>
      </section>
      <dl className="environment">
        <div><dt>Electron / Node</dt><dd>{report.environment.electron} / {report.environment.node}</dd></div>
        <div><dt>better-sqlite3 / SQLite</dt><dd>{report.driverVersion} / {report.sqliteVersion}</dd></div>
        <div><dt>运行方式</dt><dd>{report.environment.packaged ? '已打包 .app' : '开发目录'} · {report.environment.arch} · Worker {report.threadId}</dd></div>
        <div><dt>数据库</dt><dd>{report.journalMode.toUpperCase()} · schema {report.schemaVersion}</dd></div>
      </dl>
      <ul className="checks">{report.checks.map((check) => <li key={check.name}>
        <span className={check.passed ? 'badge pass' : 'badge fail'}>{check.passed ? '通过' : '失败'}</span>
        <div><strong>{check.name}</strong><p>{check.detail}</p></div>
      </li>)}</ul>
      <section className="storage"><h2>独立验证数据</h2><code>{report.databasePath}</code>
        <p>关闭并重开应用，验证计数应继续增加。只保存诊断用数据，不含真实任务、env 或服务。</p>
      </section>
    </>}
    <footer>这是技术诊断页，正式产品界面与业务接口尚未实现。</footer>
  </main>;
}

createRoot(document.getElementById('root')!).render(<Diagnostics />);
