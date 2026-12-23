import { strict as assert } from 'node:assert';
import { test } from 'node:test';

process.env.RESEND_API_KEY = 'synthetic-resend-key';
process.env.ANTHROPIC_API_KEY = 'synthetic-anthropic-key';

const { POST: aiPost } = await import('../api/ai.ts');
const { POST: invitePost } = await import('../api/invite-mail.ts');

const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const token = `${encode({ alg: 'RS256', kid: 'kid-1' })}.${encode({ sub: 'user-1', iss: 'x', aud: 'y' })}.${Buffer.from('signature').toString('base64url')}`;
const aiBody = JSON.stringify({ provider: 'claude', app: 'doc', documentName: 'a', turns: [{ role: 'user', content: 'hi' }], context: { label: 'l', text: 't' } });
const inviteBody = JSON.stringify({ teamId: 'T'.repeat(20), inviteIds: ['I'.repeat(24)] });

function call(post: (request: Request) => Promise<Response>, bearer: string, body: string) {
  return post(new Request('https://office.example/api/x', { method: 'POST', headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' }, body }));
}

const endpoints = [['ai', aiPost, aiBody], ['invite-mail', invitePost, inviteBody]] as const;

test('an unreachable key server reports 503 instead of rejecting a valid sign-in', async (t) => {
  for (const [name, post, body] of endpoints) {
    t.mock.method(globalThis, 'fetch', async () => { throw new TypeError('fetch failed'); });
    const response = await call(post, token, body);
    assert.equal(response.status, 503, name);
    assert.equal(((await response.json()) as { code: string }).code, 'auth-unavailable', name);
    t.mock.restoreAll();
  }
});

test('a failing key server answer reports 503', async (t) => {
  for (const [name, post, body] of endpoints) {
    t.mock.method(globalThis, 'fetch', async () => new Response('down', { status: 500 }));
    assert.equal((await call(post, token, body)).status, 503, name);
    t.mock.restoreAll();
  }
});

test('forged and malformed tokens are still rejected with 401', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({ keys: [] }), { status: 200 }));
  for (const [name, post, body] of endpoints) {
    for (const bad of [token, 'abc', 'a.b.c', `${encode({ alg: 'none' })}.${encode({})}.`, '\u00e9.\u00e9.\u00e9']) {
      assert.equal((await call(post, bad, body)).status, 401, `${name} ${bad.slice(0, 12)}`);
    }
  }
});
