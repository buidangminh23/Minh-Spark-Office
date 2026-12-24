import { callLibrary, documentWindowId, libraryHolder, type LibraryEvent } from './nativeLibrary';

const EVENT = 'office-library';

const show = (event: LibraryEvent) => window.dispatchEvent(new CustomEvent(EVENT, { detail: event }));

export async function relayLibraryEvents() {
  const windows = new BroadcastChannel(EVENT);
  if (documentWindowId()) {
    windows.onmessage = ({ data }: MessageEvent<LibraryEvent>) => show(data);
    window.addEventListener('pagehide', () => {
      callLibrary('setOpenFiles', { holder: libraryHolder(), ids: [] }).catch((error: unknown) => console.error('Open files could not be released', error));
    });
    return;
  }
  const { listen } = await import('@tauri-apps/api/event');
  await listen<LibraryEvent>(EVENT, ({ payload }) => {
    show(payload);
    windows.postMessage(payload);
  });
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
