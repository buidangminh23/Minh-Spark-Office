import assert from 'node:assert/strict';
import test from 'node:test';
import { createDocumentCloseRegistry } from '../src/lib/documentCloser.ts';

test('an exit request waits for a running tab close and then saves every open document', async () => {
  const registry = createDocumentCloseRegistry();
  const saved: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  registry.register(async () => { saved.push('first'); return true; });
  registry.register(async (close) => { if (close) await gate; saved.push(close ? 'top-close' : 'top-exit'); return true; });
  const closing = registry.save(true);
  const exiting = registry.save(false, true);
  release();
  assert.equal(await closing, true);
  assert.equal(await exiting, true);
  assert.deepEqual(saved, ['top-close', 'top-exit', 'first']);
});

test('duplicate requests of the same kind still share one run', async () => {
  const registry = createDocumentCloseRegistry();
  let runs = 0;
  registry.register(async () => { runs += 1; return true; });
  await Promise.all([registry.save(false), registry.save(false)]);
  assert.equal(runs, 1);
});

test('a failed close does not poison a later exit save', async () => {
  const registry = createDocumentCloseRegistry();
  let fail = true;
  registry.register(async () => !fail);
  assert.equal(await registry.save(true), false);
  fail = false;
  assert.equal(await registry.save(false), true);
});
