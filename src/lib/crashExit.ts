import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

export function allowDesktopCloseAfterCrash() {
  let alive = true;
  let unlisten: (() => void) | undefined;
  const release = (requestId: number) => invoke('finish_close_request', { requestId, saved: true });
  void (async () => {
    try {
      const stop = await listen<number>('office-close-requested', ({ payload }) => { if (alive) void release(payload).catch(() => undefined); });
      if (!alive) { stop(); return; }
      unlisten = stop;
      const pending = await invoke<number | null>('pending_close_request');
      if (alive && pending !== null) await release(pending);
    } catch (error) {
      console.warn('Close requests could not be released after a crash:', error);
    }
  })();
  return () => { alive = false; unlisten?.(); };
}
