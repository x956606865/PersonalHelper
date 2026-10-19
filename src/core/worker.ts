import { parentPort, workerData } from 'node:worker_threads';
import { isAbsolute } from 'node:path';
import { runDiagnostics } from './diagnostics';
import type { WorkerMessage } from '../contracts/diagnostics';

if (!parentPort) throw new Error('Core must run in a Node worker thread.');
const port = parentPort;
const send = (message: WorkerMessage) => port.postMessage(message);

try {
  if (typeof workerData?.databasePath !== 'string' || !isAbsolute(workerData.databasePath)) {
    throw new Error('Invalid worker database path.');
  }
  const { report, close } = runDiagnostics(workerData.databasePath);
  port.on('message', (message: unknown) => {
    if (typeof message === 'object' && message !== null && 'kind' in message && message.kind === 'close') {
      close();
      port.close();
    }
  });
  send({ kind: 'report', report });
} catch (error) {
  send({ kind: 'failed', message: error instanceof Error ? error.message : String(error) });
  port.close();
}
