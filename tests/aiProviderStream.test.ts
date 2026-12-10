import assert from 'node:assert/strict';
import { test } from 'node:test';
import { providerStream } from '../api/_shared/providerStream.ts';
import { AddinProviderError, runProvider } from '../api/_shared/run.ts';

test('a completed stream keeps its reservation and emits the provider output', async () => {
  const settlements: boolean[] = [];
  const stream = providerStream(new AbortController().signal, async (emit) => {
    emit('one');
    emit('two');
  }, async (keep) => { settlements.push(keep); });
  assert.equal(await new Response(stream).text(), 'onetwo');
  assert.deepEqual(settlements, [true]);
});

test('a mid-stream provider failure refunds once before reporting the error', async () => {
  const settlements: boolean[] = [];
  const stream = providerStream(new AbortController().signal, async (emit) => {
    emit('partial');
    throw new AddinProviderError('Lỗi dịch vụ.', 502);
  }, async (keep) => { settlements.push(keep); });
  assert.equal(await new Response(stream).text(), 'partial\u0000ERROR:Lỗi dịch vụ.');
  assert.deepEqual(settlements, [false]);
});

test('a request aborted before dispatch refunds without calling the provider', async () => {
  let calls = 0;
  const settlements: boolean[] = [];
  const stream = providerStream(AbortSignal.abort(), async () => { calls++; }, async (keep) => { settlements.push(keep); });
  assert.match(await new Response(stream).text(), /ERROR/);
  assert.equal(calls, 0);
  assert.deepEqual(settlements, [false]);
});

test('a truncated ChatGPT event stream refunds even after delivering text', async (t) => {
  const event = { type: 'response.output_text.delta', delta: 'partial' };
  t.mock.method(globalThis, 'fetch', async () => new Response(`data: ${JSON.stringify(event)}\n\n`, {
    headers: { 'Content-Type': 'text/event-stream' },
  }));
  const settlements: boolean[] = [];
  const stream = providerStream(new AbortController().signal, (emit, signal) => runProvider({
    app: 'doc', provider: 'chatgpt', documentName: '', turns: [{ role: 'user', content: 'test' }], context: { label: '', text: '' },
  }, 'synthetic-test-key', emit, signal), async (keep) => { settlements.push(keep); });
  assert.match(await new Response(stream).text(), /^partial\u0000ERROR:/);
  assert.deepEqual(settlements, [false]);
});

test('cancelling a dispatched stream aborts work and keeps the reservation', async () => {
  const done = Promise.withResolvers<boolean>();
  const stream = providerStream(new AbortController().signal, async (emit, signal) => {
    emit('partial');
    await new Promise<void>((_, reject) => signal.addEventListener('abort', () => reject(new Error()), { once: true }));
  }, async (keep) => { done.resolve(keep); });
  const reader = stream.getReader();
  assert.equal(new TextDecoder().decode((await reader.read()).value), 'partial');
  await reader.cancel();
  assert.equal(await done.promise, true);
});
