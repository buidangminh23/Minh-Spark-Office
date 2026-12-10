import { clientIp } from './clientIp.js';
import { getFirestoreAccessToken, type ServiceAccountBindings } from './serviceAccount.js';

export const COUNTERS = ['downloadsWindows', 'downloadsMac', 'downloadsLinux', 'users'] as const;
export type Counter = (typeof COUNTERS)[number];
export type Stats = Record<Counter, number | null>;

const INSTALLER = /^MinhSparkOffice-\d+\.\d+\.\d+-(windows-x64-vi-Setup\.exe|windows-x64-en-US\.msi|macos-(?:arm64|x64)\.dmg|linux-x64\.deb|linux-x64\.rpm|linux-x64\.AppImage)$/;
const BOT = /bot|crawl|spider|slurp|preview|facebookexternalhit|headless|monitor|curl\/|wget|python-requests|go-http-client/i;
const TIMEOUT_MS = 1500;
const READ_TIMEOUT_MS = 3500;
const READ_ATTEMPTS = 2;
const RECENT_LIMIT = 8192;
const COUNTER_WINDOW_MS = 60_000;
const recent = new Map<string, number>();

export type StatsConfig = { projectId: string; apiKey?: string; fetch: typeof fetch; accessToken?: () => Promise<string> };
export type StatsBindings = ServiceAccountBindings & {
  STATS_RATE_LIMIT?: { limit(options: { key: string }): Promise<{ success: boolean }> };
};

export function statsConfig(bindings?: StatsBindings): StatsConfig {
  const projectId = process.env.FIREBASE_PROJECT_ID || process.env.VITE_FIREBASE_PROJECT_ID || 'minh-spark-office';
  const secret = bindings?.FIREBASE_SERVICE_ACCOUNT ?? process.env.FIREBASE_SERVICE_ACCOUNT;
  return {
    projectId,
    apiKey: process.env.FIREBASE_API_KEY || process.env.VITE_FIREBASE_API_KEY,
    fetch: (input, init) => fetch(input, init),
    accessToken: secret ? () => getFirestoreAccessToken(secret, projectId) : undefined,
  };
}

export function installerCounter(file: string | null): Counter | null {
  const match = file ? INSTALLER.exec(file) : null;
  if (!match) return null;
  if (match[1].startsWith('windows')) return 'downloadsWindows';
  return match[1].startsWith('linux') ? 'downloadsLinux' : 'downloadsMac';
}

export function isBot(userAgent: string | null) {
  return !userAgent || BOT.test(userAgent);
}

function allowLocalIncrement(key: string, now: number) {
  for (const [stored, expires] of recent) {
    if (expires > now) break;
    recent.delete(stored);
  }
  if (recent.has(key) || recent.size >= RECENT_LIMIT) return false;
  recent.set(key, now + COUNTER_WINDOW_MS);
  return true;
}

export async function countEvent(config: StatsConfig, request: Request, counter: Counter, bindings?: StatsBindings) {
  if (!config.accessToken || request.method === 'HEAD' || isBot(request.headers.get('user-agent'))) return false;
  const address = clientIp(request);
  if (!address) return false;
  const key = `office-stats:${counter}:${address}`;
  if (bindings?.STATS_RATE_LIMIT) {
    try {
      if (!(await bindings.STATS_RATE_LIMIT.limit({ key })).success) return false;
    } catch {
      return false;
    }
  } else if (!allowLocalIncrement(key, Date.now())) {
    return false;
  }
  return incrementCounter(config, counter);
}

function documentsUrl(config: StatsConfig) {
  return `https://firestore.googleapis.com/v1/projects/${config.projectId}/databases/(default)/documents`;
}

function withTimeout(signalMs: number) {
  return AbortSignal.timeout(signalMs);
}

export async function incrementCounter(config: StatsConfig, counter: Counter) {
  if (!config.accessToken || !COUNTERS.includes(counter)) return false;
  const name = `projects/${config.projectId}/databases/(default)/documents/publicStats/${counter}`;
  try {
    const token = await config.accessToken();
    const response = await config.fetch(`${documentsUrl(config)}:commit`, {
      method: 'POST', redirect: 'error',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ writes: [{ transform: { document: name, fieldTransforms: [{ fieldPath: 'count', increment: { integerValue: '1' } }] } }] }),
      signal: withTimeout(TIMEOUT_MS),
    });
    return response.ok;
  } catch {
    return false;
  }
}

async function readStatsOnce(config: StatsConfig): Promise<Stats | null> {
  try {
    const response = await config.fetch(`${documentsUrl(config)}:batchGet?key=${encodeURIComponent(config.apiKey ?? '')}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ documents: COUNTERS.map((counter) => `projects/${config.projectId}/databases/(default)/documents/publicStats/${counter}`) }),
      signal: withTimeout(READ_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const rows = await response.json() as { found?: { name: string; fields?: { count?: { integerValue?: string } } }; missing?: string }[];
    const stats: Stats = { downloadsWindows: 0, downloadsMac: 0, downloadsLinux: 0, users: 0 };
    for (const row of rows) {
      if (!row.found) continue;
      const counter = row.found.name.split('/').pop() as Counter;
      if (COUNTERS.includes(counter)) stats[counter] = Number(row.found.fields?.count?.integerValue ?? 0);
    }
    return stats;
  } catch {
    return null;
  }
}

export async function readStats(config: StatsConfig): Promise<Stats> {
  const empty: Stats = { downloadsWindows: null, downloadsMac: null, downloadsLinux: null, users: null };
  if (!config.apiKey) return empty;
  for (let attempt = 0; attempt < READ_ATTEMPTS; attempt += 1) {
    const stats = await readStatsOnce(config);
    if (stats) return stats;
  }
  return empty;
}
