import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync } from 'node:crypto';
import { clientIp } from '../api/_shared/clientIp.ts';
import { countEvent, incrementCounter, installerCounter, isBot, readStats } from '../api/_shared/stats.ts';

describe('download and usage counters', () => {
  test('only release installers map to a platform counter', () => {
    assert.equal(installerCounter('MinhSparkOffice-0.2.32-windows-x64-vi-Setup.exe'), 'downloadsWindows');
    assert.equal(installerCounter('MinhSparkOffice-0.2.32-windows-x64-en-US.msi'), 'downloadsWindows');
    assert.equal(installerCounter('MinhSparkOffice-0.2.32-macos-arm64.dmg'), 'downloadsMac');
    assert.equal(installerCounter('MinhSparkOffice-0.2.32-linux-x64.deb'), 'downloadsLinux');
    assert.equal(installerCounter('MinhSparkOffice-0.2.32-linux-x64.AppImage'), 'downloadsLinux');
    assert.equal(installerCounter('MinhSparkOffice-0.3.10-linux-x64.rpm'), 'downloadsLinux');
    assert.equal(installerCounter('MinhSparkOffice-0.3.10-macos-x64.dmg'), 'downloadsMac');
    assert.equal(installerCounter('MinhSparkOffice-0.2.32-linux-x64.AppImage.sig'), null);
    assert.equal(installerCounter('MinhSparkOffice-0.2.32-linux-arm64.deb'), null);
    assert.equal(installerCounter('MinhSparkOffice-0.2.32-macos-arm64.app.tar.gz'), null);
    assert.equal(installerCounter('../SHA256SUMS.txt'), null);
    assert.equal(installerCounter('MinhSparkOffice-0.2.32-windows-x64-vi-Setup.exe?x=1'), null);
    assert.equal(installerCounter(null), null);
  });

  test('bots and missing user agents are not counted', () => {
    assert.equal(isBot('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0 Safari/537.36'), false);
    assert.equal(isBot('Googlebot/2.1'), true);
    assert.equal(isBot('curl/8.4.0'), true);
    assert.equal(isBot(null), true);
  });

  test('the runtime determines which IP header is authoritative', () => {
    const previous = process.env.VERCEL;
    try {
      const request = new Request('https://office.example', { headers: {
        'cf-connecting-ip': '192.0.2.1', 'x-forwarded-for': '192.0.2.2', 'x-vercel-forwarded-for': '192.0.2.3',
      } });
      delete process.env.VERCEL;
      assert.equal(clientIp(request), null);
      process.env.VERCEL = '1';
      assert.equal(clientIp(request), '192.0.2.3');
      Object.assign(request, { cf: {} });
      assert.equal(clientIp(request), '192.0.2.1');
      request.headers.delete('cf-connecting-ip');
      assert.equal(clientIp(request), null);
      request.headers.set('cf-connecting-ip', '192.0.2.1, 192.0.2.3');
      assert.equal(clientIp(request), null);
    } finally {
      if (previous === undefined) delete process.env.VERCEL;
      else process.env.VERCEL = previous;
    }
  });

  test('concurrent duplicate increments share a cooldown per IP and counter', async (t) => {
    let now = Date.now();
    t.mock.method(Date, 'now', () => now);
    let writes = 0;
    const config = { projectId: 'unit', accessToken: async () => 'unit-token', fetch: async () => { writes++; return new Response(); } };
    const request = Object.assign(new Request('https://office.example', { headers: { 'user-agent': 'Mozilla/5.0', 'cf-connecting-ip': '192.0.2.10' } }), { cf: {} });
    const duplicate = () => countEvent(config, request, 'users');
    assert.deepEqual(await Promise.all([duplicate(), duplicate()]), [true, false]);
    assert.equal(await countEvent(config, request, 'downloadsMac'), true);
    now += 59_999;
    assert.equal(await duplicate(), false);
    now++;
    assert.equal(await duplicate(), true);
    assert.equal(writes, 3);
  });

  test('edge rate limits gate writes and fail closed while HEAD probes skip counting', async () => {
    let writes = 0;
    const config = { projectId: 'unit', accessToken: async () => 'unit-token', fetch: async () => { writes++; return new Response(); } };
    const keys: string[] = [];
    const bindings = { STATS_RATE_LIMIT: { limit: async ({ key }: { key: string }) => {
      keys.push(key);
      return { success: false };
    } } };
    const request = Object.assign(new Request('https://office.example', { headers: { 'user-agent': 'Mozilla/5.0', 'cf-connecting-ip': '2001:db8::1' } }), { cf: {} });
    assert.equal(await countEvent(config, request, 'users', bindings), false);
    assert.equal(await countEvent(config, Object.assign(new Request(request, { method: 'HEAD' }), { cf: {} }), 'downloadsMac', bindings), false);
    assert.deepEqual(keys, ['office-stats:users:2001:db8::1']);
    assert.equal(await countEvent(config, request, 'users', { STATS_RATE_LIMIT: { limit: async () => { throw new Error('unavailable'); } } }), false);
    request.headers.set('user-agent', 'curl/8.4.0');
    assert.equal(await countEvent(config, request, 'users', bindings), false);
    assert.equal(keys.length, 1);
    assert.equal(writes, 0);
  });

  test('stats and download routes both honor the edge limit and keep installer redirects usable', async (t) => {
    const previous = process.env.FIREBASE_PROJECT_ID;
    const projectId = 'demo-office-stats-api';
    process.env.FIREBASE_PROJECT_ID = projectId;
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const secret = JSON.stringify({
      type: 'service_account', project_id: projectId, private_key_id: 'unit-key',
      client_email: 'test@demo-office-stats-api.iam.gserviceaccount.com',
      private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
      token_uri: 'https://oauth2.googleapis.com/token',
    });
    try {
      const [stats, download] = await Promise.all([import('../api/stats.ts'), import('../api/download.ts')]);
      let writes = 0;
      t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input) === 'https://oauth2.googleapis.com/token') {
          return Response.json({ access_token: 'unit-token', expires_in: 3600, token_type: 'Bearer' });
        }
        assert.equal(String(input), `https://firestore.googleapis.com/v1/projects/${projectId}/databases/(default)/documents:commit`);
        assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer unit-token');
        writes++;
        return new Response();
      });
      const user = Object.assign(new Request('https://office.example/api/stats?event=user', {
        method: 'POST', headers: { 'user-agent': 'Mozilla/5.0', 'cf-connecting-ip': '192.0.2.12' },
      }), { cf: {} });
      const file = 'MinhSparkOffice-0.3.19-linux-x64.deb';
      const installer = Object.assign(new Request('https://office.example/api/download?file=' + file, { headers: user.headers }), { cf: {} });
      const seen = new Set<string>();
      const bindings = { FIREBASE_SERVICE_ACCOUNT: secret, STATS_RATE_LIMIT: { limit: async ({ key }: { key: string }) => {
        const success = !seen.has(key);
        seen.add(key);
        return { success };
      } } };
      assert.equal((await stats.POST(user, bindings)).status, 204);
      assert.equal((await stats.POST(user, bindings)).status, 202);
      for (let attempt = 0; attempt < 2; attempt++) {
        const redirect = await download.GET(installer, bindings);
        assert.equal(redirect.status, 302);
        assert.equal(redirect.headers.get('location'), '/downloads/' + file);
      }
      assert.equal(writes, 2);
    } finally {
      if (previous === undefined) delete process.env.FIREBASE_PROJECT_ID;
      else process.env.FIREBASE_PROJECT_ID = previous;
    }
  });

  test('increment sends an atomic transform only with service authorization, even when a public key exists', async () => {
    const calls: { url: string; body: unknown; authorization: string | null }[] = [];
    const config = { projectId: 'p', apiKey: 'k', fetch: (async (url: string, init: RequestInit) => {
      assert.equal(init.redirect, 'error');
      calls.push({ url, body: JSON.parse(String(init.body)), authorization: new Headers(init.headers).get('authorization') });
      return new Response('{}');
    }) as typeof fetch };
    const accessToken = async () => 'service-token';
    assert.equal(await incrementCounter({ ...config, accessToken }, 'unknown' as never), false);
    const ok = await incrementCounter({ ...config, accessToken }, 'downloadsMac');
    assert.equal(ok, true);
    assert.match(calls[0].url, /documents:commit$/);
    assert.equal(calls[0].authorization, 'Bearer service-token');
    assert.deepEqual(calls[0].body, { writes: [{ transform: { document: 'projects/p/databases/(default)/documents/publicStats/downloadsMac', fieldTransforms: [{ fieldPath: 'count', increment: { integerValue: '1' } }] } }] });
    assert.equal(await incrementCounter({ ...config, accessToken, fetch: async () => { throw new Error('offline'); } }, 'users'), false);
    assert.equal(await incrementCounter(config, 'users'), false);
    assert.equal(await incrementCounter({ ...config, accessToken: async () => { throw new Error('unavailable'); } }, 'users'), false);
    assert.equal(calls.length, 1);
  });

  test('missing counters read as zero and failures read as null', async () => {
    const rows = [
      { found: { name: 'projects/p/databases/(default)/documents/publicStats/downloadsWindows', fields: { count: { integerValue: '1064' } } } },
      { missing: 'projects/p/databases/(default)/documents/publicStats/downloadsMac' },
      { found: { name: 'projects/p/databases/(default)/documents/publicStats/users', fields: { count: { integerValue: '37' } } } },
    ];
    const stats = await readStats({ projectId: 'p', apiKey: 'k', fetch: async (input, init) => {
      assert.match(String(input), /documents:batchGet\?key=k$/);
      assert.equal(new Headers(init?.headers).has('authorization'), false);
      return Response.json(rows);
    } });
    assert.deepEqual(stats, { downloadsWindows: 1064, downloadsMac: 0, downloadsLinux: 0, users: 37 });
    const failed = await readStats({ projectId: 'p', apiKey: 'k', fetch: (async () => new Response('', { status: 403 })) as typeof fetch });
    assert.deepEqual(failed, { downloadsWindows: null, downloadsMac: null, downloadsLinux: null, users: null });
  });

  test('a slow or failed first read is retried before giving up', async () => {
    let calls = 0;
    const rows = [{ found: { name: 'projects/p/databases/(default)/documents/publicStats/users', fields: { count: { integerValue: '61' } } } }];
    const flaky = (async () => {
      calls += 1;
      if (calls === 1) throw new DOMException('timed out', 'TimeoutError');
      return new Response(JSON.stringify(rows));
    }) as typeof fetch;
    const stats = await readStats({ projectId: 'p', apiKey: 'k', fetch: flaky });
    assert.equal(calls, 2);
    assert.deepEqual(stats, { downloadsWindows: 0, downloadsMac: 0, downloadsLinux: 0, users: 61 });
  });
});
