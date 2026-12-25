import { isDesktop, isMobileApp } from './desktop';

export type LibraryScope = { kind: 'drafts' } | { kind: 'account'; uid: string };
export type LibraryEvent =
  | { kind: 'filesChanged'; value: LibraryScope }
  | { kind: 'syncStatus'; value: unknown }
  | { kind: 'sessionChanged' | 'signIn'; value: unknown };

const READY_KEY = 'minh-office-native-library';
const HEADER_LENGTH_BYTES = 4;

export class NativeLibraryError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(`library: ${code}`);
    this.name = 'NativeLibraryError';
    this.code = code;
  }
}

export const DRAFTS: LibraryScope = { kind: 'drafts' };
export const accountScope = (uid: string): LibraryScope => ({ kind: 'account', uid });

const MAIN_WINDOW = 'main';
const WINDOW_PARAM = 'officeWindow';

type TauriInternals = { metadata?: { currentWindow?: { label?: string } } };

export const documentWindowId = (win: Window = window) => new URLSearchParams(win.location.search).get(WINDOW_PARAM);

export const libraryHolder = () => documentWindowId() ?? MAIN_WINDOW;

export function newWindowUrl(win: Window = window): string {
  if (!supportsNativeLibrary()) return win.location.href;
  const url = new URL(win.location.href);
  url.searchParams.set(WINDOW_PARAM, crypto.randomUUID());
  return url.href;
}

export function isMainWindow(win: Window = window): boolean {
  const internals = (win as unknown as { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__;
  return win.parent === win && !documentWindowId(win) && internals?.metadata?.currentWindow?.label === MAIN_WINDOW;
}

export const supportsNativeLibrary = () => isDesktop() && !isMobileApp();

export function libraryReady(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): boolean {
  if (!supportsNativeLibrary()) return false;
  return storage?.getItem(READY_KEY) === '1';
}

export function rememberLibraryReady(storage: Pick<Storage, 'setItem'> = localStorage) {
  storage.setItem(READY_KEY, '1');
}

type Section = string | Uint8Array | null;

export function frameCall(op: string, fields: Record<string, unknown>, sections: readonly Section[]): Uint8Array {
  const encoder = new TextEncoder();
  const bodies = sections.map((section) => (typeof section === 'string' ? encoder.encode(section) : section));
  const header = encoder.encode(JSON.stringify({ ...fields, op, sizes: bodies.map((body) => body?.length ?? null) }));
  const total = bodies.reduce((sum, body) => sum + (body?.length ?? 0), HEADER_LENGTH_BYTES + header.length);
  const frame = new Uint8Array(total);
  new DataView(frame.buffer).setUint32(0, header.length, true);
  frame.set(header, HEADER_LENGTH_BYTES);
  let offset = HEADER_LENGTH_BYTES + header.length;
  for (const body of bodies) {
    if (!body) continue;
    frame.set(body, offset);
    offset += body.length;
  }
  return frame;
}

export async function callLibrary<T = null>(op: string, fields: Record<string, unknown> = {}, sections: readonly Section[] = []): Promise<T> {
  const { invoke } = await import('@tauri-apps/api/core');
  try {
    return await invoke<T>('library', frameCall(op, fields, sections));
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    throw new NativeLibraryError(typeof code === 'string' ? code : 'internal');
  }
}
