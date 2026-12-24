import type { LibraryEvent } from './nativeLibrary';

const EVENT = 'office-library';


export async function relayLibraryEvents() {
  const { listen } = await import('@tauri-apps/api/event');
  await listen<LibraryEvent>(EVENT, ({ payload }) => window.dispatchEvent(new CustomEvent(EVENT, { detail: payload })));
}

export function onLibraryEvent(listener: (event: LibraryEvent) => void): () => void {
  const target = window.parent;
  const receive = (event: Event) => listener((event as CustomEvent<LibraryEvent>).detail);
  const stop = () => {
    target.removeEventListener(EVENT, receive);
    window.removeEventListener('pagehide', stop);
  };
  target.addEventListener(EVENT, receive);
  window.addEventListener('pagehide', stop);
  return stop;
}
