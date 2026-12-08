export function allowDesktopCloseAfterCrash() {
  let alive = true;
  let unlisten: (() => void) | undefined;
  const release = async (requestId: number) => {
    const { invoke } = await import('@tauri-apps/api/core');
    await invoke('finish_close_request', { requestId, saved: true });
  };
  void (async () => {
    try {
      const [{ listen }, { invoke }] = await Promise.all([import('@tauri-apps/api/event'), import('@tauri-apps/api/core')]);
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
