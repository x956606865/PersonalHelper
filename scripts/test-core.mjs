import { build } from 'esbuild';
import { spawn } from 'node:child_process';
import electron from 'electron';

await build({ entryPoints: {
  'terminal-host.test': 'tests/terminal-host.test.ts',
  'rss-service.test': 'tests/rss-service.test.ts',
  'pinboard-inbox.test': 'tests/pinboard-inbox.test.ts',
  'portable-update.test': 'tests/portable-update.test.ts',
  'clipboard-store.test': 'tests/clipboard-store.test.ts',
  'project-knowledge-import.test': 'tests/project-knowledge-import.test.ts',
  'project-agent-file.test': 'tests/project-agent-file.test.ts',
  'project-knowledge-apis.test': 'tests/project-knowledge-apis.test.ts',
  'project-directory.test': 'tests/project-directory.test.ts', 'dock-store.test': 'tests/dock-store.test.ts', 'dashboard-store.test': 'tests/dashboard-store.test.ts', 'docker-host.test': 'tests/docker-host.test.ts', 'local-tools-host.test': 'tests/local-tools-host.test.ts', 'dida-import-host.test': 'tests/dida-import-host.test.ts', 'calendar-lunar.test': 'tests/calendar-lunar.test.ts', 'git-store.test': 'tests/git-store.test.ts', 'git-runner.test': 'tests/git-runner.test.ts', 'git-host.test': 'tests/git-host.test.ts', 'git-runner-workbench.test': 'tests/git-runner-workbench.test.ts', 'net-fetch-relay.test': 'tests/net-fetch-relay.test.ts', 'release-store.test': 'tests/release-store.test.ts', 'release-refresh.test': 'tests/release-refresh.test.ts',
  'release-schedule-integration.test': 'tests/release-schedule-integration.test.ts', 'releases-parity.test': 'tests/releases-parity.test.ts', 'service-store.test': 'tests/service-store.test.ts', 'service-runner.test': 'tests/service-runner.test.ts',
  'service-ports.test': 'tests/service-ports.test.ts', 'service-orphans-integration.test': 'tests/service-orphans-integration.test.ts',
  'service-orphan-host': 'tests/fixtures/service-orphan-host.ts', 'quit-coordinator.test': 'tests/quit-coordinator.test.ts', 'services-host.test': 'tests/services-host.test.ts',
  'env-external-import.test': 'tests/env-external-import.test.ts', 'env-observation.test': 'tests/env-observation.test.ts',
  'env-apply.test': 'tests/env-apply.test.ts', 'env-recovery.test': 'tests/env-recovery.test.ts',
  'env-parity.test': 'tests/env-parity.test.ts', 'env-crash-writer': 'tests/fixtures/env-crash-writer.ts',
  'env-files.test': 'tests/env-files.test.ts', 'env-initialization.test': 'tests/env-initialization.test.ts',
  'env-host.test': 'tests/env-host.test.ts', 'env-integration.test': 'tests/env-integration.test.ts',
  'env-store.test': 'tests/env-store.test.ts', 'env-schema.test': 'tests/env-schema.test.ts', 'env-permissions.test': 'tests/env-permissions.test.ts',
  'today-ordering-parity.test': 'tests/today-ordering-parity.test.ts',
  'today-ordering-integration.test': 'tests/today-ordering-integration.test.ts',
  'today-ordering-store.test': 'tests/today-ordering-store.test.ts', 'today-ordering-schema.test': 'tests/today-ordering-schema.test.ts',
  'calendar-rescheduling-parity.test': 'tests/calendar-rescheduling-parity.test.ts',
  'holiday-store.test': 'tests/holiday-store.test.ts', 'holiday-refresh.test': 'tests/holiday-refresh.test.ts',
  'holiday-integration.test': 'tests/holiday-integration.test.ts', 'holiday-worker': 'tests/fixtures/holiday-worker.ts',
  'holiday-fault-worker': 'tests/fixtures/holiday-fault-worker.ts',
  'holiday-http-worker': 'tests/fixtures/holiday-http-worker.ts',
  'schedule-integration.test': 'tests/schedule-integration.test.ts', 'schedule-parity.test': 'tests/schedule-parity.test.ts',
  'schedule-store.test': 'tests/schedule-store.test.ts', 'schedule-schema.test': 'tests/schedule-schema.test.ts',
  'schedule-parity-worker': 'tests/fixtures/schedule-parity-worker.ts',
  'calendar-event-integration.test': 'tests/calendar-event-integration.test.ts',
  'calendar-event-store.test': 'tests/calendar-event-store.test.ts',
  'calendar-event-recurrence-store.test': 'tests/calendar-event-recurrence-store.test.ts',
  'calendar-event-recurrence-parity.test': 'tests/calendar-event-recurrence-parity.test.ts',
  'calendar-event-images.test': 'tests/calendar-event-images.test.ts',
  'calendar-event-host.test': 'tests/calendar-event-host.test.ts',
  'calendar-event-parity.test': 'tests/calendar-event-parity.test.ts',

  'calendar-event-schema.test': 'tests/calendar-event-schema.test.ts',
  'project-resource-schema.test': 'tests/project-resource-schema.test.ts',
  'project-content-store.test': 'tests/project-content-store.test.ts', 'milestone-store.test': 'tests/milestone-store.test.ts',
  'project-resource-integration.test': 'tests/project-resource-integration.test.ts', 'project-resource-parity.test': 'tests/project-resource-parity.test.ts',
  'project-content-attachments.test': 'tests/project-content-attachments.test.ts',
  'core.test': 'tests/core.test.ts', 'tasks-worker': 'tests/fixtures/offline-tasks-worker.ts', 'fault-worker': 'tests/fixtures/fault-worker.ts',
  'task-notes.test': 'tests/task-notes.test.ts', 'task-notes-host.test': 'tests/task-notes-host.test.ts',
  'organization.test': 'tests/organization.test.ts', 'subtasks.test': 'tests/subtasks.test.ts', 'recurrence.test': 'tests/recurrence.test.ts',
}, outdir: '.cache/core-tests', outExtension: { '.js': '.cjs' }, loader: { '.sql': 'text' },
bundle: true, platform: 'node', format: 'cjs', target: 'node24', external: ['electron', 'better-sqlite3', 'node-pty'] });
const child = spawn(electron, ['--test', '.cache/core-tests/project-knowledge-import.test.cjs', '.cache/core-tests/project-agent-file.test.cjs', '.cache/core-tests/project-knowledge-apis.test.cjs', '.cache/core-tests/rss-service.test.cjs', '.cache/core-tests/terminal-host.test.cjs', '.cache/core-tests/pinboard-inbox.test.cjs', '.cache/core-tests/portable-update.test.cjs', '.cache/core-tests/clipboard-store.test.cjs', '.cache/core-tests/project-directory.test.cjs', '.cache/core-tests/dock-store.test.cjs', '.cache/core-tests/dashboard-store.test.cjs', '.cache/core-tests/docker-host.test.cjs', '.cache/core-tests/local-tools-host.test.cjs', '.cache/core-tests/dida-import-host.test.cjs', '.cache/core-tests/calendar-lunar.test.cjs', '.cache/core-tests/git-store.test.cjs', '.cache/core-tests/git-runner.test.cjs', '.cache/core-tests/git-host.test.cjs', '.cache/core-tests/git-runner-workbench.test.cjs', '.cache/core-tests/net-fetch-relay.test.cjs', '.cache/core-tests/release-store.test.cjs', '.cache/core-tests/release-refresh.test.cjs', '.cache/core-tests/release-schedule-integration.test.cjs', '.cache/core-tests/releases-parity.test.cjs', '.cache/core-tests/service-store.test.cjs', '.cache/core-tests/service-runner.test.cjs', '.cache/core-tests/service-ports.test.cjs', '.cache/core-tests/service-orphans-integration.test.cjs', '.cache/core-tests/quit-coordinator.test.cjs', '.cache/core-tests/services-host.test.cjs', '.cache/core-tests/env-external-import.test.cjs', '.cache/core-tests/env-observation.test.cjs', '.cache/core-tests/env-apply.test.cjs', '.cache/core-tests/env-recovery.test.cjs', '.cache/core-tests/env-parity.test.cjs', '.cache/core-tests/env-files.test.cjs', '.cache/core-tests/env-initialization.test.cjs', '.cache/core-tests/env-host.test.cjs', '.cache/core-tests/env-integration.test.cjs', '.cache/core-tests/env-store.test.cjs', '.cache/core-tests/env-schema.test.cjs', '.cache/core-tests/env-permissions.test.cjs', '.cache/core-tests/today-ordering-parity.test.cjs', '.cache/core-tests/today-ordering-integration.test.cjs', '.cache/core-tests/today-ordering-store.test.cjs', '.cache/core-tests/today-ordering-schema.test.cjs', '.cache/core-tests/calendar-rescheduling-parity.test.cjs', '.cache/core-tests/holiday-store.test.cjs', '.cache/core-tests/holiday-refresh.test.cjs', '.cache/core-tests/holiday-integration.test.cjs', '.cache/core-tests/schedule-integration.test.cjs', '.cache/core-tests/schedule-parity.test.cjs', '.cache/core-tests/schedule-store.test.cjs', '.cache/core-tests/schedule-schema.test.cjs', '.cache/core-tests/calendar-event-integration.test.cjs', '.cache/core-tests/calendar-event-store.test.cjs', '.cache/core-tests/calendar-event-recurrence-store.test.cjs', '.cache/core-tests/calendar-event-recurrence-parity.test.cjs', '.cache/core-tests/calendar-event-images.test.cjs', '.cache/core-tests/calendar-event-host.test.cjs', '.cache/core-tests/calendar-event-parity.test.cjs', '.cache/core-tests/calendar-event-schema.test.cjs', '.cache/core-tests/project-content-store.test.cjs', '.cache/core-tests/milestone-store.test.cjs', '.cache/core-tests/project-resource-integration.test.cjs', '.cache/core-tests/project-resource-parity.test.cjs', '.cache/core-tests/project-content-attachments.test.cjs', '.cache/core-tests/project-resource-schema.test.cjs', '.cache/core-tests/core.test.cjs', '.cache/core-tests/organization.test.cjs', '.cache/core-tests/subtasks.test.cjs', '.cache/core-tests/recurrence.test.cjs', '.cache/core-tests/task-notes.test.cjs', '.cache/core-tests/task-notes-host.test.cjs'], {
  stdio: 'inherit', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
});
child.once('error', (error) => { console.error(error); process.exitCode = 1; });
child.once('exit', (code) => { process.exitCode = code ?? 1; });
