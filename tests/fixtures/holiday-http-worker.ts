import { readFileSync } from 'node:fs';
import { workerData } from 'node:worker_threads';

// Test-only transport: retain Node's real fetch/socket lifecycle against a local HTTP fixture.
const base = readFileSync(workerData.databasePath + '.http-url', 'utf8');
const nativeFetch = globalThis.fetch;
globalThis.fetch = (input, init) => nativeFetch(base + new URL(String(input)).pathname, init);
void import('../../src/core/tasks-worker');
