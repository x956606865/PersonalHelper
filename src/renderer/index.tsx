import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { TaskCoreInfo } from '../contracts/task-wire';
import type { Result } from '../contracts/result';
import type { TaskSmokeReport } from '../contracts/task-smoke';
import { runTaskDesktopSmoke } from '../examples/task-desktop-smoke';
import { runOrganizationDesktopSmoke } from '../examples/organization-desktop-smoke';
import { runSubtasksDesktopSmoke } from '../examples/subtasks-desktop-smoke';
import { runRecurrenceDesktopSmoke } from '../examples/recurrence-desktop-smoke';
import { runTaskNotesDesktopSmoke } from '../examples/task-notes-desktop-smoke';
import { runProjectResourcesDesktopSmoke } from '../examples/project-resources-desktop-smoke';
import { runCalendarEventsDesktopSmoke } from '../examples/calendar-events-desktop-smoke';
import { runScheduleDesktopSmoke } from '../examples/schedule-desktop-smoke';
import { runHolidaysDesktopSmoke } from '../examples/holidays-desktop-smoke';
import { runCalendarRecurrenceDesktopSmoke } from '../examples/calendar-recurrence-desktop-smoke';
import { runTodayOrderingDesktopSmoke } from '../examples/today-ordering-desktop-smoke';
import { runEnvDesktopSmoke } from '../examples/env-desktop-smoke';
import './style.css';

const bridge = window.reiPanel;
if (bridge.mode !== 'tasks') throw new Error('Task preload is missing.');
const taskBridge = bridge;
const { core, tasks, projects, taskLists, testing } = taskBridge;

function CoreDiagnostics() {
  const [info, setInfo] = useState<Result<TaskCoreInfo>>();
  const [count, setCount] = useState<number>();
  const [error, setError] = useState<string>();
  const [smoke, setSmoke] = useState<TaskSmokeReport>();
  useEffect(() => {
    let active = true;
    let requestNumber = 0;
    const refresh = () => {
      const sequence = ++requestNumber;
      void tasks.list({ status: 'all', includeArchived: true, limit: 200 }).then((result) => {
        if (!active || sequence !== requestNumber) return;
        if (result.ok) { setCount(result.value.items.length); setError(undefined); }
        else setError(result.error.message);
      });
    };
    const unsubscribes = [tasks.subscribe(refresh), projects.subscribe(refresh), taskLists.subscribe(refresh)];
    void core.info().then((value) => { if (active) setInfo(value); });
    refresh();
    if (testing) void (async () => {
      const ordinary = await runTaskDesktopSmoke(tasks, testing);
      if (!ordinary.passed) return ordinary;
      const organization = await runOrganizationDesktopSmoke(taskBridge, testing);
      if (!organization.passed) return { ...organization, checks: [...ordinary.checks, ...organization.checks] };
      const subtasks = await runSubtasksDesktopSmoke(tasks, testing);
      if (!subtasks.passed) return { ...subtasks, checks: [...ordinary.checks, ...organization.checks, ...subtasks.checks] };
      const recurrence = await runRecurrenceDesktopSmoke(tasks, testing);
      const prior = [...ordinary.checks, ...organization.checks, ...subtasks.checks, ...recurrence.checks];
      if (!recurrence.passed) return { ...recurrence, checks: prior };
      const notes = await runTaskNotesDesktopSmoke(tasks, taskBridge.taskNotes, testing);
      if (!notes.passed) return { ...notes, checks: [...prior, ...notes.checks] };
      const resources = await runProjectResourcesDesktopSmoke(taskBridge, testing);
      if (!resources.passed) return { ...resources, checks: [...prior, ...notes.checks, ...resources.checks] };
      const calendar = await runCalendarEventsDesktopSmoke(taskBridge, testing);
      const beforeSchedule = [...prior, ...notes.checks, ...resources.checks, ...calendar.checks];
      if (!calendar.passed) return { ...calendar, checks: beforeSchedule };
      const schedule = await runScheduleDesktopSmoke(taskBridge, testing);
      const beforeHolidays = [...beforeSchedule, ...schedule.checks];
      if (!schedule.passed) return { ...schedule, checks: beforeHolidays };
      const holidays = await runHolidaysDesktopSmoke(taskBridge, testing);
      const beforeRepeatedCalendar = [...beforeHolidays, ...holidays.checks];
      if (!holidays.passed) return { ...holidays, checks: beforeRepeatedCalendar };
      const repeatedCalendar = await runCalendarRecurrenceDesktopSmoke(taskBridge, testing);
      const beforeOrdering = [...beforeRepeatedCalendar, ...repeatedCalendar.checks];
      if (!repeatedCalendar.passed) return { ...repeatedCalendar, checks: beforeOrdering };
      const ordering = await runTodayOrderingDesktopSmoke(taskBridge, testing);
      const beforeEnv = [...beforeOrdering, ...ordering.checks];
      if (!ordering.passed) return { ...ordering, checks: beforeEnv };
      const env = await runEnvDesktopSmoke(taskBridge, testing);
      return { ...env, checks: [...beforeEnv, ...env.checks] };
    })().then((value) => { if (active) setSmoke(value); });
    return () => { active = false; for (const unsubscribe of unsubscribes) unsubscribe(); };
  }, []);
  useEffect(() => {
    // Report only after React commits the test result to this window's DOM.
    if (testing && smoke) void testing.report(smoke).catch((reason: unknown) => setError(String(reason)));
  }, [smoke]);
  return <main>
    <p className="eyebrow">reiPanel / CORE DEVELOPMENT</p>
    <h1>任务、项目与日程核心联调</h1>
    <p className="intro">任务、备注附件、子任务、重复、项目资源、手动日程、今日与日历查询、清单和 Inbox 已连接 SQLite 与桌面事件。当前页面用于开发验证。</p>
    {!info && <p role="status">正在打开任务数据库…</p>}
    {info && !info.ok && <div className="error" role="alert">{info.error.message}</div>}
    {error && <div className="error" role="alert">{error}</div>}
    {info?.ok && <>
      <section className="summary"><strong>任务核心已就绪</strong><span>schema {info.value.schemaVersion} · Worker {info.value.threadId}</span></section>
      <dl className="environment">
        <div><dt>SQLite</dt><dd>{info.value.sqliteVersion} · WAL</dd></div>
        <div><dt>已读取任务</dt><dd>{count ?? '…'} 条（最多显示前 200 条）</dd></div>
      </dl>
      <section className="storage"><h2>任务数据库</h2><code>{info.value.databasePath}</code></section>
      <p>UI 可通过 <code>window.reiPanel.tasks</code>、<code>taskNotes</code>、<code>projectContent</code>、<code>milestones</code>、<code>calendarEvents</code>、<code>schedule</code>、<code>holidays</code>、<code>projects</code> 和 <code>taskLists</code> 接入。业务界面由 UI 开发者继续实现。</p>
    </>}
    {testing && <section aria-label="自动化联调结果"><h2>第 {testing.run} 次启动 · {testing.role}</h2>
      {!smoke && <p>正在执行跨窗口调用…</p>}
      {smoke && <><strong>{smoke.passed ? '验证通过' : '验证失败'}</strong>
        <ul>{smoke.checks.map((check) => <li key={check}>{check}</li>)}</ul>{smoke.error && <p>{smoke.error}</p>}</>}
    </section>}
    <footer>已接入任务、备注附件、子任务、重复、项目资源、手动日程与今日／日历查询核心；其他模块和正式产品 UI 尚未实现。</footer>
  </main>;
}
createRoot(document.getElementById('root')!).render(<CoreDiagnostics />);
