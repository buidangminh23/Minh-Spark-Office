import type { Auth, User } from 'firebase/auth';
import { callLibrary, libraryReady, NativeLibraryError } from './nativeLibrary';

export type WebSession = {
  profile: { uid: string; email: string; displayName: string; photoUrl: string };
  refreshToken: string;
  idToken: string;
  expiresAt: number;
};

const APP_NAME = '[DEFAULT]';
const FIRST_RETRY_MS = 2000;
const LAST_RETRY_MS = 5 * 60_000;
const REJECTED = /user-disabled|user-not-found|token-expired|invalid-refresh-token|account-changed/;

const storageKey = (apiKey: string) => `firebase:authUser:${apiKey}:${APP_NAME}`;

export function firebaseUserEntry(session: WebSession, apiKey: string) {
  const { uid, email, displayName, photoUrl } = session.profile;
  const now = String(Date.now());
  const profile = { displayName: displayName || null, email: email || null, photoURL: photoUrl || null, phoneNumber: null };
  return {
    uid,
    email: profile.email,
    emailVerified: true,
    displayName: profile.displayName,
    isAnonymous: false,
    photoURL: profile.photoURL,
    providerData: [{ providerId: 'google.com', uid: email || uid, ...profile }],
    stsTokenManager: { refreshToken: session.refreshToken, accessToken: session.idToken, expirationTime: session.expiresAt },
    createdAt: now,
    lastLoginAt: now,
    apiKey,
    appName: APP_NAME,
  };
}

const storedUid = (raw: string | null): string | null => {
  try {
    return (JSON.parse(raw ?? 'null') as { uid?: string } | null)?.uid ?? null;
  } catch {
    return null;
  }
};

export function seedFirebaseSession(session: WebSession | null, apiKey: string, storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = localStorage) {
  const key = storageKey(apiKey);
  if (!session) return storage.removeItem(key);
  if (storedUid(storage.getItem(key)) !== session.profile.uid) storage.setItem(key, JSON.stringify(firebaseUserEntry(session, apiKey)));
}

const nativeUid = async () => (await callLibrary<WebSession | null>('webSession'))?.profile.uid ?? null;

async function adoptUntilDone(auth: Auth, user: User) {
  for (let delay = FIRST_RETRY_MS; auth.currentUser?.uid === user.uid; delay = Math.min(delay * 2, LAST_RETRY_MS)) {
    try {
      await callLibrary('adoptSession', { refreshToken: user.refreshToken });
      return;
    } catch (error) {
      if (error instanceof NativeLibraryError && REJECTED.test(error.code)) return;
    }
    await new Promise((resolve) => { setTimeout(resolve, delay + Math.random() * FIRST_RETRY_MS); });
  }
}

export function createSessionBridge(auth: Auth) {
  let first = true;
  return async (user: User | null): Promise<User | null> => {
    const starting = first;
    first = false;
    if (!libraryReady()) return user;
    const known = await nativeUid();
    if (!user) {
      if (known) await callLibrary('signOut');
      return null;
    }
    if (known === user.uid) return user;
    if (starting && !known) {
      const { signOut } = await import('firebase/auth');
      await signOut(auth);
      return null;
    }
    void adoptUntilDone(auth, user);
    return user;
  };
}
