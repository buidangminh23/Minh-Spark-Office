import { importPKCS8, SignJWT } from 'jose';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const DATASTORE_SCOPE = 'https://www.googleapis.com/auth/datastore';
const AUTH_ERROR = 'Firestore service authentication unavailable';

export type ServiceAccountBindings = { FIREBASE_SERVICE_ACCOUNT?: string | Record<string, unknown> };

type Account = { email: string; key: string; keyId?: string };
type AccessToken = { value: string; expiresAt: number };
type Cache = { account: Account; token?: AccessToken; refresh?: Promise<AccessToken> };
let cache: Cache | undefined;

function readAccount(secret: unknown, projectId: string): Account {
  const parsed: unknown = typeof secret === 'string' ? JSON.parse(secret) : secret;
  if (!parsed || typeof parsed !== 'object') throw new Error(AUTH_ERROR);
  const data = parsed as Record<string, unknown>;
  if (data.type !== 'service_account' || data.project_id !== projectId
    || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId)
    || typeof data.client_email !== 'string' || typeof data.private_key !== 'string'
    || (data.private_key_id !== undefined && typeof data.private_key_id !== 'string')
    || (data.token_uri !== undefined && data.token_uri !== TOKEN_URL)) {
    throw new Error(AUTH_ERROR);
  }
  const email = data.client_email;
  const [name, domain] = email.split('@');
  if (email !== `${name}@${domain}` || !/^[a-z0-9][a-z0-9-]*$/.test(name)
    || (domain !== `${projectId}.iam.gserviceaccount.com` && email !== `${projectId}@appspot.gserviceaccount.com`)) {
    throw new Error(AUTH_ERROR);
  }
  return { email, key: data.private_key, keyId: data.private_key_id };
}

async function exchange(account: Account): Promise<AccessToken> {
  const key = await importPKCS8(account.key, 'RS256');
  const issuedAt = Math.floor(Date.now() / 1000);
  const assertion = await new SignJWT({ scope: DATASTORE_SCOPE })
    .setProtectedHeader({ alg: 'RS256', typ: 'JWT', kid: account.keyId })
    .setIssuer(account.email).setAudience(TOKEN_URL).setIssuedAt(issuedAt).setExpirationTime(issuedAt + 300).sign(key);
  const response = await fetch(TOKEN_URL, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
  });
  if (!response.ok) throw new Error(AUTH_ERROR);
  const data = await response.json() as { access_token?: unknown; token_type?: unknown; expires_in?: unknown };
  if (typeof data.access_token !== 'string' || !/^[A-Za-z0-9._~+/-]+=*$/.test(data.access_token)
    || typeof data.token_type !== 'string' || data.token_type.toLowerCase() !== 'bearer'
    || typeof data.expires_in !== 'number' || !Number.isSafeInteger(data.expires_in) || data.expires_in <= 0) {
    throw new Error(AUTH_ERROR);
  }
  return { value: data.access_token, expiresAt: (issuedAt + Math.min(3600, data.expires_in)) * 1000 };
}

export async function getFirestoreAccessToken(secret: unknown, projectId: string): Promise<string> {
  try {
    const account = readAccount(secret, projectId);
    if (!cache || account.email !== cache.account.email || account.key !== cache.account.key || account.keyId !== cache.account.keyId) {
      cache = { account };
    }
    const entry = cache;
    if (entry.token && entry.token.expiresAt > Date.now() + 60_000) return entry.token.value;
    entry.refresh ??= exchange(account).then((token) => {
      entry.token = token;
      return token;
    }).finally(() => { entry.refresh = undefined; });
    return (await entry.refresh).value;
  } catch {
    throw new Error(AUTH_ERROR);
  }
}
