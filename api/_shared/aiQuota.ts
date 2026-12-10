import { quotaDay } from './addin.js';

function limit(value: string | undefined, fallback: number, maximum = Number.MAX_SAFE_INTEGER) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? Math.min(parsed, maximum) : fallback;
}

export const AI_DAILY_LIMIT = limit(process.env.AI_DAILY_LIMIT, 30);
export const AI_GLOBAL_DAILY_LIMIT = limit(process.env.AI_GLOBAL_DAILY_LIMIT, 300, 4096);
export const AI_IP_PER_MINUTE = limit(process.env.AI_IP_PER_MINUTE, 6, 1000);

type DailyLedger = { day: number; debits: Record<string, string> };
type IpShard = { attempts: Record<string, number[]> };
type Limits = { uid: number; global: number; ip: number };
type Params = {
  projectId: string; uid: string; userToken: string; ip: string; getAccessToken: () => Promise<string>;
  request?: typeof fetch; now?: () => number; limits?: Limits;
};
type Stored = { name: string; updateTime: string; fields: { state: { stringValue: string } } };
type ReadRow = { found?: Stored; missing?: string };
type Reservation = { ok: true; remaining: number; finish: (success: boolean) => Promise<void> }
  | { ok: false; status: number; error: string; code: string };

function denied(code: string, error: string): Reservation {
  return { ok: false, status: 429, code, error };
}

