import { quotaDay } from './addin.js';
import type { InviteRecord } from './inviteMail.js';

export const DAILY_MAIL_LIMIT = 40;

type UsageDocument = { name: string; updateTime: string; fields: Record<string, { integerValue?: string }> };
type ReadResult = { found?: UsageDocument; missing?: string };
type MailReservation = { status: 'claimed'; invites: InviteRecord[] } | { status: 'limit' };

export async function reserveInviteMail(project: string, uid: string, token: string, invites: InviteRecord[], request = fetch): Promise<MailReservation> {
  const root = `projects/${project}/databases/(default)/documents`;
  const url = `https://firestore.googleapis.com/v1/${root}`;
  const usage = `${root}/inviteMailUsage/${uid}`;
  const receipt = (invite: InviteRecord) => `${usage}/teams/${invite.teamId}/receipts/${invite.id}`;
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
  const documents = [usage, ...invites.map(receipt)];
  for (let attempt = 0; attempt < 3; attempt++) {
    const current = await request(`${url}:batchGet`, { method: 'POST', headers, body: JSON.stringify({ documents }) });
    if (!current.ok) throw new Error('Could not read mail reservations');
    const results: ReadResult[] = await current.json();
    const snapshot = new Map(results.map(({ found, missing }) => [found?.name ?? missing, found]));
    if (!documents.every((name) => snapshot.has(name))) throw new Error('Incomplete mail reservation snapshot');
    const now = Date.now();
    const available = invites.filter((invite) => !snapshot.get(receipt(invite)) && invite.expireAt > now);
    if (!available.length) return { status: 'claimed', invites: [] };
    const day = quotaDay(now);
    const previous = snapshot.get(usage);
    const count = previous && Number(previous.fields.day.integerValue) === day ? Number(previous.fields.count.integerValue) : 0;
    const next = count + available.length;
    if (next > DAILY_MAIL_LIMIT) return { status: 'limit' };
    const writes = [
      {
        update: { name: usage, fields: { day: { integerValue: String(day) }, count: { integerValue: String(next) } } },
        currentDocument: previous ? { updateTime: previous.updateTime } : { exists: false },
      },
      ...available.map((invite) => ({
        update: { name: receipt(invite), fields: { claimed: { booleanValue: true } } },
        currentDocument: { exists: false },
      })),
    ];
    const committed = await request(`${url}:commit`, { method: 'POST', headers, body: JSON.stringify({ writes }) });
    if (committed.ok) return { status: 'claimed', invites: available };
    if (committed.status !== 409 && committed.status !== 400 && committed.status !== 412 && committed.status !== 403) break;
  }
  throw new Error('Could not reserve invite mail');
}
