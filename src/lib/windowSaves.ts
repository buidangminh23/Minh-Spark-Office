import type { FileContent, FileMeta, WorkspaceStorage } from './storage';
import { sameDocument } from './unsavedChanges';

type Known = { id: string; updatedAt: number; content: FileContent };
type SaveTarget = Pick<WorkspaceStorage, 'listFiles' | 'loadContent' | 'saveFile' | 'saveVersion'>;
export type WindowSaveNotice = { scope: string | null; id: string };

export const OTHER_WINDOW_VERSION = 'Bản do cửa sổ khác lưu, trước khi bị thay';
const CHANNEL = 'minh-office-window-saves';

const exclusively = <T>(id: string, run: () => Promise<T>): Promise<T> =>
  typeof navigator !== 'undefined' && navigator.locks ? navigator.locks.request(`minh-office-save:${id}`, run) as Promise<T> : run();

export function createWindowSaves() {
  let known: Known | null = null;
  return {
    opened(meta: FileMeta, content: FileContent) {
      known = { id: meta.id, updatedAt: meta.updatedAt, content };
    },
    basedOn: () => known?.updatedAt,
    save: (target: SaveTarget, meta: FileMeta, content: FileContent) => exclusively(meta.id, async () => {
      let replacedOther = false;
      if (known?.id === meta.id) {
        const { updatedAt, content: base } = known;
        const stored = (await target.listFiles()).find((file) => file.id === meta.id);
        if (stored && stored.updatedAt !== updatedAt) {
          const other = await target.loadContent(meta.id);
          if (other && !sameDocument(other, base) && !sameDocument(other, content)) {
            await target.saveVersion(meta.id, other, OTHER_WINDOW_VERSION);
            replacedOther = true;
          }
        }
      }
      await target.saveFile(meta, content);
      known = { id: meta.id, updatedAt: meta.updatedAt, content };
      return replacedOther;
    }),
  };
}

export function openWindowSaveChannel(onSaved: (notice: WindowSaveNotice) => void) {
  if (typeof BroadcastChannel === 'undefined') return null;
  const channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = (event: MessageEvent<WindowSaveNotice>) => onSaved(event.data);
  return { announce: (notice: WindowSaveNotice) => channel.postMessage(notice), close: () => channel.close() };
}
