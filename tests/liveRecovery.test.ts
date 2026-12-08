import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as Y from 'yjs';
import { createLiveRecovery, liveRecoveryKey } from '../src/lib/live/liveRecovery.ts';

test('a failed shared save keeps a recovery copy per team item until it is cleared', async () => {
  const first = createLiveRecovery('team-a', 'item-1');
  const second = createLiveRecovery('team-a', 'item-2');
  assert.notEqual(liveRecoveryKey('team-a', 'item-1'), liveRecoveryKey('team-a', 'item-2'));
  assert.equal(await first.read(), null);

  const source = new Y.Doc();
  source.getText('body').insert(0, 'chưa kịp lưu');
  await first.write(Y.encodeStateAsUpdate(source));
  assert.equal(await second.read(), null);

  const reopened = new Y.Doc();
  reopened.getText('body').insert(0, 'bản trên máy chủ ');
  const kept = await first.read();
  assert.ok(kept);
  Y.applyUpdate(reopened, kept);
  assert.match(reopened.getText('body').toString(), /chưa kịp lưu/);
  assert.match(reopened.getText('body').toString(), /bản trên máy chủ/);

  await first.clear();
  assert.equal(await first.read(), null);
});
