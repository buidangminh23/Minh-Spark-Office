import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, beforeEach, describe, it } from 'node:test';
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { createMockUserToken } from '@firebase/util';
import { deleteDoc, doc, getDoc, serverTimestamp, setDoc, Timestamp, writeBatch, type Firestore } from 'firebase/firestore';
import { quotaDay } from '../api/_shared/addin.ts';
import type { InviteRecord } from '../api/_shared/inviteMail.ts';
import { DAILY_MAIL_LIMIT, finishInviteMail, MAX_MAIL_ATTEMPTS, REFUSED_COOLDOWN_MS, RESEND_COOLDOWN_MS, reserveInviteMail } from '../api/_shared/inviteMailQuota.ts';

describe('invite mail reservations', { skip: !process.env.FIRESTORE_EMULATOR_HOST }, () => {
  const project = 'demo-office-invite-mail';
  const emulator = process.env.FIRESTORE_EMULATOR_HOST!;
  const teamId = 'T'.repeat(20);
  const uid = 'sender';
  const token = createMockUserToken({ sub: uid, email: 'sender@example.org', email_verified: true }, project);
  const localRequest: typeof fetch = (input, options) => fetch(String(input).replace('https://firestore.googleapis.com', `http://${emulator}`), options);
  const claim = (invites: InviteRecord[], resend = false) => reserveInviteMail(project, uid, token, invites, localRequest, resend);
  const claimed = async (invites: InviteRecord[], resend = false) => {
    const result = await claim(invites, resend);
    assert.equal(result.status, 'claimed');
    return result.status === 'claimed' ? result.claims : [];
  };
  const receiptOf = (invite: InviteRecord) => doc(db, 'inviteMailUsage', uid, 'teams', teamId, 'receipts', invite.id);
  const forceReceipt = (invite: InviteRecord, data: object) => environment.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore() as unknown as Firestore, 'inviteMailUsage', uid, 'teams', teamId, 'receipts', invite.id), data);
  });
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
    assert.deepEqual(await claim(invites.slice(0, 3)), { status: 'claimed', invites: [], claims: [] });
    assert.equal((await getDoc(doc(db, 'inviteMailUsage', uid))).data()?.count, 3);
  });

  it('accepts full batches, enforces the daily cap atomically, and preserves receipts after rollover', async () => {
    assert.equal((await claim(invites.slice(0, 20))).status, 'claimed');
    assert.equal((await claim(invites.slice(20, 40))).status, 'claimed');
    assert.deepEqual(await claim(invites.slice(40)), { status: 'limit' });
    await environment.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore() as unknown as Firestore, 'inviteMailUsage', uid), { day: quotaDay(Date.now()) - 1, count: DAILY_MAIL_LIMIT });
    });
    assert.deepEqual(await claim([invites[0], invites[40]]), { status: 'claimed', invites: [invites[40]], claims: [{ invite: invites[40], attempts: 1 }] });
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

  it('sends a rejected email again after a minute without using up an attempt, and a sent one only on request after the cooldown', async () => {
    const [invite] = invites;
    const first = await claimed([invite]);
    assert.equal((await getDoc(receiptOf(invite))).data()?.state, 'pending');
    await finishInviteMail(project, uid, token, first, 'failed', localRequest);
    const refused = await claim([invite], true);
    assert.ok(refused.status === 'cooldown' && refused.refused);
    await assertFails(setDoc(receiptOf(invite), { state: 'pending', attempts: 1, at: serverTimestamp() }));
    for (let round = 0; round < MAX_MAIL_ATTEMPTS + 1; round++) {
      await forceReceipt(invite, { state: 'failed', attempts: 1, at: Timestamp.fromMillis(Date.now() - REFUSED_COOLDOWN_MS - 30_000) });
      const retry = await claimed([invite]);
      assert.equal(retry[0].attempts, 1);
      if (round < MAX_MAIL_ATTEMPTS) await finishInviteMail(project, uid, token, retry, 'failed', localRequest);
    }
    const second = [{ invite, attempts: 1 }];
    await finishInviteMail(project, uid, token, second, 'sent', localRequest);
    assert.deepEqual(await claimed([invite]), []);
    const early = await claim([invite], true);
    assert.equal(early.status, 'cooldown');
    assert.ok(early.status === 'cooldown' && early.retryAt > Date.now() + RESEND_COOLDOWN_MS - 60_000);
    await assertFails(setDoc(receiptOf(invite), { state: 'pending', attempts: 2, at: serverTimestamp() }));
    await forceReceipt(invite, { state: 'sent', attempts: 1, at: Timestamp.fromMillis(Date.now() - RESEND_COOLDOWN_MS - 30_000) });
    assert.equal((await claimed([invite], true))[0].attempts, 2);
    assert.equal((await getDoc(doc(db, 'inviteMailUsage', uid))).data()?.count, MAX_MAIL_ATTEMPTS + 3);
  });

  it('resends invitations claimed by the previous version and stops at the attempt limit', async () => {
    const [invite] = invites;
    await assertSucceeds(setDoc(receiptOf(invite), { claimed: true }));
    assert.equal((await claimed([invite], true))[0].attempts, 2);
    await forceReceipt(invite, { state: 'sent', attempts: MAX_MAIL_ATTEMPTS, at: Timestamp.fromMillis(Date.now() - 3_600_000) });
    assert.deepEqual(await claim([invite], true), { status: 'exhausted' });
    await assertFails(setDoc(receiptOf(invite), { state: 'pending', attempts: MAX_MAIL_ATTEMPTS + 1, at: serverTimestamp() }));
    await assertFails(setDoc(receiptOf(invite), { state: 'pending', attempts: 1, at: serverTimestamp() }));
    await assertFails(setDoc(receiptOf(invites[1]), { state: 'sent', attempts: 1, at: serverTimestamp() }));
  });

  it('claims, records and claims again a full batch of twenty', async () => {
    const batch = invites.slice(0, 20);
    await finishInviteMail(project, uid, token, await claimed(batch), 'failed', localRequest);
    for (const invite of batch) await forceReceipt(invite, { state: 'failed', attempts: 1, at: Timestamp.fromMillis(Date.now() - 120_000) });
    assert.equal((await claimed(batch, true)).length, 20);
  });

  it('awards the last daily slot to just one concurrent reservation', async () => {
    const usage = doc(db, 'inviteMailUsage', uid);
    await setDoc(usage, { day: quotaDay(Date.now()), count: DAILY_MAIL_LIMIT - 1 });
    const results = await Promise.all([claim(invites.slice(0, 1)), claim(invites.slice(1, 2))]);
    assert.deepEqual(results.map((result) => result.status).sort(), ['claimed', 'limit']);
    assert.equal((await getDoc(usage)).data()?.count, DAILY_MAIL_LIMIT);
  });
});
