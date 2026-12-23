import assert from 'node:assert/strict';
import test from 'node:test';
import { deleteApp, initializeApp } from 'firebase/app';
import { disableNetwork, doc, getDocFromCache, initializeFirestore, setDoc, terminate } from 'firebase/firestore';
import { createTeamStore, toItem } from '../src/lib/teamStore.ts';

test('editing the name of a shared item keeps content that a teammate saved meanwhile', async () => {
  const app = initializeApp({ projectId: 'demo-offline', apiKey: 'x', appId: 'x' }, 'audit-shell3-team');
  const db = initializeFirestore(app, {});
  await disableNetwork(db);
  const ref = doc(db, 'teams', 'team', 'items', 'item');
  const stored = { type: 'document', kind: 'doc', name: 'Cũ', description: '', category: '', authorUid: 'a', revision: 'first', chunkCount: 1 };
  void setDoc(ref, stored).catch(() => undefined);
  const opened = toItem(await getDocFromCache(ref))!;
  void setDoc(ref, { ...stored, revision: 'second', chunkCount: 3 }).catch(() => undefined);
  const store = createTeamStore(db, { uid: 'u', email: 'u@example.com', name: 'U', photoURL: '' });
  void store.updateItemInfo(opened, { name: ' Mới ', category: 'Kế toán' }).catch(() => undefined);
  const after = toItem(await getDocFromCache(ref))!;
  assert.deepEqual([after.name, after.category, after.revision, after.chunkCount, after.updatedBy], ['Mới', 'Kế toán', 'second', 3, 'u']);
  await terminate(db);
  await deleteApp(app);
});
