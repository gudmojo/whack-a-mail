/**
 * Entry point of the label worker thread (built to out/main/label-worker.js and started with
 * `new Worker(...)` by the main process). All logic lives in label-worker-runtime.ts.
 */
import { parentPort, workerData } from 'node:worker_threads';
import { startLabelWorker } from './label-worker-runtime';
import type { WorkerInit } from './protocol';

if (!parentPort) {
  throw new Error('label-worker must be started as a worker thread.');
}

const port = parentPort;
startLabelWorker(port, workerData as WorkerInit, fetch, () => port.close());
