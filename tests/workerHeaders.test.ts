import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { headerRulesFor, type HeaderRule } from '../worker/headers.ts';
import worker from '../worker/index.ts';

const rules = (JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8')) as { headers: HeaderRule[] }).headers;

const context = { waitUntil() {} };

function missingAssets() {
  const lookups: string[] = [];
  const lookup = async (key: string) => {
    lookups.push(key);
    return null;
  };
  const env = {
    ASSETS: { fetch: async () => new Response(null, { status: 404 }) },
    LARGE_FILES: { head: lookup, get: lookup },
  };
  return { env, lookups };
}

test('HTTP requests redirect before dispatch and keep the encoded path and query', async () => {
  const request = new Request('http://office.example/api/stats?event=user&next=%2Fabc', { method: 'POST' });
  const response = await worker.fetch(request, missingAssets().env, context);
  assert.equal(response.status, 308);
  assert.equal(response.headers.get('Location'), 'https://office.example/api/stats?event=user&next=%2Fabc');
});

test('HTTPS API and static responses include HSTS even on error', async () => {
  for (const [pathname, status] of [['/missing', 404], ['/api/ai', 405]] as const) {
    const response = await worker.fetch(new Request('https://office.example' + pathname), missingAssets().env, context);
    assert.equal(response.status, status);
    assert.equal(response.headers.get('Strict-Transport-Security'), 'max-age=31536000; includeSubDomains');
  }
});

test('only valid public file paths reach R2 on GET and HEAD cache misses', async () => {
  const { env, lookups } = missingAssets();
  for (const method of ['GET', 'HEAD']) {
    for (const path of ['/downloads/bad%ZZ', '/layout-engine/%E0%A4', '/private/data', '/downloads/..%2Fprivate/data', '/downloads%2Fsecret']) {
      const response = await worker.fetch(new Request('https://office.example' + path, { method }), env, context);
      assert.equal(response.status, 404, path);
    }
  }
  assert.deepEqual(lookups, []);
  for (const key of ['downloads/setup.exe', 'updates/latest.json', 'ocr/vietocr/model.onnx', 'layout-engine/2.3.1/engine.wasm']) {
    for (const method of ['GET', 'HEAD']) {
      await worker.fetch(new Request('https://office.example/' + key, { method }), env, context);
      assert.equal(lookups.pop(), key);
    }
  }
});

function headersFor(pathname: string) {
  const result = new Map<string, string>();
  for (const rule of headerRulesFor(rules, pathname)) for (const { key, value } of rule.headers) result.set(key, value);
  return result;
}

test('headerRulesFor_appShell_getsAppCspAndNoCache', () => {
  const headers = headersFor('/');
  assert.match(headers.get('Content-Security-Policy') ?? '', /wasm-unsafe-eval/);
  assert.equal(headers.get('Cache-Control'), 'no-cache');
  assert.equal(headers.get('X-Frame-Options'), 'SAMEORIGIN');
});

test('headerRulesFor_layoutEngineScript_getsIsolationAndScriptCspOnly', () => {
  const headers = headersFor('/layout-engine/2.3.1/soffice.js');
  assert.equal(headers.get('Cross-Origin-Embedder-Policy'), 'require-corp');
  assert.equal(headers.get('Cross-Origin-Opener-Policy'), 'same-origin');
  assert.equal(headers.get('Content-Security-Policy'), "default-src 'none'; script-src 'self' 'unsafe-eval'; worker-src 'self'; connect-src 'self' blob:");
  assert.equal(headers.get('Cache-Control'), 'public, max-age=31536000, immutable');
});

test('headerRulesFor_seoPage_getsStrictCsp', () => {
  assert.match(headersFor('/gioi-thieu.html').get('Content-Security-Policy') ?? '', /frame-ancestors 'none'/);
});

test('headerRulesFor_firebaseAuthProxy_skipsAppCsp', () => {
  const headers = headersFor('/__/auth/handler');
  assert.equal(headers.has('Content-Security-Policy'), false);
  assert.equal(headers.get('X-Content-Type-Options'), 'nosniff');
});

test('headerRulesFor_updateManifest_isNeverCached', () => {
  assert.equal(headersFor('/updates/latest.json').get('Cache-Control'), 'no-cache');
  assert.equal(headersFor('/ocr/vietocr/vietocr-encoder.onnx').get('Access-Control-Allow-Origin'), '*');
});
