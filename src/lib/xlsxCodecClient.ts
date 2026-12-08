import type { WorkbookData } from './sheetTypes';
import type { CodecRequest, CodecResponse } from './xlsxCodecProtocol';

const WORKER_IDLE_MS = 30_000;
const BASE_TIMEOUT_MS = 60_000;
const TIMEOUT_PER_MEGABYTE_MS = 15_000;
const TIMEOUT_PER_10K_CELLS_MS = 5_000;
const MAX_TIMEOUT_MS = 20 * 60_000;
const MAX_START_FAILURES = 2;
const MEGABYTE = 1024 * 1024;

type CodecResult = WorkbookData | ArrayBuffer;
type Pending = { resolve: (value: CodecResult) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> };
export type CodecJob = { op: 'read'; buffer: ArrayBuffer; fileName: string } | { op: 'write'; workbook: WorkbookData; macroEnabled?: boolean };
export type CodecWorkerLike = {
  onmessage: ((event: MessageEvent<CodecResponse>) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onmessageerror: ((event: unknown) => void) | null;
  postMessage: (message: CodecRequest) => void;
  terminate: () => void;
};
export type CodecClientOptions = {
  createWorker: () => CodecWorkerLike | null;
  runOnMainThread: (job: CodecJob) => Promise<CodecResult>;
  timeoutFor?: (job: CodecJob) => number;
  idleMs?: number;
};

class CodecWorkerUnavailable extends Error {}

export class CodecTimeoutError extends Error {
  constructor() {
    super('Xử lý bảng tính mất quá nhiều thời gian nên đã dừng lại. Hãy thử lại; nếu vẫn lỗi, hãy chia nhỏ tệp.');
    this.name = 'CodecTimeoutError';
  }
}

const cellCount = (workbook: WorkbookData) => {
  let count = 0;
  for (const sheet of Object.values(workbook.sheets ?? {})) {
    const rows = (sheet as { cellData?: Record<string, Record<string, unknown> | undefined> } | undefined)?.cellData;
    if (!rows) continue;
    for (const row of Object.values(rows)) if (row) count += Object.keys(row).length;
  }
  return count;
};

export const codecJobTimeoutMs = (job: CodecJob) => {
  const extra = job.op === 'read'
    ? job.buffer.byteLength / MEGABYTE * TIMEOUT_PER_MEGABYTE_MS
    : cellCount(job.workbook) / 10_000 * TIMEOUT_PER_10K_CELLS_MS;
  return Math.min(MAX_TIMEOUT_MS, Math.round(BASE_TIMEOUT_MS + extra));
};

export function createCodecClient(options: CodecClientOptions) {
  const timeoutFor = options.timeoutFor ?? codecJobTimeoutMs;
  const idleMs = options.idleMs ?? WORKER_IDLE_MS;
  const pending = new Map<number, Pending>();
  let worker: CodecWorkerLike | null = null;
  let workerAnswered = false;
  let workerBroken = false;
  let startFailures = 0;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let nextId = 1;

  const stopWorker = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = null;
    const stopped = worker;
    worker = null;
    if (!stopped) return;
    stopped.onmessage = null;
    stopped.onerror = null;
    stopped.onmessageerror = null;
    try { stopped.terminate(); } catch { void 0; }
  };

  const failPending = () => {
    const waiting = [...pending.values()];
    pending.clear();
    stopWorker();
    for (const job of waiting) {
      clearTimeout(job.timer);
      job.reject(new CodecWorkerUnavailable());
    }
  };

  const scheduleIdleStop = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = pending.size ? null : setTimeout(stopWorker, idleMs);
  };

  const workerFailed = (source: CodecWorkerLike) => {
    if (worker !== source) return;
    if (!workerAnswered && ++startFailures >= MAX_START_FAILURES) workerBroken = true;
    failPending();
  };

  const handleResponse = (source: CodecWorkerLike, response: CodecResponse) => {
    if (worker !== source) return;
    workerAnswered = true;
    startFailures = 0;
    const job = pending.get(response.id);
    if (!job) return;
    pending.delete(response.id);
    clearTimeout(job.timer);
    scheduleIdleStop();
    if (response.ok) job.resolve(response.result);
    else job.reject(new Error(response.message));
  };

  const startWorker = () => {
    if (worker) return worker;
    if (workerBroken) return null;
    let created: CodecWorkerLike | null;
    try {
      created = options.createWorker();
    } catch {
      created = null;
    }
    if (!created) {
      workerBroken = true;
      return null;
    }
    const started = created;
    started.onmessage = (event) => handleResponse(started, event.data);
    started.onerror = () => workerFailed(started);
    started.onmessageerror = () => workerFailed(started);
    workerAnswered = false;
    worker = started;
    return started;
  };

  const timedOut = (id: number) => {
    const job = pending.get(id);
    if (!job) return;
    pending.delete(id);
    failPending();
    job.reject(new CodecTimeoutError());
  };

  const runOnWorker = (job: CodecJob) => new Promise<CodecResult>((resolve, reject) => {
    const target = startWorker();
    if (!target) { reject(new CodecWorkerUnavailable()); return; }
    const id = nextId++;
    pending.set(id, { resolve, reject, timer: setTimeout(() => timedOut(id), timeoutFor(job)) });
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = null;
    try {
      target.postMessage({ id, ...job } satisfies CodecRequest);
    } catch {
      clearTimeout(pending.get(id)?.timer);
      pending.delete(id);
      scheduleIdleStop();
      reject(new CodecWorkerUnavailable());
    }
  });

  return {
    async run(job: CodecJob) {
      try {
        return await runOnWorker(job);
      } catch (error) {
        if (!(error instanceof CodecWorkerUnavailable)) throw error;
        return options.runOnMainThread(job);
      }
    },
    usesWorker: () => !workerBroken,
    dispose: stopWorker,
  };
}

const client = createCodecClient({
  createWorker: () => (typeof Worker === 'undefined'
    ? null
    : new Worker(new URL('./xlsxWorker.ts', import.meta.url), { type: 'module', name: 'spreadsheet-codec' }) as unknown as CodecWorkerLike),
  runOnMainThread: async (job) => {
    const codec = await import('./xlsxCodec');
    return job.op === 'read' ? codec.readSpreadsheet(job.buffer, job.fileName) : codec.writeWorkbookXlsx(job.workbook, { macroEnabled: job.macroEnabled });
  },
});

export const readSpreadsheetOffThread = async (buffer: ArrayBuffer, fileName: string) =>
  await client.run({ op: 'read', buffer, fileName }) as WorkbookData;

export const writeWorkbookXlsxOffThread = async (workbook: WorkbookData, macroEnabled = false) =>
  await client.run({ op: 'write', workbook, macroEnabled }) as ArrayBuffer;
