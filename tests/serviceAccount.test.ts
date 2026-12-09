import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import test from 'node:test';
import { jwtVerify } from 'jose';
import { getFirestoreAccessToken } from '../api/_shared/serviceAccount.ts';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const project = 'demo-office';
const endpoint = 'https://oauth2.googleapis.com/token';
const account = {
  type: 'service_account', project_id: project, client_email: `office@${project}.iam.gserviceaccount.com`,
  private_key: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(), private_key_id: 'test-signing-key', token_uri: endpoint,
};
const unavailable = { message: 'Firestore service authentication unavailable' };

test('Firestore grant signs only the datastore scope and shares one refresh across callers', async (t) => {
  let calls = 0;
  let now = Date.now();
  t.mock.method(Date, 'now', () => now);
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    calls++;
    assert.equal(url, endpoint);
    assert.equal(init.method, 'POST');
    assert.equal(init.redirect, 'error');
    assert.ok(init.signal instanceof AbortSignal);
    const form = init.body as URLSearchParams;
    assert.equal(form.get('grant_type'), 'urn:ietf:params:oauth:grant-type:jwt-bearer');
    const { payload, protectedHeader } = await jwtVerify(form.get('assertion')!, publicKey, {
      algorithms: ['RS256'], issuer: account.client_email, audience: endpoint, currentDate: new Date(now),
    });
    assert.equal(protectedHeader.kid, account.private_key_id);
    assert.equal(payload.scope, 'https://www.googleapis.com/auth/datastore');
    assert.equal(payload.sub, undefined);
    assert.equal(payload.iat, Math.floor(now / 1000));
    assert.equal(payload.exp! - payload.iat!, 300);
    return Response.json({ access_token: `test-token-${calls}`, token_type: 'Bearer', expires_in: 3600 });
  });
  assert.deepEqual(await Promise.all([account, JSON.stringify(account), { ...account }].map((binding) =>
    getFirestoreAccessToken(binding, project))), ['test-token-1', 'test-token-1', 'test-token-1']);
  now += 3500_000;
  assert.equal(await getFirestoreAccessToken(account, project), 'test-token-1');
  now += 60_000;
  assert.equal(await getFirestoreAccessToken(account, project), 'test-token-2');
  assert.equal(calls, 2);
});

test('invalid credentials, external endpoints and rotated keys cannot reuse a previous token', async (t) => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    return Response.json({ access_token: 'current-key-token', token_type: 'Bearer', expires_in: 3600 });
  });
  const current = { ...account, private_key_id: 'before-rotation' };
  assert.equal(await getFirestoreAccessToken(current, project), 'current-key-token');
  for (const binding of [
    undefined, 'bad-json', { ...current, type: 'authorized_user' }, { ...current, project_id: 'other-project' },
    { ...current, token_uri: 'https://untrusted.invalid/' }, { ...current, client_email: 'name@example.com' },
    { ...current, client_email: 'x@y@demo-office.iam.gserviceaccount.com' }, { ...current, private_key: 'test-key-after-rotation' },
  ]) await assert.rejects(getFirestoreAccessToken(binding, project), unavailable);
  assert.equal(calls, 1);
});

test('failed exchanges expose a generic error and allow the next request to retry', async (t) => {
  const binding = { ...account, private_key_id: 'test-recovery' };
  const attempts = [
    () => { throw new Error('private network diagnostics'); },
    () => new Response('private provider diagnostics', { status: 403 }),
    () => Response.json({ access_token: 'test-token', token_type: 'Bearer', expires_in: 0 }),
    () => Response.json({ access_token: 'test-token', token_type: 'unexpected', expires_in: 3600 }),
    () => Response.json({ access_token: 'test-token', token_type: 'Bearer', expires_in: 3600 }),
  ];
  t.mock.method(globalThis, 'fetch', () => attempts.shift()!());
  for (let index = 0; index < 4; index++) await assert.rejects(getFirestoreAccessToken(binding, project), unavailable);
  assert.equal(await getFirestoreAccessToken(binding, project), 'test-token');
});
