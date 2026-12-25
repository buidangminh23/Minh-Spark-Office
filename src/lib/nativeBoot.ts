import { UPDATE_EVENTS } from '../components/settings/settingsShared';
import { accentColor } from './appChrome';
import { getSettings, setSettings, subscribeSettings } from './appSettings';
import { firebaseProject, initializeAuthentication } from './auth';
import { getLanguage } from './i18n/language';
import { relayLibraryEvents } from './nativeEvents';
import { setLaunchRequests } from './nativeHome';
import { importWebLibrary } from './nativeImport';
import { callLibrary, isMainWindow, libraryReady, NativeLibraryError, rememberLibraryReady } from './nativeLibrary';
import { adoptionPending, seedFirebaseSession, type WebSession } from './nativeSession';
import { autoUpdateEnabled } from './settings/resetPreferences';
import { copySourceFile, removeSourceFile } from './sourceFiles';

type WebChore = { kind: 'copySource'; from: string; to: string } | { kind: 'removeSource'; id: string } | { kind: 'autoSave'; on: boolean };

function hexColor(color: string): string | null {
  const pen = document.createElement('canvas').getContext('2d');
  if (!pen) return null;
  pen.fillStyle = color;
  return pen.fillStyle;
}

function saveHomeSettings() {
  const chosen = getSettings();
  const { homeApps, recentCount, startup } = chosen;
  const accent = chosen.theme === 'custom' ? hexColor(accentColor(chosen)) : null;
  const settings = { accent, homeApps, recentCount, startup, language: getLanguage(), autoUpdate: autoUpdateEnabled(), autoSave: chosen.autoSave };
  callLibrary('saveHome', { settings }).catch((error: unknown) => console.error('Home settings could not be saved', error));
}

async function finishWebChores() {
  for (const [id, chore] of await callLibrary<Array<[number, WebChore]>>('webChores')) {
    if (chore.kind === 'copySource') await copySourceFile(chore.from, chore.to);
    else if (chore.kind === 'removeSource') await removeSourceFile(chore.id);
    else setSettings({ autoSave: chore.on });
    await callLibrary('finishWebChore', { id });
  }
}

async function moveWebLibrary() {
  const auth = await initializeAuthentication();
  await auth.authStateReady();
  const user = auth.currentUser;
  if (user) await callLibrary('adoptSession', { refreshToken: user.refreshToken });
  await importWebLibrary(user?.uid ?? null);
}

async function openLibrary() {
  const firebase = firebaseProject();
  if (!await callLibrary<boolean>('open', { firebase })) {
    await moveWebLibrary();
    rememberLibraryReady();
    return;
  }
  rememberLibraryReady();
  const session = await callLibrary<WebSession | null>('webSession');
  if (!adoptionPending(session?.profile.uid ?? null)) seedFirebaseSession(session, firebase.apiKey);
}

const mustUseLibrary = (error: unknown) => libraryReady() || (error instanceof NativeLibraryError && error.code === 'library/unavailable');

export async function startNativeLibrary(): Promise<void> {
  if (!isMainWindow()) {
    if (libraryReady()) await relayLibraryEvents();
    return;
  }
  try {
    await openLibrary();
  } catch (error) {
    if (mustUseLibrary(error)) throw error;
    console.warn('The native library is not ready; this session keeps the browser storage', error);
    return;
  }
  await relayLibraryEvents();
  await callLibrary('startEngine');
  setLaunchRequests(await callLibrary<string[]>('takeRequests'));
  saveHomeSettings();
  subscribeSettings(saveHomeSettings);
  window.addEventListener(UPDATE_EVENTS.auto, saveHomeSettings);
  void finishWebChores().catch((error: unknown) => console.error('Source files could not be updated', error));
}