async function fingerprint(value: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function writeState(name: string, previous: Stored | undefined, state: DailyLedger | IpShard) {
  return {
    update: { name, fields: { state: { stringValue: JSON.stringify(state) } } },
    currentDocument: previous ? { updateTime: previous.updateTime } : { exists: false },
  };
}

function ledgerState(doc: Stored | undefined, day: number): DailyLedger {
  if (!doc) return { day, debits: {} };
  const ledger: DailyLedger = JSON.parse(doc.fields.state.stringValue);
  if (ledger.day > day) throw new Error('AI quota clock mismatch');
  return ledger.day === day ? ledger : { day, debits: {} };
}

export async function reserveAiQuota(params: Params): Promise<Reservation> {
  const { projectId, uid, userToken, ip, getAccessToken, request = fetch, now = Date.now } = params;
  const limits = params.limits ?? { uid: AI_DAILY_LIMIT, global: AI_GLOBAL_DAILY_LIMIT, ip: AI_IP_PER_MINUTE };
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId)) throw new Error('Invalid AI quota project');
  if (!ip || !uid || Array.from(uid).length > 128 || uid.includes('/') || uid === '.' || uid === '..' || /^__.*__$/s.test(uid)) {
    throw new Error('Invalid AI quota identity');
  }
  const root = `projects/${projectId}/databases/(default)/documents`;
  const url = `https://firestore.googleapis.com/v1/${root}`;
  const dailyName = `${root}/aiQuotaLedger/daily`;
  const [userKey, ipKey] = await Promise.all([fingerprint(uid), fingerprint(ip)]);
  const ipName = `${root}/aiQuotaLedger/ip-${ipKey.slice(0, 2)}`;
  const id = crypto.randomUUID();
  const day = quotaDay(now());
  let outcome: boolean | undefined;

  async function read(names: string[]) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const token = await getAccessToken();
      try {
        const response = await request(`${url}:batchGet`, {
          method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ documents: names }), signal: AbortSignal.timeout(5000), redirect: 'error',
        });
        if (response.ok) {
          const rows: ReadRow[] = await response.json();
          const docs = new Map(rows.map(({ found, missing }) => [found?.name ?? missing, found]));
          if (names.every((name) => docs.has(name))) return docs;
        } else if (response.status < 500 && response.status !== 429 && response.status !== 408) break;
      } catch {
        if (attempt === 2) break;
      }
      await new Promise((resolve) => setTimeout(resolve, 50 * (attempt + 1)));
    }
    throw new Error('Could not read AI quota');
  }

  async function commit(writes: ReturnType<typeof writeState>[]) {
    const token = await getAccessToken();
    let response: Response;
    try {
      response = await request(`${url}:commit`, {
        method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ writes }), signal: AbortSignal.timeout(5000), redirect: 'error',
      });
    } catch {
      return false;
    }
    if (response.ok) return true;
    if ([400, 408, 409, 412, 429].includes(response.status) || response.status >= 500) return false;
    throw new Error('Could not write AI quota');
  }

  async function finish(success: boolean) {
    outcome ??= success;
    if (outcome) return;
    for (let attempt = 0; attempt <= 6; attempt++) {
      const doc = (await read([dailyName])).get(dailyName);
      if (!doc) return;
      const ledger: DailyLedger = JSON.parse(doc.fields.state.stringValue);
      if (ledger.day !== day || ledger.debits[id] !== userKey) return;
      if (attempt === 6) break;
      delete ledger.debits[id];
      if (await commit([writeState(dailyName, doc, ledger)])) return;
    }
    throw new Error('Could not refund AI quota');
  }

  const legacy = await request(`${url}/aiUsage/${encodeURIComponent(uid)}`, {
    headers: { Authorization: `Bearer ${userToken}` }, signal: AbortSignal.timeout(5000), redirect: 'error',
  });
  let baseline = 0;
  if (legacy.ok) {
    const { fields } = await legacy.json() as { fields: { day: { integerValue: string }; count: { integerValue: string } } };
    if (Number(fields.day.integerValue) === day) baseline = Number(fields.count.integerValue);
    if (!Number.isSafeInteger(baseline) || baseline < 0) throw new Error('Invalid legacy AI usage');
  } else if (legacy.status !== 404) {
    throw new Error('Could not read legacy AI usage');
  }

  for (let attempt = 0; attempt <= 6; attempt++) {
    const docs = await read([dailyName, ipName]);
    const timestamp = now();
    if (quotaDay(timestamp) !== day) throw new Error('AI quota day changed');
    const ledger = ledgerState(docs.get(dailyName), day);
    const users = Object.values(ledger.debits);
    const used = baseline + users.filter((key) => key === userKey).length;
    if (ledger.debits[id] === userKey) return { ok: true, remaining: Math.max(0, limits.uid - used), finish };
    if (attempt === 6) break;
    if (used >= limits.uid) return denied('quota', `Đã dùng hết ${limits.uid} lượt miễn phí hôm nay. Nhập API key riêng trong Cài đặt add-in để dùng tiếp, hoặc quay lại vào ngày mai.`);
    if (users.length >= limits.global) return denied('global-quota', 'Office 23 đã dùng hết hạn mức AI chung hôm nay. Hãy thử lại vào ngày mai.');
    const ipDoc = docs.get(ipName);
    const shard: IpShard = ipDoc ? JSON.parse(ipDoc.fields.state.stringValue) : { attempts: {} };
    for (const [key, times] of Object.entries(shard.attempts)) {
      const recent = times.filter((time) => time > timestamp - 60_000);
      if (recent.length) shard.attempts[key] = recent;
      else delete shard.attempts[key];
    }
    const times = shard.attempts[ipKey] ?? [];
    if (times.length >= limits.ip) return denied('ip-rate-limit', 'Mạng này gửi quá nhiều yêu cầu AI. Hãy thử lại sau một phút.');
    shard.attempts[ipKey] = [...times, timestamp];
    if (JSON.stringify(shard).length > 500_000) return denied('ip-rate-limit', 'Mạng đang gửi quá nhiều yêu cầu AI. Hãy thử lại sau một phút.');
    ledger.debits[id] = userKey;
    if (await commit([writeState(dailyName, docs.get(dailyName), ledger), writeState(ipName, ipDoc, shard)])) {
      return { ok: true, remaining: limits.uid - used - 1, finish };
    }
  }
  throw new Error('Could not reserve AI quota');
}
