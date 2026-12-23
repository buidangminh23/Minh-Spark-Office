import { resetSettings } from '../appSettings';
import { shellWindow } from '../shellWindow';
import { DEFAULT_PAGE_KEY } from '../storage';
import { AUTO_UPDATE_KEY, UPDATE_EVENTS } from '../../components/settings/settingsShared';

export function readPreference(key: string): string | null {
  try { return localStorage.getItem(key); } catch { return null; }
}

export function writePreference(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch (error) {
    console.warn(`Preference ${key} could not be stored:`, error);
  }
}

export function pageDefaultsWithoutFont(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const { fontFamily: _family, fontSize: _size, ...rest } = JSON.parse(raw) as Record<string, unknown>;
    return Object.keys(rest).length ? JSON.stringify(rest) : null;
  } catch {
    return null;
  }
}

export function resetAllPreferences() {
  resetSettings();
  writePreference(DEFAULT_PAGE_KEY, pageDefaultsWithoutFont(readPreference(DEFAULT_PAGE_KEY)));
  setAutoUpdate(true);
}

export const autoUpdateEnabled = () => readPreference(AUTO_UPDATE_KEY) !== 'false';

export function setAutoUpdate(enabled: boolean) {
  writePreference(AUTO_UPDATE_KEY, enabled ? null : 'false');
  if (typeof window !== 'undefined') shellWindow().dispatchEvent(new CustomEvent(UPDATE_EVENTS.auto, { detail: enabled }));
}
