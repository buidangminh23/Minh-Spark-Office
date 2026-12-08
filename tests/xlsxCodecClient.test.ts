import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CodecTimeoutError, codecJobTimeoutMs, createCodecClient, type CodecJob, type CodecWorkerLike } from '../src/lib/xlsxCodecClient.ts';
import type { CodecRequest, CodecResponse } from '../src/lib/xlsxCodecProtocol.ts';
import type { WorkbookData } from '../src/lib/sheetTypes.ts';

type Behaviour = 'answer' | 'hang' | 'crash';
class FakeWorker implements CodecWorkerLike {
  onmessage: ((event: MessageEvent<CodecResponse>) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onmessageerror: ((event: unknown) => void) | null = null;
  terminated = false;
  received: CodecRequest[] = [];
  constructor(private behaviour: Behaviour) {}
  postMessage(message: CodecRequest) {
    this.received.push(message);
    if (this.behaviour === 'hang') return;
    queueMicrotask(() => {
      if (this.terminated) return;
      if (this.behaviour === 'crash') this.onerror?.(new Error('worker crashed'));
      else this.onmessage?.({ data: { id: message.id, ok: true, result: new ArrayBuffer(message.id) } } as MessageEvent<CodecResponse>);
    });
  }
  terminate() { this.terminated = true; }
}

const workbook = (cells: number): WorkbookData => ({
  id: 'wb', name: 'wb', appVersion: '1', locale: 'vi', styles: {}, sheetOrder: ['s'],
  sheets: { s: { id: 's', name: 's', cellData: { 0: Object.fromEntries(Array.from({ length: cells }, (_, column) => [column, { v: column }])) } } },
} as unknown as WorkbookData);
const readJob = (bytes = 8): CodecJob => ({ op: 'read', buffer: new ArrayBuffer(bytes), fileName: 'book.xlsx' });

function harness(plan: Array<Behaviour | 'refuse'>, timeoutMs = 25) {
  const workers: FakeWorker[] = [];
  let attempts = 0;
  let fallbacks = 0;
  const client = createCodecClient({
    createWorker: () => {
      const behaviour = plan[Math.min(attempts++, plan.length - 1)];
      if (behaviour === 'refuse') throw new Error('Workers are blocked');
      const worker = new FakeWorker(behaviour);
      workers.push(worker);
      return worker;
    },
    runOnMainThread: async () => { fallbacks++; return new ArrayBuffer(99); },
    timeoutFor: () => timeoutMs,
    idleMs: 5,
  });
  return { client, workers, attempts: () => attempts, fallbacks: () => fallbacks };
}

test('a hung spreadsheet worker is terminated, its job rejects, and the next job gets a fresh worker', async () => {
  const { client, workers, fallbacks } = harness(['hang', 'answer']);
  await assert.rejects(client.run(readJob()), CodecTimeoutError);
  assert.equal(workers[0].terminated, true);
  assert.equal(fallbacks(), 0);
  const result = await client.run(readJob());
  assert.ok(result instanceof ArrayBuffer);
  assert.equal(workers.length, 2);
  assert.equal(workers[1].received.length, 1);
  assert.equal(fallbacks(), 0);
  client.dispose();
});

test('one worker crash falls back for that job only and does not disable the worker for the session', async () => {
  const { client, workers, fallbacks } = harness(['answer', 'crash', 'answer']);
  await client.run(readJob());
  client.dispose();
  assert.equal((await client.run(readJob()) as ArrayBuffer).byteLength, 99);
  assert.equal(fallbacks(), 1);
  assert.equal(client.usesWorker(), true);
  assert.notEqual((await client.run(readJob()) as ArrayBuffer).byteLength, 99);
  assert.equal(workers.length, 3);
  assert.equal(fallbacks(), 1);
  client.dispose();
});

test('a worker that cannot be constructed or keeps failing on start moves every job to the main thread', async () => {
  const refused = harness(['refuse']);
  await refused.client.run(readJob());
  await refused.client.run(readJob());
  assert.equal(refused.attempts(), 1);
  assert.equal(refused.fallbacks(), 2);
  assert.equal(refused.client.usesWorker(), false);
  const failing = harness(['crash']);
  await failing.client.run(readJob());
  assert.equal(failing.client.usesWorker(), true);
  await failing.client.run(readJob());
  assert.equal(failing.client.usesWorker(), false);
  await failing.client.run(readJob());
  assert.equal(failing.attempts(), 2);
  assert.equal(failing.fallbacks(), 3);
});

test('jobs waiting behind a hung job are not lost when the worker is stopped', async () => {
  const { client, fallbacks } = harness(['hang', 'answer'], 20);
  const first = client.run(readJob());
  const second = client.run(readJob());
  await assert.rejects(first, CodecTimeoutError);
  assert.ok(await second instanceof ArrayBuffer);
  assert.equal(fallbacks(), 1);
  client.dispose();
});

test('the worker deadline grows with the payload and stays bounded', () => {
  const small = codecJobTimeoutMs(readJob(1024));
  const large = codecJobTimeoutMs(readJob(40 * 1024 * 1024));
  assert.ok(small >= 60_000);
  assert.ok(large > small + 5 * 60_000);
  assert.ok(codecJobTimeoutMs(readJob(900 * 1024 * 1024)) <= 20 * 60_000);
  assert.ok(codecJobTimeoutMs({ op: 'write', workbook: workbook(200_000) }) > codecJobTimeoutMs({ op: 'write', workbook: workbook(10) }));
});
