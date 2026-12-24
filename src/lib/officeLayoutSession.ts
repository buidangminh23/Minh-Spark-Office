import { checkConversionAbort, type ConversionOptions } from './conversionTypes';

const RENDER_LIMIT = 240_000;
const SILENCE_LIMIT = 45_000;

export type OfficeLayoutSession = ReturnType<typeof openOfficeLayoutSession>;

function openLayoutWindow() {
  const token = crypto.randomUUID();
  const channel = new BroadcastChannel(`office-layout-${token}`);
  const lifecycle = new AbortController();
  const readyWaiters = new Set<() => void>();
  let page: string | undefined;
  let retiredPage: string | undefined;
  let lastSeen = Date.now();
  let closed = false;
  const isReady = () => page !== undefined && page !== retiredPage;
  const popup = window.open(`/office-layout.html#${token}`, '_blank', 'popup,width=540,height=390');
  if (!popup) {
    channel.close();
    throw new Error('Hãy cho phép Office 23 mở cửa sổ giữ bố cục rồi chuyển đổi lại.');
  }
  const heartbeat = window.setInterval(() => {
    channel.postMessage({ type: 'ping' });
    if (Date.now() - lastSeen > SILENCE_LIMIT) close(new Error('Mất kết nối với cửa sổ giữ bố cục. Hãy chạy lại chuyển đổi.'));
  }, 5000);
  const leave = () => close();
  function close(reason?: Error) {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    window.removeEventListener('pagehide', leave);
    channel.postMessage({ type: 'close' });
    channel.close();
    lifecycle.abort(reason);
  }
  channel.onmessage = ({ data }) => {
    lastSeen = Date.now();
    if (data?.type === 'ready') {
      page = String(data.page ?? '');
      if (!isReady()) return;
      for (const resume of readyWaiters) resume();
      readyWaiters.clear();
    }
    if (data?.type === 'closed') close(new Error('Cửa sổ giữ bố cục đã đóng.'));
  };
  window.addEventListener('pagehide', leave, { once: true });
  return {
    channel,
    signal: lifecycle.signal,
    close,
    whenReady(resume: () => void) {
      if (isReady()) { resume(); return () => {}; }
      readyWaiters.add(resume);
      return () => { readyWaiters.delete(resume); };
    },
    restart() {
      if (closed) return;
      retiredPage = page;
      lastSeen = Date.now();
      channel.postMessage({ type: 'restart' });
    },
  };
}

export function openOfficeLayoutSession() {
  let connection = openLayoutWindow();
  let closed = false;
  const close = () => { closed = true; connection.close(); };
  return {
    close,
    async render(file: File, options: ConversionOptions, outputFormat = 'pdf'): Promise<Blob> {
      checkConversionAbort(options);
      if (!closed && connection.signal.aborted) connection = openLayoutWindow();
      const { channel, signal, whenReady, restart } = connection;
      signal.throwIfAborted();
      const id = crypto.randomUUID();
      options.onProgress?.('Đang mở bộ giữ bố cục…');
      return new Promise((resolve, reject) => {
        let cancelReady = () => {};
        const finish = () => {
          clearTimeout(timeout);
          cancelReady();
          channel.removeEventListener('message', message);
          signal.removeEventListener('abort', disconnected);
          options.signal?.removeEventListener('abort', cancelled);
        };
        const disconnected = () => { finish(); reject(signal.reason); };
        const cancelled = () => { finish(); reject(options.signal!.reason); close(); };
        const message = ({ data }: MessageEvent) => {
          if (data?.id !== id) return;
          if (data.type === 'progress') options.onProgress?.(data.message);
          if (data.type === 'result' || data.type === 'error') {
            finish();
            if (data.type === 'result' && data.blob instanceof Blob && data.blob.size) {
              for (const warning of Array.isArray(data.warnings) ? data.warnings : []) options.onWarning?.(String(warning));
              resolve(data.blob);
            }
            else reject(new Error(data.message || 'Bộ giữ bố cục không tạo được tệp.'));
          }
        };
        const timeout = window.setTimeout(() => {
          finish();
          restart();
          reject(new Error('Bộ giữ bố cục mất quá nhiều thời gian. Hãy thử với tệp nhỏ hơn.'));
        }, RENDER_LIMIT);
        channel.addEventListener('message', message);
        signal.addEventListener('abort', disconnected, { once: true });
        options.signal?.addEventListener('abort', cancelled, { once: true });
        cancelReady = whenReady(() => channel.postMessage({ type: 'render', id, file, outputFormat }));
      });
    },
  };
}
