import { useEffect } from 'react';
import { isMainWindow, libraryReady, NativeLibraryError } from './nativeLibrary';
import { queuedLibrary } from './nativeWorkspace';
import { activitySnapshot } from './userActivity';
import { acquireWorkspaceExit, workspaceLifecycle, type WorkspaceExitLease } from './workspaceLifecycle';

const LEAVE_DELAY_MS = 600;
const BUSY_RETRY_MS = 5000;
const HOME_BUSY = 'home/busy';

type ReturnHomeOptions = {
  leave: () => Promise<unknown>;
  idleMs: () => number;
  acquireExit: () => WorkspaceExitLease | null;
};

export function createReturnHome({ leave, idleMs, acquireExit }: ReturnHomeOptions) {
  const holds = new Set<symbol>();
  let started = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disabled = false;

  const schedule = (delay = LEAVE_DELAY_MS) => {
    clearTimeout(timer);
    if (started && !disabled && !holds.size) timer = setTimeout(() => void tryLeave(), delay);
  };
  const tryLeave = async () => {
    const wait = LEAVE_DELAY_MS - idleMs();
    if (wait > 0) return schedule(wait);
    const lease = acquireExit();
    if (!lease) return schedule();
    lease.blockInput();
    disabled = true;
    let retry = false;
    try {
      await leave();
      return;
    } catch (error) {
      retry = error instanceof NativeLibraryError && error.code === HOME_BUSY;
      if (!retry) console.error('The home screen could not be opened', error);
    }
    disabled = !retry;
    lease.release();
    schedule(BUSY_RETRY_MS);
  };

  return {
    start() {
      started = true;
      schedule();
    },
    hold(): () => void {
      const owner = Symbol('keep-editor');
      holds.add(owner);
      clearTimeout(timer);
      return () => { if (holds.delete(owner)) schedule(); };
    },
  };
}

const returnHome = createReturnHome({
  leave: () => queuedLibrary()('goHome'),
  idleMs: () => activitySnapshot().idleMs,
  acquireExit: () => acquireWorkspaceExit(workspaceLifecycle),
});

let launchRequests: string[] = [];
let launchedByRequest = false;

export const setLaunchRequests = (requests: string[]) => {
  launchRequests = requests;
  launchedByRequest = requests.length > 0;
};
export const takeLaunchRequests = () => launchRequests.splice(0);
export const wasLaunchedByRequest = () => launchedByRequest;

const HOME_REQUEST = 'office-home-request';

export const requestHome = (request: string) => window.dispatchEvent(new CustomEvent(HOME_REQUEST, { detail: request }));

export function onHomeRequest(show: (request: string) => void) {
  const receive = (event: Event) => show((event as CustomEvent<string>).detail);
  window.addEventListener(HOME_REQUEST, receive);
  return () => window.removeEventListener(HOME_REQUEST, receive);
}

export const startReturningHome = () => { if (libraryReady() && isMainWindow()) returnHome.start(); };
export const keepEditor = returnHome.hold;

export async function keepEditorDuring<T>(work: Promise<T>): Promise<T> {
  const release = keepEditor();
  try {
    return await work;
  } finally {
    release();
  }
}

export function useKeepEditor(active: boolean) {
  useEffect(() => (active ? keepEditor() : undefined), [active]);
}
