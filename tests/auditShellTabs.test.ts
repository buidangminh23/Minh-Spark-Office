import assert from 'node:assert/strict';
import test from 'node:test';
import { saveTabFrames, type TabFrameApi } from '../src/lib/documentTabs.ts';

const frame = (log: string[], id: string, result: boolean | 'throw'): TabFrameApi => ({
  rename: () => undefined,
  save: async () => {
    log.push(id);
    if (result === 'throw') throw new Error('save failed');
    return result;
  },
});

test('saving every tab frame stops at the first failure and reports it', async () => {
  const log: string[] = [];
  const apis: Record<string, TabFrameApi> = { a: frame(log, 'a', true), b: frame(log, 'b', false), c: frame(log, 'c', true) };
  assert.equal(await saveTabFrames(['a', 'b', 'c'], (id) => apis[id]), false);
  assert.deepEqual(log, ['a', 'b']);
});

test('frames that have not booted are skipped and thrown saves count as failures', async () => {
  const log: string[] = [];
  const apis: Record<string, TabFrameApi> = { a: frame(log, 'a', true), c: frame(log, 'c', 'throw') };
  assert.equal(await saveTabFrames(['a', 'pending'], (id) => apis[id]), true);
  assert.equal(await saveTabFrames(['c'], (id) => apis[id]), false);
});
