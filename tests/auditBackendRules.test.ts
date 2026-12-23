import { after, before, beforeEach, describe, test } from 'node:test';
import { readFileSync } from 'node:fs';
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, deleteDoc, doc, getDocs, serverTimestamp, setDoc, writeBatch, type Firestore } from 'firebase/firestore';

const TEAM = 'T'.repeat(20);
const ITEM = 'D'.repeat(20);
const REVISION = '12345678-1234-4123-8123-123456789abc';
const LIVE = '87654321-4321-4321-8321-cba987654321';
const people = {
  owner: { uid: 'owner', email: 'owner@example.com' },
  editor: { uid: 'editor', email: 'editor@example.com' },
  viewer: { uid: 'viewer', email: 'viewer@example.com' },
} as const;
type Person = keyof typeof people;

const member = (who: Person, role: string) => ({ uid: people[who].uid, email: people[who].email, name: who, photoURL: '', role, joinedAt: serverTimestamp(), inviteId: '' });
const sharedDocument = (by: string) => ({
  type: 'document', name: 'Biên bản họp', kind: 'doc', description: '', category: '', authorUid: by, authorName: by, createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
  updatedBy: by, updatedByName: by, revision: REVISION, chunkCount: 1, compressedBytes: 100, uncompressedBytes: 400, sha256: 'a'.repeat(64), preview: '', size: 400,
});

describe('audit backend rules', { skip: !process.env.FIRESTORE_EMULATOR_HOST }, () => {
  let environment: RulesTestEnvironment;
  const as = (who: Person) => environment.authenticatedContext(people[who].uid, { email: people[who].email, email_verified: true }).firestore() as unknown as Firestore;

  before(async () => {
    const [host, port] = process.env.FIRESTORE_EMULATOR_HOST!.split(':');
    environment = await initializeTestEnvironment({ projectId: 'demo-minh-office-audit-backend', firestore: { host, port: Number(port), rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8') } });
  });
  after(async () => { await environment?.cleanup(); });

  beforeEach(async () => {
    await environment.clearFirestore();
    await environment.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore() as unknown as Firestore;
      await setDoc(doc(db, 'teams', TEAM), { name: 'Phòng Kỹ thuật', description: '', color: '#2563eb', ownerUid: 'owner', createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
      for (const [who, role] of [['owner', 'owner'], ['editor', 'editor'], ['viewer', 'viewer']] as const) await setDoc(doc(db, 'teams', TEAM, 'members', who), member(who, role));
      await setDoc(doc(db, 'teams', TEAM, 'items', ITEM), sharedDocument('editor'));
      await setDoc(doc(db, 'teams', TEAM, 'items', ITEM, 'live', 'head'), { revision: LIVE, chunkCount: 2, bytes: 8, updatedBy: 'p', updatedByUid: 'editor', updatedByName: 'editor', at: serverTimestamp() });
      await setDoc(doc(db, 'teams', TEAM, 'items', ITEM, 'liveChunks', `${LIVE}_0`), { revision: LIVE, index: 0, data: 'QUJD' });
      await setDoc(doc(db, 'teams', TEAM, 'items', ITEM, 'liveChunks', `${LIVE}_1`), { revision: LIVE, index: 1, data: 'QUJD' });
    });
  });

  test('deleting a shared document lets its author clear the live head and live chunks in the order the client uses', async () => {
    const db = as('editor');
    await assertSucceeds(deleteDoc(doc(db, 'teams', TEAM, 'items', ITEM)));
    for (const name of ['live', 'liveChunks', 'peers', 'signals']) {
      const rest = await getDocs(collection(db, 'teams', TEAM, 'items', ITEM, name));
      if (!rest.size) continue;
      const batch = writeBatch(db);
      rest.docs.forEach((entry) => batch.delete(entry.ref));
      await assertSucceeds(batch.commit().catch((error) => { throw new Error(`deleting ${name} failed: ${error.message}`); }));
    }
    await environment.withSecurityRulesDisabled(async (context) => {
      const remaining = await getDocs(collection(context.firestore() as unknown as Firestore, 'teams', TEAM, 'items', ITEM, 'liveChunks'));
      if (remaining.size) throw new Error(`${remaining.size} live chunks left behind`);
    });
  });
  test('live chunks stay protected while the item exists and from read-only members once it is gone', async () => {
    await assertFails(deleteDoc(doc(as('editor'), 'teams', TEAM, 'items', ITEM, 'liveChunks', `${LIVE}_0`)));
    await environment.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore() as unknown as Firestore;
      await deleteDoc(doc(db, 'teams', TEAM, 'items', ITEM, 'live', 'head'));
      await deleteDoc(doc(db, 'teams', TEAM, 'items', ITEM));
    });
    await assertFails(deleteDoc(doc(as('viewer'), 'teams', TEAM, 'items', ITEM, 'liveChunks', `${LIVE}_0`)));
    await assertSucceeds(deleteDoc(doc(as('editor'), 'teams', TEAM, 'items', ITEM, 'liveChunks', `${LIVE}_0`)));
  });
});
