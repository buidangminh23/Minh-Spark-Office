import { checkConversionAbort, type ConversionOptions } from './conversionTypes';

const MB = 1024 * 1024;
const FRAME_BUDGET = 40;

export const MAX_MEMORY_OUTPUT_BYTES = 200 * MB;
export const MAX_BLOB_OUTPUT_BYTES = 1024 * MB;

export function checkOutputBytes(bytes: number, limit = MAX_MEMORY_OUTPUT_BYTES) {
  if (bytes <= limit) return;
  throw new Error(limit === MAX_BLOB_OUTPUT_BYTES ? 'Kết quả vượt 1 GB. Hãy tách tệp thành nhiều phần nhỏ.' : 'Kết quả vượt 200 MB. Hãy tách tệp thành nhiều phần nhỏ.');
}

function nextTask(): Promise<void> {
  const { scheduler } = globalThis as { scheduler?: { yield?: () => Promise<void> } };
  return scheduler?.yield ? scheduler.yield() : new Promise((resolve) => setTimeout(resolve, 0));
}

export function conversionPacer(options: ConversionOptions = {}): () => Promise<void> {
  let last = performance.now();
  return async () => {
    checkConversionAbort(options);
    if (performance.now() - last < FRAME_BUDGET) return;
    await nextTask();
    last = performance.now();
    checkConversionAbort(options);
  };
}
