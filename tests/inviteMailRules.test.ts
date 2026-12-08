import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, beforeEach, describe, it } from 'node:test';
import { assertFails, initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { createMockUserToken } from '@firebase/util';
import { deleteDoc, doc, getDoc, setDoc, Timestamp, writeBatch, type Firestore } from 'firebase/firestore';
import { quotaDay } from '../api/_shared/addin.ts';
import type { InviteRecord } from '../api/_shared/inviteMail.ts';
import { DAILY_MAIL_LIMIT, reserveInviteMail } from '../api/_shared/inviteMailQuota.ts';

describe('invite mail reservations', { skip: !process.env.FIRESTORE_EMULATOR_HOST }, () => {
  const project = 'demo-office-invite-mail';
  const emulator = process.env.FIRESTORE_EMULATOR_HOST!;
  const teamId = 'T'.repeat(20);
  const uid = 'sender';
  const token = createMockUserToken({ sub: uid, email: 'sender@example.org', email_verified: true }, project);
  const localRequest: typeof fetch = (input, options) => fetch(String(input).replace('https://firestore.googleapis.com', `http://${emulator}`), options);
  const claim = (invites: InviteRecord[]) => reserveInviteMail(project, uid, token, invites, localRequest);
  let environment: RulesTestEnvironment;
  let db: Firestore;
  let invites: InviteRecord[];
  before(async () => {
    const [host, port] = emulator.split(':');
    environment = await initializeTestEnvironment({ projectId: project, firestore: { host, port: Number(port), rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8') } });
    db = environment.authenticatedContext(uid, { email_verified: true, email: 'sender@example.org' }).firestore() as unknown as Firestore;
  });
  after(async () => { await environment?.cleanup(); });
  beforeEach(async () => {
    await environment.clearFirestore();
    invites = Array.from({ length: DAILY_MAIL_LIMIT + 1 }, (_, index) => ({
      teamId, id: String(index).padStart(24, '0'), email: 'guest@example.org', role: 'viewer', invitedBy: uid,
      invitedByName: '', teamName: 'Team', createdAt: Date.now(), expireAt: Date.now() + 86_400_000,
    }));
    await environment.withSecurityRulesDisabled(async (context) => {
      const setup = context.firestore() as unknown as Firestore;
      const batch = writeBatch(setup);
      for (const invite of invites) batch.set(doc(setup, 'teams', teamId, 'invites', invite.id), { invitedBy: uid, expireAt: Timestamp.fromMillis(invite.expireAt) });
      await batch.commit();
    });
  });

  it('claims overlapping batches only once and only charges newly claimed recipients', async () => {
    const results = await Promise.all([claim(invites.slice(0, 2)), claim(invites.slice(1, 3))]);
    const ids = results.flatMap((result) => result.status === 'claimed' ? result.invites.map((invite) => invite.id) : []);
    assert.deepEqual(ids.sort(), invites.slice(0, 3).map((invite) => invite.id));
    assert.deepEqual(await claim(invites.slice(0, 3)), { status: 'claimed', invites: [] });
    assert.equal((await getDoc(doc(db, 'inviteMailUsage', uid))).data()?.count, 3);
  });

  it('accepts full batches, enforces the daily cap atomically, and preserves receipts after rollover', async () => {
    assert.equal((await claim(invites.slice(0, 20))).status, 'claimed');
    assert.equal((await claim(invites.slice(20, 40))).status, 'claimed');
    assert.deepEqual(await claim(invites.slice(40)), { status: 'limit' });
    await environment.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore() as unknown as Firestore, 'inviteMailUsage', uid), { day: quotaDay(Date.now()) - 1, count: DAILY_MAIL_LIMIT });
    });
    assert.deepEqual(await claim([invites[0], invites[40]]), { status: 'claimed', invites: [invites[40]] });
    assert.equal((await getDoc(doc(db, 'inviteMailUsage', uid))).data()?.count, 1);
  });

  it('requires a verified sender and protects receipts and counters from reset', async () => {
    const usage = doc(db, 'inviteMailUsage', uid);
    await claim(invites.slice(0, 2));
    await assertFails(deleteDoc(usage));
    await assertFails(setDoc(usage, { day: quotaDay(Date.now()), count: 1 }));
    await assertFails(setDoc(usage, { day: quotaDay(Date.now()) - 1, count: 2 }));
    await assertFails(deleteDoc(doc(db, 'inviteMailUsage', uid, 'teams', teamId, 'receipts', invites[0].id)));
    const unverified = createMockUserToken({ sub: uid, email_verified: false, email: 'sender@example.org' }, project);
    await assert.rejects(reserveInviteMail(project, uid, unverified, invites.slice(2, 3), localRequest));
    const stranger = createMockUserToken({ sub: 'other', email_verified: true, email: 'other@example.org' }, project);
    await assert.rejects(reserveInviteMail(project, 'other', stranger, invites.slice(2, 3), localRequest));
  });

  it('awards the last daily slot to just one concurrent reservation', async () => {
    const usage = doc(db, 'inviteMailUsage', uid);
    await setDoc(usage, { day: quotaDay(Date.now()), count: DAILY_MAIL_LIMIT - 1 });
    const results = await Promise.all([claim(invites.slice(0, 1)), claim(invites.slice(1, 2))]);
    assert.deepEqual(results.map((result) => result.status).sort(), ['claimed', 'limit']);
    assert.equal((await getDoc(usage)).data()?.count, DAILY_MAIL_LIMIT);
  });
});
