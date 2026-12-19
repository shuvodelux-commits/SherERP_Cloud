/**
 * M12 Phase 2 (P2-T2): Dedicated Web Worker Entrypoint for Local SQLite (OPFS-SAHPool).
 *
 * Bundled as an ES module Worker by Vite (`new Worker(new URL('./local-sqlite.worker.ts', import.meta.url), { type: 'module' })`).
 * Never touches `window` or DOM APIs; runs strictly on the Worker global scope.
 */
import { createOpfsSahPoolDriver } from './local-sqlite-opfs-driver.ts';
import { createLocalSqliteWorkerHandler } from './local-sqlite-worker-runtime.ts';

interface WorkerScopeLike {
  postMessage(message: unknown): void;
  addEventListener(type: 'message', listener: (event: { readonly data: unknown }) => void): void;
}

const workerScope = globalThis as unknown as WorkerScopeLike;

const handler = createLocalSqliteWorkerHandler({
  openDriver: ({ shopId }) => createOpfsSahPoolDriver({ shopId }),
});

if (typeof workerScope.addEventListener === 'function') {
  workerScope.addEventListener('message', (event) => {
    void handler.handleMessage(event?.data, (reply) => {
      workerScope.postMessage(reply);
    });
  });
}
