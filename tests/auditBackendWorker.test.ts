import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import worker from '../worker/index.ts';

const context = { waitUntil() {} };

function bucketWith(size: number, range: { offset?: number; length?: number; suffix?: number } | undefined) {
  const object = {
    body: new Response('x'.repeat(10)).body!,
    size,
    httpEtag: '"abc"',
    range,
    writeHttpMetadata(headers: Headers) { headers.set('Content-Type', 'application/octet-stream'); },
  };
  return {
    ASSETS: { fetch: async () => new Response(null, { status: 404 }) },
    LARGE_FILES: { head: async () => object, get: async () => object },
  };
}

function contentRange(response: Response) {
  const match = /^bytes (-?\d+)-(-?\d+)\/(\d+)$/.exec(response.headers.get('Content-Range') ?? '');
  assert.ok(match, `malformed Content-Range: ${response.headers.get('Content-Range')}`);
  return { start: Number(match[1]), end: Number(match[2]), size: Number(match[3]) };
}

test('a suffix range longer than the file is served from byte zero', async () => {
  const response = await worker.fetch(new Request('https://office.example/downloads/a.exe', { headers: { Range: 'bytes=-1000' } }), bucketWith(500, { suffix: 1000 }), context);
  assert.equal(response.status, 206);
  assert.deepEqual(contentRange(response), { start: 0, end: 499, size: 500 });
  assert.equal(response.headers.get('Content-Length'), '500');
});

test('a range ending past the file is clamped to the last byte', async () => {
  const response = await worker.fetch(new Request('https://office.example/downloads/a.exe', { headers: { Range: 'bytes=100-9999' } }), bucketWith(500, { offset: 100, length: 9900 }), context);
  assert.equal(response.status, 206);
  assert.deepEqual(contentRange(response), { start: 100, end: 499, size: 500 });
  assert.equal(response.headers.get('Content-Length'), '400');
});

test('a normal range keeps its exact window', async () => {
  const response = await worker.fetch(new Request('https://office.example/downloads/a.exe', { headers: { Range: 'bytes=10-19' } }), bucketWith(500, { offset: 10, length: 10 }), context);
  assert.deepEqual(contentRange(response), { start: 10, end: 19, size: 500 });
  assert.equal(response.headers.get('Content-Length'), '10');
});

import { fetchIndices } from '../api/_shared/market.ts';

test('one failing index feed does not hide the indices that answered', async () => {
  const fetcher = async (url: string) => {
    if (url.endsWith('/HNXIndex')) return new Response('down', { status: 503 });
    return new Response(JSON.stringify({ data: { indexValue: 1200.5, change: 1, changePercent: 0.1, time: 1_700_000_000_000 } }));
  };
  const quotes = await fetchIndices(fetcher);
  assert.deepEqual(quotes.map((quote) => quote.id).sort(), ['idx-VN30', 'idx-VNINDEX']);
});

test('every index feed failing still reports an error', async () => {
  await assert.rejects(fetchIndices(async () => new Response('down', { status: 503 })), /HTTP 503/);
});
