import assert from 'node:assert/strict';
import test from 'node:test';
import { deleteApp, initializeApp } from 'firebase/app';
import { disableNetwork, initializeFirestore, terminate } from 'firebase/firestore';
import * as Y from 'yjs';
import { createLiveDocument } from '../src/lib/live/liveDoc.ts';
import type { PeerMesh } from '../src/lib/live/peerMesh.ts';

test('an offline shared save ends with a recovery copy instead of hanging', async () => {
  Object.defineProperty(globalThis, 'document', { configurable: true, value: Object.assign(new EventTarget(), { visibilityState: 'visible' }) });
  const interval = globalThis.setInterval;
  globalThis.setInterval = ((run: () => void, ms: number) => interval(run, ms).unref()) as unknown as typeof setInterval;
  const app = initializeApp({ projectId: 'demo-offline', apiKey: 'x', appId: 'x' }, 'audit-shell3');
  const db = initializeFirestore(app, {});
  await disableNetwork(db);
  let kept: Uint8Array | null = null;
  const mesh = { peerId: 'me', send() {}, status: () => 'alone', onMessage: () => () => undefined, onJoin: () => () => undefined } as unknown as PeerMesh;
  const live = createLiveDocument(db, { teamId: 'team', itemId: 'item' }, mesh, {
    canWrite: true, userName: 'A', uid: 'u',
    recovery: { read: async () => null, write: async (update) => { kept = update; }, clear: async () => { kept = null; } },
  });
  live.start();
  live.ydoc.getText('body').insert(0, 'chưa lưu');
  assert.equal(await live.saveWithin(50), false);
  assert.ok(kept);
  const copy = new Y.Doc();
  Y.applyUpdate(copy, kept);
  assert.equal(copy.getText('body').toString(), 'chưa lưu');
  live.ydoc.getText('body').insert(0, 'thêm ');
  assert.equal(await live.saveWithin(50), false);
  const later = new Y.Doc();
  Y.applyUpdate(later, kept!);
  assert.equal(later.getText('body').toString(), 'thêm chưa lưu');
  live.awareness.destroy();
  await terminate(db);
  await deleteApp(app);
  globalThis.setInterval = interval;
});
