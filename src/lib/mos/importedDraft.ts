import { createStore, del, get, set, update, type UseStore } from 'idb-keyval';
import type { ImportedExamGroup, ImportedMosPack } from './examPackImport';
import { buildImportedProject, importedSourcesFor, type ImportedProjectSource } from './importedProjects';
import type { MosProject } from './types';

type StoredPack = Omit<ImportedMosPack, 'groups' | 'projects'> & {
  groups: Array<Omit<ImportedExamGroup, 'projects'> & { projectIds: string[] }>;
  sources: ImportedProjectSource[];
};

const LEGACY_SESSION_ID = 'legacy';
let store: UseStore | null = null;
const draftStore = () => (store ??= createStore('minh-office-mos', 'imported-drafts'));
const draftKey = (uid: string | null, sessionId: string) => (sessionId === LEGACY_SESSION_ID ? uid ?? 'guest' : `draft:${uid ?? 'guest'}:${sessionId}`);
const packsKey = (uid: string | null) => `packs:${uid ?? 'guest'}`;

export async function keepImportedProjects(uid: string | null, sources: ImportedProjectSource[], sessionId = LEGACY_SESSION_ID): Promise<boolean> {
  try {
    if (sources.length) await set(draftKey(uid, sessionId), sources, draftStore());
    else await del(draftKey(uid, sessionId), draftStore());
    return true;
  } catch (error) {
    console.warn('Imported MOS projects could not be kept:', error);
    return !sources.length;
  }
}

export async function readImportedProjects(uid: string | null, sessionIds: readonly string[] = [LEGACY_SESSION_ID]): Promise<MosProject[]> {
  try {
    const stored = await Promise.all(sessionIds.map((id) => get<ImportedProjectSource[]>(draftKey(uid, id), draftStore())));
    return stored.flatMap((sources) => (Array.isArray(sources) ? sources.map(buildImportedProject) : []));
  } catch (error) {
    console.warn('Imported MOS projects could not be read:', error);
    return [];
  }
}

function toStoredPack(pack: ImportedMosPack): StoredPack {
  const { groups, projects, ...rest } = pack;
  return {
    ...rest,
    groups: groups.map(({ projects: items, ...group }) => ({ ...group, projectIds: items.map((project) => project.id) })),
    sources: importedSourcesFor(projects.map((project) => project.id), projects),
  };
}

function fromStoredPack({ groups, sources, ...rest }: StoredPack): ImportedMosPack {
  const projects = sources.map(buildImportedProject);
  return {
    ...rest,
    projects,
    groups: groups.map(({ projectIds, ...group }) => ({ ...group, projects: projects.filter((project) => projectIds.includes(project.id)) })),
  };
}

export async function addImportedPacks(uid: string | null, packs: readonly ImportedMosPack[]): Promise<boolean> {
  try {
    await update<StoredPack[]>(packsKey(uid), (current) => [...packs.map(toStoredPack), ...(current ?? [])], draftStore());
    return true;
  } catch (error) {
    console.warn('Imported MOS packs could not be saved:', error);
    return false;
  }
}

export async function removeImportedPack(uid: string | null, packId: string): Promise<boolean> {
  try {
    await update<StoredPack[]>(packsKey(uid), (current) => (current ?? []).filter((pack) => pack.id !== packId), draftStore());
    return true;
  } catch (error) {
    console.warn('An imported MOS pack could not be removed:', error);
    return false;
  }
}

export async function readImportedPacks(uid: string | null): Promise<ImportedMosPack[]> {
  try {
    const stored = await get<StoredPack[]>(packsKey(uid), draftStore());
    return Array.isArray(stored) ? stored.map(fromStoredPack) : [];
  } catch (error) {
    console.warn('Imported MOS packs could not be read:', error);
    return [];
  }
}
