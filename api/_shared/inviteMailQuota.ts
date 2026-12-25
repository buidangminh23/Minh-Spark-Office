import { quotaDay } from './addin.js';
import type { InviteRecord } from './inviteMail.js';

export const DAILY_MAIL_LIMIT = 40;
export const MAX_MAIL_ATTEMPTS = 5;
export const RESEND_COOLDOWN_MS = 10 * 60 * 1000;
export const REFUSED_COOLDOWN_MS = 60 * 1000;
const CLOCK_MARGIN_MS = 5_000;

type UsageDocument = { name: string; updateTime: string; fields: Record<string, { integerValue?: string; stringValue?: string; timestampValue?: string }> };
type ReadResult = { found?: UsageDocument; missing?: string };
export type MailClaim = { invite: InviteRecord; attempts: number };
type MailReservation =
  | { status: 'claimed'; invites: InviteRecord[]; claims: MailClaim[] }
  | { status: 'cooldown'; retryAt: number; refused: boolean }
  | { status: 'exhausted' }
  | { status: 'limit' };

const receiptName = (root: string, uid: string, invite: InviteRecord) => `${root}/inviteMailUsage/${uid}/teams/${invite.teamId}/receipts/${invite.id}`;
const serverTime = [{ fieldPath: 'at', setToServerValue: 'REQUEST_TIME' }];
const receiptFields = (state: 'pending' | 'sent' | 'failed', attempts: number) => ({ state: { stringValue: state }, attempts: { integerValue: String(attempts) } });

function receiptStatus(document: UsageDocument, resend: boolean, now: number) {
  const { state, attempts, at } = document.fields;
  const used = Number(attempts?.integerValue ?? 1);
  const failed = state?.stringValue === 'failed';
  if (!failed && !resend) return { kind: 'claimed' as const };
  if (!failed && used >= MAX_MAIL_ATTEMPTS) return { kind: 'exhausted' as const };
  const last = Date.parse(at?.timestampValue ?? '');
  const retryAt = Number.isFinite(last) ? last + (failed ? REFUSED_COOLDOWN_MS : RESEND_COOLDOWN_MS) + CLOCK_MARGIN_MS : 0;
  return retryAt > now ? { kind: 'cooldown' as const, retryAt, refused: failed } : { kind: 'open' as const, attempts: failed ? used : used + 1 };
}

function first(waits: { retryAt: number; refused: boolean }[]) {
  const { retryAt, refused } = waits.reduce((soonest, wait) => (wait.retryAt < soonest.retryAt ? wait : soonest));
  return { retryAt, refused };
}

export async function reserveInviteMail(project: string, uid: string, token: string, invites: InviteRecord[], request = fetch, resend = false): Promise<MailReservation> {
  const root = `projects/${project}/databases/(default)/documents`;
  const url = `https://firestore.googleapis.com/v1/${root}`;
  const usage = `${root}/inviteMailUsage/${uid}`;
  const receipt = (invite: InviteRecord) => receiptName(root, uid, invite);
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const documents = [usage, ...invites.map(receipt)];
  for (let attempt = 0; attempt < 3; attempt++) {
    const current = await request(`${url}:batchGet`, { method: 'POST', headers, body: JSON.stringify({ documents }) });
    if (!current.ok) throw new Error('Could not read mail reservations');
    const results: ReadResult[] = await current.json();
    const snapshot = new Map(results.map(({ found, missing }) => [found?.name ?? missing, found]));
    if (!documents.every((name) => snapshot.has(name))) throw new Error('Incomplete mail reservation snapshot');
    const now = Date.now();
    const claims: MailClaim[] = [];
    const waits: { retryAt: number; refused: boolean }[] = [];
    let exhausted = false;
    for (const invite of invites) {
      if (invite.expireAt <= now) continue;
      const known = snapshot.get(receipt(invite));
      const status = known ? receiptStatus(known, resend, now) : { kind: 'open' as const, attempts: 1 };
      if (status.kind === 'open') claims.push({ invite, attempts: status.attempts });
      else if (status.kind === 'cooldown') waits.push(status);
      else if (status.kind === 'exhausted') exhausted = true;
    }
    if (!claims.length) {
      if (waits.length) return { status: 'cooldown', ...first(waits) };
      return exhausted ? { status: 'exhausted' } : { status: 'claimed', invites: [], claims: [] };
    }
    const day = quotaDay(now);
    const previous = snapshot.get(usage);
    const count = previous && Number(previous.fields.day.integerValue) === day ? Number(previous.fields.count.integerValue) : 0;
    const next = count + claims.length;
    if (next > DAILY_MAIL_LIMIT) return { status: 'limit' };
    const writes = [
      {
        update: { name: usage, fields: { day: { integerValue: String(day) }, count: { integerValue: String(next) } } },
        currentDocument: previous ? { updateTime: previous.updateTime } : { exists: false },
      },
      ...claims.map(({ invite, attempts }) => {
        const known = snapshot.get(receipt(invite));
        return {
          update: { name: receipt(invite), fields: receiptFields('pending', attempts) },
          updateTransforms: serverTime,
          currentDocument: known ? { updateTime: known.updateTime } : { exists: false },
        };
      }),
    ];
    const committed = await request(`${url}:commit`, { method: 'POST', headers, body: JSON.stringify({ writes }) });
    if (committed.ok) return { status: 'claimed', invites: claims.map(({ invite }) => invite), claims };
    if (committed.status !== 409 && committed.status !== 400 && committed.status !== 412 && committed.status !== 403) break;
  }
  throw new Error('Could not reserve invite mail');
}

export async function finishInviteMail(project: string, uid: string, token: string, claims: MailClaim[], state: 'sent' | 'failed', request = fetch) {
  const root = `projects/${project}/databases/(default)/documents`;
  const writes = claims.map(({ invite, attempts }) => ({
    update: { name: receiptName(root, uid, invite), fields: receiptFields(state, attempts) },
    updateTransforms: serverTime,
    currentDocument: { exists: true },
  }));
  const response = await request(`https://firestore.googleapis.com/v1/${root}:commit`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ writes }),
  });
  if (!response.ok) throw new Error(`Could not record mail result: HTTP ${response.status}`);
}
