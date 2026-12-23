import assert from 'node:assert/strict';
import test from 'node:test';
import { toItem } from '../src/lib/teamStore.ts';

const snapshot = (data: Record<string, unknown>) => ({ id: 'item', data: () => data, ref: { parent: { parent: { id: 'team' } } } }) as never;

test('team items keep the pdf kind they were published with', () => {
  for (const kind of ['doc', 'sheet', 'slide', 'pdf']) {
    assert.equal(toItem(snapshot({ kind, type: 'template', name: 'x' }))?.kind, kind);
  }
  assert.equal(toItem(snapshot({ kind: 'image', name: 'x' }))?.kind, 'doc');
});
