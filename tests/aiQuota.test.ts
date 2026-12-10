import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { after, before, beforeEach, describe, it } from 'node:test';
import { assertFails, initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { createMockUserToken } from '@firebase/util';
import { deleteDoc, doc, getDoc, setDoc, type Firestore } from 'firebase/firestore';
import { quotaDay } from '../api/_shared/addin.ts';
import { reserveAiQuota } from '../api/_shared/aiQuota.ts';

describe('private AI quota ledger', { skip: !process.env.FIRESTORE_EMULATOR_HOST }, () => {
  const projectId = 'demo-office-ai-quota';
  const emulator = process.env.FIRESTORE_EMULATOR_HOST!;
  const local: typeof fetch = (input, init) => fetch(String(input).replace('https://firestore.googleapis.com', `http://${emulator}`), init);
  let environment: RulesTestEnvironment;
  let time: number;
  const user = (uid: string) => environment.authenticatedContext(uid).firestore() as unknown as Firestore;
  const reserve = (uid = 'alice', ip = '192.0.2.1', limits = { uid: 3, global: 5, ip: 5 }, request = local) => reserveAiQuota({
    projectId, uid, ip, userToken: createMockUserToken({ sub: uid }, projectId), getAccessToken: async () => 'owner',
    request, limits, now: () => time,
  });
  const reason = (result: Awaited<ReturnType<typeof reserve>>) => result.ok ? 'allowed' : result.code;
  before(async () => {
    const [host, port] = emulator.split(':');
    environment = await initializeTestEnvironment({ projectId, firestore: { host, port: Number(port), rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8') } });
  });
  beforeEach(async () => { time = Date.now(); await environment.clearFirestore(); });
  after(async () => { await environment?.cleanup(); });

  it('preserves prior user charges and keeps all private ledger operations inaccessible to users', async () => {
    const db = user('alice');
    await setDoc(doc(db, 'aiUsage', 'alice'), { count: 1, day: quotaDay(time) });
    const reservation = await reserve();
    assert.ok(reservation.ok);
    assert.equal(reservation.remaining, 1);
    await reservation.finish(true);
    await reservation.finish(false);
    assert.equal(reason(await reserve()), 'allowed');
    assert.equal(reason(await reserve()), 'quota');
    const daily = doc(db, 'aiQuotaLedger', 'daily');
    await assertFails(getDoc(daily));
    await assertFails(deleteDoc(daily));
    await assertFails(setDoc(daily, { state: '{}' }));
  });

  it('awards the last global slot atomically and releases a failed call exactly once', async () => {
    const limits = { uid: 3, global: 1, ip: 5 };
    const results = await Promise.all([reserve('alice', '192.0.2.1', limits), reserve('bob', '192.0.2.2', limits)]);
    assert.deepEqual(results.map(reason).sort(), ['allowed', 'global-quota']);
    const winner = results.find((result) => result.ok)!;
    await Promise.all([winner.finish(false), winner.finish(false)]);
    const retry = await reserve('carol', '192.0.2.3', limits);
    assert.ok(retry.ok);
    await winner.finish(false);
    assert.equal(reason(await reserve('dave', '192.0.2.4', limits)), 'global-quota');
  });

  it('retains IP attempts on failure and shares a rolling minute across accounts', async () => {
    const limits = { uid: 3, global: 5, ip: 1 };
    const reservation = await reserve('alice', '192.0.2.1', limits);
    assert.ok(reservation.ok);
    await reservation.finish(false);
    assert.equal(reason(await reserve('bob', '192.0.2.1', limits)), 'ip-rate-limit');
    assert.equal(reason(await reserve('bob', '192.0.2.2', limits)), 'allowed');
    time += 60_000;
    assert.equal(reason(await reserve('bob', '192.0.2.1', limits)), 'allowed');
  });

  it('recovers an ambiguous commit and an ambiguous refund without double-counting', async () => {
    let loseResponse = true;
    const flaky: typeof fetch = async (input, init) => {
      const response = await local(input, init);
      if (String(input).endsWith(':commit') && response.ok && loseResponse) {
        loseResponse = false;
        throw new Error('Disconnected after commit');
      }
      return response;
    };
    const limits = { uid: 1, global: 1, ip: 2 };
    const first = await reserve('alice', '192.0.2.1', limits, flaky);
    assert.ok(first.ok);
    assert.equal(first.remaining, 0);
    loseResponse = true;
    await first.finish(false);
    assert.equal(reason(await reserve('alice', '192.0.2.1', limits)), 'allowed');
  });

  it('rotates on the Vietnam day boundary and isolates late refunds from the new day', async () => {
    time = Date.UTC(2026, 11, 9, 16, 59, 59);
    const limits = { uid: 1, global: 1, ip: 5 };
    const yesterday = await reserve('alice', '192.0.2.1', limits);
    assert.ok(yesterday.ok);
    time += 1_000;
    assert.equal(reason(await reserve('alice', '192.0.2.1', limits)), 'allowed');
    await yesterday.finish(false);
    assert.equal(reason(await reserve('alice', '192.0.2.1', limits)), 'quota');
  });
});
