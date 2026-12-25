import type { Auth, User } from 'firebase/auth';
import { keepEditorDuring } from './nativeHome';
import { callLibrary, isMainWindow, libraryReady, NativeLibraryError } from './nativeLibrary';

export type WebSession = {
  profile: { uid: string; email: string; displayName: string; photoUrl: string };
  refreshToken: string;
  idToken: string;
  expiresAt: number;
};

const APP_NAME = '[DEFAULT]';
const ADOPTION_KEY = 'minh-office-native-sign-in';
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

type StoredUser = { uid?: string; stsTokenManager?: { refreshToken?: string } };

const holdsSession = (raw: string | null, session: WebSession): boolean => {
  try {
    const user = JSON.parse(raw ?? 'null') as StoredUser | null;
    return user?.uid === session.profile.uid && user.stsTokenManager?.refreshToken === session.refreshToken;
  } catch {
    return false;
  }
};

export function adoptionPending(nativeUid: string | null, storage: Pick<Storage, 'getItem'> = localStorage): boolean {
  return storage.getItem(ADOPTION_KEY) === (nativeUid ?? '');
}

export function seedFirebaseSession(session: WebSession | null, apiKey: string, storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> = localStorage) {
  const key = storageKey(apiKey);
  if (!session) return storage.removeItem(key);
  if (!holdsSession(storage.getItem(key), session)) storage.setItem(key, JSON.stringify(firebaseUserEntry(session, apiKey)));
}

async function retryAdoption(auth: Auth, user: User) {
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

async function adoptUntilDone(auth: Auth, user: User, replaces: string | null) {
  localStorage.setItem(ADOPTION_KEY, replaces ?? '');
  await keepEditorDuring(retryAdoption(auth, user));
  if (auth.currentUser?.uid === user.uid) localStorage.removeItem(ADOPTION_KEY);
}

type AccountChange = { user: Pick<User, 'uid' | 'refreshToken'> | null; session: WebSession | null; starting: boolean; pending: boolean };
type AccountAction = 'follow' | 'adopt' | 'signOutNative' | 'signOutWeb';

export function accountAction({ user, session, starting, pending }: AccountChange): AccountAction {
  if (!user) return session && !starting ? 'signOutNative' : 'follow';
  if (session?.profile.uid === user.uid && session.refreshToken === user.refreshToken) return 'follow';
  return starting && !session && !pending ? 'signOutWeb' : 'adopt';
}

export function createSessionBridge(auth: Auth) {
  let first = true;
  return async (user: User | null): Promise<User | null> => {
    const starting = first;
    first = false;
    if (!libraryReady() || !isMainWindow()) return user;
    const session = await callLibrary<WebSession | null>('webSession');
    const known = session?.profile.uid ?? null;
    const action = accountAction({ user, session, starting, pending: adoptionPending(known) });
    if (action === 'adopt' && user) {
      void adoptUntilDone(auth, user, known);
      return user;
    }
    localStorage.removeItem(ADOPTION_KEY);
    if (action === 'signOutNative') await callLibrary('signOut');
    if (action !== 'signOutWeb') return user;
    const { signOut } = await import('firebase/auth');
    await signOut(auth);
    return null;
  };
}
