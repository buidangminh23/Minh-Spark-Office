import { AddinProviderError } from './run.js';

export function providerStream(
  requestSignal: AbortSignal,
  run: (emit: (text: string) => void, signal: AbortSignal) => Promise<void>,
  finish?: (success: boolean) => Promise<void>,
) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  const encoder = new TextEncoder();
  let cancelled = false;
  return new ReadableStream<Uint8Array>({
    async start(sink) {
      requestSignal.addEventListener('abort', abort, { once: true });
      const dispatch = !requestSignal.aborted;
      let keepCharge = false;
      let message = '';
      try {
        if (dispatch) {
          await run((text) => {
            if (!cancelled) sink.enqueue(encoder.encode(text));
          }, controller.signal);
          keepCharge = true;
        } else {
          message = 'Đã dừng.';
        }
      } catch (error) {
        keepCharge = controller.signal.aborted;
        message = error instanceof AddinProviderError ? error.message : 'Không trả lời được. Thử lại sau.';
      } finally {
        requestSignal.removeEventListener('abort', abort);
      }
      try {
        await finish?.(keepCharge);
      } catch {
        message = 'Chưa xác nhận được hạn mức sử dụng. Vui lòng thử lại sau.';
      }
      if (!cancelled) {
        if (message) sink.enqueue(encoder.encode(`\u0000ERROR:${message}`));
        sink.close();
      }
    },
    cancel() {
      cancelled = true;
      abort();
    },
  });
}
