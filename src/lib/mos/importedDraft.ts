import { createStore, del, get, set, type UseStore } from 'idb-keyval';
import { buildImportedProject, type ImportedProjectSource } from './importedProjects';
import type { MosProject } from './types';

let store: UseStore | null = null;
const draftStore = () => (store ??= createStore('minh-office-mos', 'imported-drafts'));
const draftKey = (uid: string | null) => uid ?? 'guest';

export async function keepImportedProjects(uid: string | null, sources: ImportedProjectSource[]): Promise<boolean> {
  try {
    if (sources.length) await set(draftKey(uid), sources, draftStore());
    else await del(draftKey(uid), draftStore());
    return true;
  } catch (error) {
    console.warn('Imported MOS projects could not be kept:', error);
    return !sources.length;
  }
}

export async function readImportedProjects(uid: string | null): Promise<MosProject[]> {
  try {
    const sources = await get<ImportedProjectSource[]>(draftKey(uid), draftStore());
    return Array.isArray(sources) ? sources.map(buildImportedProject) : [];
  } catch (error) {
    console.warn('Imported MOS projects could not be read:', error);
    return [];
  }
}
