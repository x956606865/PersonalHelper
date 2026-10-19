import { mock } from 'node:test';

// Freeze only Date, then load the production worker with its real routing and storage.
mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-10-19T12:00:00.000Z') });
globalThis.fetch = async () => { throw new TypeError('Test network is offline.'); };
void import('../../src/core/tasks-worker');
