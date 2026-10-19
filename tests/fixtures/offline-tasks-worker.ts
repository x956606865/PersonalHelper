// The production Worker still owns routing, migration, seed, scheduling and shutdown.
// Keep ordinary regression tests independent of the network; updater behavior has its own controlled tests.
globalThis.fetch = async () => { throw new TypeError('Test network is offline.'); };
void import('../../src/core/tasks-worker');
