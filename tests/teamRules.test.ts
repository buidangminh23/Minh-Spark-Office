import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { readFileSync } from 'node:fs';
import { assertFails, assertSucceeds, initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, collectionGroup, deleteDoc, doc, getDoc, getDocs, query, serverTimestamp, setDoc, Timestamp, updateDoc, where, writeBatch, type Firestore } from 'firebase/firestore';
import { createTeamStore } from '../src/lib/teamStore.ts';
import { createLiveDocument } from '../src/lib/live/liveDoc.ts';
import type { PeerMesh } from '../src/lib/live/peerMesh.ts';
import type { FileContent } from '../src/lib/storage.ts';

const TEAM = 'T'.repeat(20);
const INVITE = 'I'.repeat(24);
const ITEM = 'M'.repeat(20);
const REVISION = '12345678-1234-4123-8123-123456789abc';
const people = {
  owner: { uid: 'owner', email: 'owner@example.com' },
  admin: { uid: 'admin', email: 'admin@example.com' },
  editor: { uid: 'editor', email: 'editor@example.com' },
  viewer: { uid: 'viewer', email: 'viewer@example.com' },
  guest: { uid: 'guest', email: 'guest@example.com' },
  stranger: { uid: 'stranger', email: 'stranger@example.com' },
} as const;
type Person = keyof typeof people;

const team = (ownerUid = 'owner', name = 'Phòng Kỹ thuật') => ({ name, description: '', color: '#2563eb', ownerUid, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
const member = (who: Person, role: string, inviteId = '') => ({ uid: people[who].uid, email: people[who].email, name: who, photoURL: '', role, joinedAt: serverTimestamp(), inviteId });
const invite = (email: string, role: string, invitedBy = 'owner', teamName = 'Phòng Kỹ thuật', ttlMs = 3 * 86400000) => ({ email, role, invitedBy, invitedByName: invitedBy, teamName, createdAt: serverTimestamp(), expireAt: Timestamp.fromMillis(Date.now() + ttlMs) });
const item = (by: string, type = 'template', revision = REVISION) => ({
  type, name: 'Biên bản họp', kind: 'doc', description: '', category: '', authorUid: by, authorName: by, createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
  updatedBy: by, updatedByName: by, revision, chunkCount: 1, compressedBytes: 100, uncompressedBytes: 400, sha256: 'a'.repeat(64), preview: '', size: 400,
});
const chunk = (revision = REVISION) => ({ revision, index: 0, data: 'QUJD' });

describe('team rules', { skip: !process.env.FIRESTORE_EMULATOR_HOST }, () => {
  let environment: RulesTestEnvironment;
  const cache = new Map<string, Firestore>();
  const as = (who: Person, verified = true) => {
    const key = `${who}:${verified}`;
    if (!cache.has(key)) cache.set(key, environment.authenticatedContext(people[who].uid, { email: people[who].email, email_verified: verified }).firestore() as unknown as Firestore);
    return cache.get(key)!;
  };

  before(async () => {
    const [host, port] = process.env.FIRESTORE_EMULATOR_HOST!.split(':');
    environment = await initializeTestEnvironment({ projectId: 'demo-minh-office-teams', firestore: { host, port: Number(port), rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8') } });
  });
  after(async () => { await environment?.cleanup(); });

  beforeEach(async () => {
    cache.clear();
    await environment.clearFirestore();
    await environment.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore() as unknown as Firestore;
      await setDoc(doc(db, 'teams', TEAM), team());
      for (const [who, role] of [['owner', 'owner'], ['admin', 'admin'], ['editor', 'editor'], ['viewer', 'viewer']] as const) await setDoc(doc(db, 'teams', TEAM, 'members', people[who].uid), member(who, role));
      await setDoc(doc(db, 'teams', TEAM, 'items', ITEM), item('editor'));
      await setDoc(doc(db, 'teams', TEAM, 'items', ITEM, 'chunks', `${REVISION}_0`), chunk());
    });
  });

  test('a signed-in user creates a team only together with their owner membership', async () => {
    const db = as('stranger');
    const id = 'N'.repeat(20);
    await assertFails(setDoc(doc(db, 'teams', id), team('stranger')));
    const batch = writeBatch(db);
    batch.set(doc(db, 'teams', id), team('stranger'));
    batch.set(doc(db, 'teams', id, 'members', 'stranger'), member('stranger', 'owner'));
    await assertSucceeds(batch.commit());
    const forged = writeBatch(as('guest'));
    forged.set(doc(as('guest'), 'teams', 'X'.repeat(20)), team('owner'));
    forged.set(doc(as('guest'), 'teams', 'X'.repeat(20), 'members', 'guest'), member('guest', 'owner'));
    await assertFails(forged.commit());
  });

  test('only members read the team, its members and items', async () => {
    await assertSucceeds(getDoc(doc(as('viewer'), 'teams', TEAM)));
    await assertSucceeds(getDocs(collection(as('viewer'), 'teams', TEAM, 'members')));
    await assertSucceeds(getDocs(collection(as('viewer'), 'teams', TEAM, 'items')));
    await assertSucceeds(getDoc(doc(as('viewer'), 'teams', TEAM, 'items', ITEM, 'chunks', `${REVISION}_0`)));
    await assertFails(getDoc(doc(as('stranger'), 'teams', TEAM)));
    await assertFails(getDocs(collection(as('stranger'), 'teams', TEAM, 'items')));
    await assertFails(getDoc(doc(as('stranger'), 'teams', TEAM, 'items', ITEM, 'chunks', `${REVISION}_0`)));
    await assertSucceeds(getDocs(query(collectionGroup(as('viewer'), 'members'), where('uid', '==', 'viewer'))));
    await assertFails(getDocs(query(collectionGroup(as('viewer'), 'members'), where('uid', '==', 'owner'))));
  });

  test('invites follow the role ladder', async () => {
    await assertSucceeds(setDoc(doc(as('owner'), 'teams', TEAM, 'invites', INVITE), invite('guest@example.com', 'admin')));
    await assertSucceeds(setDoc(doc(as('admin'), 'teams', TEAM, 'invites', 'J'.repeat(24)), invite('a@example.com', 'editor', 'admin')));
    await assertFails(setDoc(doc(as('admin'), 'teams', TEAM, 'invites', 'K'.repeat(24)), invite('b@example.com', 'admin', 'admin')));
    await assertFails(setDoc(doc(as('editor'), 'teams', TEAM, 'invites', 'L'.repeat(24)), invite('c@example.com', 'viewer', 'editor')));
    await assertFails(setDoc(doc(as('owner'), 'teams', TEAM, 'invites', 'O'.repeat(24)), invite('d@example.com', 'owner')));
    await assertFails(setDoc(doc(as('owner'), 'teams', TEAM, 'invites', 'P'.repeat(24)), invite('e@example.com', 'viewer', 'owner', 'Tên khác')));
    await assertFails(setDoc(doc(as('owner'), 'teams', TEAM, 'invites', 'Q'.repeat(24)), invite('f@example.com', 'viewer', 'owner', 'Phòng Kỹ thuật', 30 * 86400000)));
    await assertFails(setDoc(doc(as('owner'), 'teams', TEAM, 'invites', 'R'.repeat(24)), invite('Upper@Example.com', 'viewer')));
  });

  test('only the invited verified email can read and accept the invite', async () => {
    await assertSucceeds(setDoc(doc(as('owner'), 'teams', TEAM, 'invites', INVITE), invite('guest@example.com', 'editor')));
    await assertFails(getDoc(doc(as('stranger'), 'teams', TEAM, 'invites', INVITE)));
    await assertSucceeds(getDoc(doc(as('guest'), 'teams', TEAM, 'invites', INVITE)));
    await assertSucceeds(getDocs(query(collectionGroup(as('guest'), 'invites'), where('email', '==', 'guest@example.com'))));
    await assertFails(getDocs(query(collectionGroup(as('stranger'), 'invites'), where('email', '==', 'guest@example.com'))));

    const steal = writeBatch(as('stranger'));
    steal.set(doc(as('stranger'), 'teams', TEAM, 'members', 'stranger'), { ...member('stranger', 'editor', INVITE) });
    steal.delete(doc(as('stranger'), 'teams', TEAM, 'invites', INVITE));
    await assertFails(steal.commit());

    const promote = writeBatch(as('guest'));
    promote.set(doc(as('guest'), 'teams', TEAM, 'members', 'guest'), member('guest', 'admin', INVITE));
    promote.delete(doc(as('guest'), 'teams', TEAM, 'invites', INVITE));
    await assertFails(promote.commit());

    await assertFails(setDoc(doc(as('guest'), 'teams', TEAM, 'members', 'guest'), member('guest', 'editor', INVITE)));

    const unverified = writeBatch(as('guest', false));
    unverified.set(doc(as('guest', false), 'teams', TEAM, 'members', 'guest'), member('guest', 'editor', INVITE));
    unverified.delete(doc(as('guest', false), 'teams', TEAM, 'invites', INVITE));
    await assertFails(unverified.commit());

    const accept = writeBatch(as('guest'));
    accept.set(doc(as('guest'), 'teams', TEAM, 'members', 'guest'), member('guest', 'editor', INVITE));
    accept.delete(doc(as('guest'), 'teams', TEAM, 'invites', INVITE));
    await assertSucceeds(accept.commit());
    await assertSucceeds(getDoc(doc(as('guest'), 'teams', TEAM)));
  });

  for (const change of ['demotion', 'removal'] as const) {
    test(`an invitation cannot grant membership after inviter ${change}`, async () => {
      await assertSucceeds(setDoc(doc(as('admin'), 'teams', TEAM, 'invites', INVITE), invite('guest@example.com', 'viewer', 'admin')));
      const inviter = doc(as('owner'), 'teams', TEAM, 'members', 'admin');
      if (change === 'removal') await assertSucceeds(deleteDoc(inviter));
      else await assertSucceeds(updateDoc(inviter, { role: 'editor' }));

      const db = as('guest');
      const accept = writeBatch(db);
      accept.set(doc(db, 'teams', TEAM, 'members', 'guest'), member('guest', 'viewer', INVITE));
      accept.delete(doc(db, 'teams', TEAM, 'invites', INVITE));
      await assertFails(accept.commit());
      await assertSucceeds(getDoc(doc(db, 'teams', TEAM, 'invites', INVITE)));
    });
  }

  test('expired invites cannot be accepted', async () => {
    await environment.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore() as unknown as Firestore, 'teams', TEAM, 'invites', INVITE), { ...invite('guest@example.com', 'viewer'), expireAt: Timestamp.fromMillis(Date.now() - 1000) });
    });
    const accept = writeBatch(as('guest'));
    accept.set(doc(as('guest'), 'teams', TEAM, 'members', 'guest'), member('guest', 'viewer', INVITE));
    accept.delete(doc(as('guest'), 'teams', TEAM, 'invites', INVITE));
    await assertFails(accept.commit());
  });

  test('role changes and removals respect rank', async () => {
    await assertSucceeds(updateDoc(doc(as('admin'), 'teams', TEAM, 'members', 'viewer'), { role: 'editor' }));
    await assertFails(updateDoc(doc(as('admin'), 'teams', TEAM, 'members', 'editor'), { role: 'admin' }));
    await assertFails(updateDoc(doc(as('admin'), 'teams', TEAM, 'members', 'owner'), { role: 'viewer' }));
    await assertFails(updateDoc(doc(as('editor'), 'teams', TEAM, 'members', 'viewer'), { role: 'editor' }));
    await assertFails(updateDoc(doc(as('viewer'), 'teams', TEAM, 'members', 'viewer'), { role: 'admin' }));
    await assertSucceeds(updateDoc(doc(as('viewer'), 'teams', TEAM, 'members', 'viewer'), { name: 'Tên mới' }));
    await assertSucceeds(updateDoc(doc(as('owner'), 'teams', TEAM, 'members', 'admin'), { role: 'editor' }));
    await assertFails(deleteDoc(doc(as('editor'), 'teams', TEAM, 'members', 'viewer')));
    await assertFails(deleteDoc(doc(as('owner'), 'teams', TEAM, 'members', 'owner')));
    await assertSucceeds(deleteDoc(doc(as('viewer'), 'teams', TEAM, 'members', 'viewer')));
    await assertSucceeds(deleteDoc(doc(as('owner'), 'teams', TEAM, 'members', 'editor')));
  });

  test('ownership moves only in one consistent batch', async () => {
    await environment.withSecurityRulesDisabled(async (context) => {
      const raw = context.firestore() as unknown as Firestore;
      await setDoc(doc(raw, 'teams', TEAM), { ...team(), createdAt: Timestamp.fromMillis(1000), updatedAt: Timestamp.fromMillis(1000) });
    });
    await assertFails(updateDoc(doc(as('owner'), 'teams', TEAM, 'members', 'admin'), { role: 'owner' }));
    const db = as('owner');
    const halfway = writeBatch(db);
    halfway.set(doc(db, 'teams', TEAM), { ...team('admin'), createdAt: Timestamp.fromMillis(1000) });
    halfway.update(doc(db, 'teams', TEAM, 'members', 'admin'), { role: 'owner' });
    await assertFails(halfway.commit());
    const byAdmin = writeBatch(as('admin'));
    byAdmin.set(doc(as('admin'), 'teams', TEAM), { ...team('admin'), createdAt: Timestamp.fromMillis(1000) });
    byAdmin.update(doc(as('admin'), 'teams', TEAM, 'members', 'admin'), { role: 'owner' });
    byAdmin.update(doc(as('admin'), 'teams', TEAM, 'members', 'owner'), { role: 'admin' });
    await assertFails(byAdmin.commit());
    const valid = writeBatch(db);
    valid.set(doc(db, 'teams', TEAM), { ...team('admin'), createdAt: Timestamp.fromMillis(1000) });
    valid.update(doc(db, 'teams', TEAM, 'members', 'admin'), { role: 'owner' });
    valid.update(doc(db, 'teams', TEAM, 'members', 'owner'), { role: 'admin' });
    await assertSucceeds(valid.commit());
    await assertFails(updateDoc(doc(as('owner'), 'teams', TEAM), { name: 'Đổi tên' }));
  });

  test('templates: editors publish, authors and admins edit, viewers only read', async () => {
    const newItem = 'N'.repeat(20);
    await assertSucceeds(setDoc(doc(as('editor'), 'teams', TEAM, 'items', newItem, 'chunks', `${REVISION}_0`), chunk()));
    await assertSucceeds(setDoc(doc(as('editor'), 'teams', TEAM, 'items', newItem), item('editor')));
    await assertFails(setDoc(doc(as('viewer'), 'teams', TEAM, 'items', 'V'.repeat(20)), item('viewer')));
    await assertFails(setDoc(doc(as('viewer'), 'teams', TEAM, 'items', 'V'.repeat(20), 'chunks', `${REVISION}_0`), chunk()));
    await assertFails(setDoc(doc(as('admin'), 'teams', TEAM, 'items', 'W'.repeat(20)), item('editor')));
    await assertFails(setDoc(doc(as('editor'), 'teams', TEAM, 'items', ITEM, 'chunks', `${REVISION}_0`), chunk()));

    const rename = (by: string) => ({ ...item('editor'), name: 'Đổi tên', updatedBy: by, updatedByName: by, createdAt: Timestamp.fromMillis(0) });
    await environment.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore() as unknown as Firestore, 'teams', TEAM, 'items', ITEM), { ...item('editor'), createdAt: Timestamp.fromMillis(0), updatedAt: Timestamp.fromMillis(0) });
      await setDoc(doc(context.firestore() as unknown as Firestore, 'teams', TEAM, 'members', 'guest'), { ...member('guest', 'editor'), joinedAt: Timestamp.fromMillis(0) });
    });
    await assertFails(setDoc(doc(as('guest'), 'teams', TEAM, 'items', ITEM), rename('guest')));
    await assertFails(setDoc(doc(as('viewer'), 'teams', TEAM, 'items', ITEM), rename('viewer')));
    await assertSucceeds(setDoc(doc(as('editor'), 'teams', TEAM, 'items', ITEM), rename('editor')));
    await assertSucceeds(setDoc(doc(as('admin'), 'teams', TEAM, 'items', ITEM), rename('admin')));
    await assertFails(setDoc(doc(as('editor'), 'teams', TEAM, 'items', ITEM), { ...rename('editor'), sha256: 'b'.repeat(64) }));
    await assertFails(deleteDoc(doc(as('guest'), 'teams', TEAM, 'items', ITEM)));
    await assertFails(deleteDoc(doc(as('viewer'), 'teams', TEAM, 'items', ITEM)));
    await assertSucceeds(deleteDoc(doc(as('editor'), 'teams', TEAM, 'items', ITEM)));
    await assertSucceeds(deleteDoc(doc(as('editor'), 'teams', TEAM, 'items', ITEM, 'chunks', `${REVISION}_0`)));
  });

  test('templates accept PDF files and large payloads up to the codec limit', async () => {
    const big = { ...item('editor'), kind: 'pdf', chunkCount: 597, compressedBytes: 268435456, uncompressedBytes: 536870912 };
    await assertSucceeds(setDoc(doc(as('editor'), 'teams', TEAM, 'items', 'B'.repeat(20)), big));
    await assertSucceeds(setDoc(doc(as('editor'), 'teams', TEAM, 'items', 'C'.repeat(20), 'chunks', `${REVISION}_596`), { revision: REVISION, index: 596, data: 'QUJD' }));
    await assertFails(setDoc(doc(as('editor'), 'teams', TEAM, 'items', 'D'.repeat(20)), { ...big, chunkCount: 601, compressedBytes: 270000001 }));
    await assertFails(setDoc(doc(as('editor'), 'teams', TEAM, 'items', 'E'.repeat(20)), { ...item('editor'), kind: 'image' }));
    await assertFails(setDoc(doc(as('editor'), 'teams', TEAM, 'items', 'G'.repeat(20)), { ...item('editor', 'document'), kind: 'pdf' }));
    await assertFails(setDoc(doc(as('editor'), 'teams', TEAM, 'items', 'F'.repeat(20), 'chunks', `${REVISION}_600`), { revision: REVISION, index: 600, data: 'QUJD' }));
  });

  test('shared documents are editable by every member, templates are not', async () => {
    await environment.withSecurityRulesDisabled(async (context) => {
      const raw = context.firestore() as unknown as Firestore;
      await setDoc(doc(raw, 'teams', TEAM, 'items', ITEM), { ...item('owner', 'document'), createdAt: Timestamp.fromMillis(0), updatedAt: Timestamp.fromMillis(0) });
    });
    const next = '87654321-4321-4321-8321-cba987654321';
    await assertSucceeds(setDoc(doc(as('editor'), 'teams', TEAM, 'items', ITEM, 'chunks', `${next}_0`), chunk(next)));
    await assertSucceeds(setDoc(doc(as('editor'), 'teams', TEAM, 'items', ITEM), { ...item('owner', 'document', next), updatedBy: 'editor', updatedByName: 'editor', createdAt: Timestamp.fromMillis(0) }));
    const third = '97654321-4321-4321-8321-cba987654321';
    await assertSucceeds(setDoc(doc(as('viewer'), 'teams', TEAM, 'items', ITEM, 'chunks', `${third}_0`), chunk(third)));
    await assertSucceeds(setDoc(doc(as('viewer'), 'teams', TEAM, 'items', ITEM), { ...item('owner', 'document', third), updatedBy: 'viewer', updatedByName: 'viewer', createdAt: Timestamp.fromMillis(0) }));
    await assertFails(setDoc(doc(as('stranger'), 'teams', TEAM, 'items', ITEM), { ...item('owner', 'document', third), updatedBy: 'stranger', updatedByName: 'stranger', createdAt: Timestamp.fromMillis(0) }));
  });

  test('the owner can delete the whole team', async () => {
    await assertFails(deleteDoc(doc(as('admin'), 'teams', TEAM)));
    const db = as('owner');
    await assertSucceeds(deleteDoc(doc(db, 'teams', TEAM, 'items', ITEM)));
    await assertSucceeds(deleteDoc(doc(db, 'teams', TEAM, 'items', ITEM, 'chunks', `${REVISION}_0`)));
    for (const uid of ['admin', 'editor', 'viewer']) await assertSucceeds(deleteDoc(doc(db, 'teams', TEAM, 'members', uid)));
    await assertSucceeds(deleteDoc(doc(db, 'teams', TEAM)));
    await assertSucceeds(deleteDoc(doc(db, 'teams', TEAM, 'members', 'owner')));
  });

  const DOC = 'D'.repeat(20);
  const OTHER_REVISION = '22345678-1234-4123-8123-123456789abc';
  const seedDocument = () => environment.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore() as unknown as Firestore, 'teams', TEAM, 'items', DOC), item('editor', 'document'));
  });
  const peerId = (who: Person, suffix = 'abcdefghij') => `${people[who].uid}_${suffix}`;
  const peer = (who: Person, role: string, suffix = 'abcdefghij') => ({ peerId: peerId(who, suffix), uid: people[who].uid, name: who, photoURL: '', color: '#2563eb', role, at: serverTimestamp() });
  const signal = (from: Person, to: string, kind = 'offer') => ({ from: peerId(from), fromUid: people[from].uid, to, kind, sdp: 'v=0', at: serverTimestamp() });
  const head = (by: Person) => ({ revision: REVISION, chunkCount: 1, bytes: 10, updatedBy: peerId(by), updatedByUid: people[by].uid, updatedByName: by, at: serverTimestamp() });

  test('presence: members announce only themselves with their real role, on shared documents only', async () => {
    await seedDocument();
    const peers = (who: Person) => collection(as(who), 'teams', TEAM, 'items', DOC, 'peers');
    await assertSucceeds(setDoc(doc(peers('viewer'), peerId('viewer')), peer('viewer', 'viewer')));
    await assertFails(setDoc(doc(peers('viewer'), peerId('viewer', 'bcdefghijk')), peer('viewer', 'editor', 'bcdefghijk')));
    await assertFails(setDoc(doc(peers('editor'), peerId('viewer', 'cdefghijkl')), peer('viewer', 'viewer', 'cdefghijkl')));
    await assertFails(setDoc(doc(peers('stranger'), peerId('stranger')), peer('stranger', 'viewer')));
    await assertFails(setDoc(doc(collection(as('editor'), 'teams', TEAM, 'items', ITEM, 'peers'), peerId('editor')), peer('editor', 'editor')));
    await assertSucceeds(getDocs(peers('viewer')));
    await assertFails(getDocs(peers('stranger')));
  });

  test('signals: members send offers only under their own identity', async () => {
    await seedDocument();
    const signals = (who: Person) => collection(as(who), 'teams', TEAM, 'items', DOC, 'signals');
    await assertSucceeds(setDoc(doc(signals('editor'), 'S'.repeat(20)), signal('editor', peerId('viewer'))));
    await assertFails(setDoc(doc(signals('editor'), 'T'.repeat(20)), { ...signal('editor', peerId('viewer')), from: peerId('viewer') }));
    await assertFails(setDoc(doc(signals('editor'), 'U'.repeat(20)), signal('editor', peerId('viewer'), 'candidate')));
    await assertFails(setDoc(doc(signals('stranger'), 'V'.repeat(20)), signal('stranger', peerId('viewer'))));
    await assertFails(updateDoc(doc(signals('editor'), 'S'.repeat(20)), { sdp: 'x' }));
    await assertSucceeds(deleteDoc(doc(signals('viewer'), 'S'.repeat(20))));
  });

  test('live state: every member saves heads and chunks, strangers cannot, the current revision is immutable', async () => {
    await seedDocument();
    const live = (who: Person, name: string) => doc(as(who), 'teams', TEAM, 'items', DOC, 'live', name);
    const liveChunk = (who: Person, revision = REVISION) => doc(as(who), 'teams', TEAM, 'items', DOC, 'liveChunks', `${revision}_0`);
    await assertSucceeds(setDoc(liveChunk('editor'), { revision: REVISION, index: 0, data: 'AAA' }));
    await assertSucceeds(setDoc(liveChunk('viewer', OTHER_REVISION), { revision: OTHER_REVISION, index: 0, data: 'AAA' }));
    await assertFails(setDoc(liveChunk('stranger', OTHER_REVISION), { revision: OTHER_REVISION, index: 0, data: 'AAA' }));
    await assertSucceeds(setDoc(live('viewer', 'head'), head('viewer')));
    await assertSucceeds(setDoc(live('editor', 'head'), head('editor')));
    await assertFails(setDoc(live('stranger', 'head'), head('stranger')));
    await assertFails(setDoc(live('editor', 'head'), { ...head('editor'), updatedByUid: 'admin' }));
    await assertFails(setDoc(liveChunk('editor'), { revision: REVISION, index: 0, data: 'BBB' }));
    await assertFails(deleteDoc(liveChunk('editor')));
    await assertSucceeds(setDoc(live('editor', 'lock'), { peerId: peerId('editor'), uid: 'editor', at: serverTimestamp() }));
    await assertSucceeds(setDoc(live('viewer', 'lock'), { peerId: peerId('viewer'), uid: 'viewer', at: serverTimestamp() }));
    await assertFails(setDoc(live('stranger', 'lock'), { peerId: peerId('stranger'), uid: 'stranger', at: serverTimestamp() }));
    await assertSucceeds(getDoc(live('viewer', 'head')));
    await assertFails(getDoc(live('stranger', 'head')));
    await assertFails(deleteDoc(live('editor', 'head')));
    await assertSucceeds(deleteDoc(live('admin', 'head')));
  });

  test('replacing a shared document drops its live copy and shuts out sessions opened before', async () => {
    const store = (who: Person) => createTeamStore(as(who), { uid: people[who].uid, name: who, email: people[who].email, photoURL: '' });
    const body = (text: string) => ({ kind: 'doc', json: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] }, page: { size: 'A4', orientation: 'portrait', margins: { top: 20, right: 20, bottom: 20, left: 20 } } }) as unknown as FileContent;
    const editor = store('editor');
    const id = await editor.publishItem(TEAM, { type: 'document', kind: 'doc', name: 'Biên bản', description: '', category: '', content: body('cũ') });
    const live = (who: Person, name: string) => doc(as(who), 'teams', TEAM, 'items', id, 'live', name);
    const liveChunk = doc(as('editor'), 'teams', TEAM, 'items', id, 'liveChunks', `${REVISION}_0`);
    await assertSucceeds(setDoc(liveChunk, { revision: REVISION, index: 0, data: 'AAA' }));
    await assertSucceeds(setDoc(live('editor', 'head'), head('editor')));
    await assertSucceeds(setDoc(live('viewer', 'lock'), { peerId: peerId('viewer'), uid: 'viewer', at: serverTimestamp() }));
    const before = (await editor.getItem(TEAM, id))!;
    assert.equal(before.liveEpoch, 0);
    await assertFails(store('viewer').replaceItemContent(before, body('lạ'), {}, { resetLive: true }));

    await editor.replaceItemContent(before, body('mới'), {}, { resetLive: true });
    const after = (await editor.getItem(TEAM, id))!;
    assert.equal(after.liveEpoch, 1);
    assert.deepEqual(await editor.loadItemContent(after), body('mới'));
    for (const gone of [live('editor', 'head'), live('editor', 'lock'), liveChunk]) assert.equal((await getDoc(gone)).exists(), false);

    const peers = collection(as('viewer'), 'teams', TEAM, 'items', id, 'peers');
    await assertFails(setDoc(live('editor', 'head'), head('editor')));
    await assertFails(setDoc(live('viewer', 'lock'), { peerId: peerId('viewer'), uid: 'viewer', at: serverTimestamp() }));
    await assertFails(setDoc(doc(peers, peerId('viewer')), peer('viewer', 'viewer')));
    await assertFails(editor.replaceItemContent(before, body('ghi đè')));
    await assertSucceeds(setDoc(live('editor', 'head'), { ...head('editor'), epoch: 1 }));
    await assertSucceeds(setDoc(doc(peers, peerId('viewer')), { ...peer('viewer', 'viewer'), epoch: 1 }));
    await assertFails(deleteDoc(live('editor', 'head')));
    await editor.replaceItemContent(after, body('ảnh chụp'));
    assert.equal((await editor.getItem(TEAM, id))!.liveEpoch, 1);

    await editor.replaceItemContent(before, body('lần ba'), {}, { resetLive: true });
    const third = (await editor.getItem(TEAM, id))!;
    assert.deepEqual((await editor.loadItem(after)).item.liveEpoch, 2);
    await assertFails(setDoc(doc(as('editor'), 'teams', TEAM, 'items', 'N'.repeat(20)), { ...item('editor', 'document', OTHER_REVISION), liveEpoch: 9 }));
    await assertSucceeds(setDoc(doc(as('editor'), 'teams', TEAM, 'items', 'N'.repeat(20)), item('editor', 'document', OTHER_REVISION)));
    assert.equal(third.liveEpoch, 2);
    assert.deepEqual(await editor.loadItemContent(third), body('lần ba'));
    await assertFails(setDoc(doc(as('editor'), 'teams', TEAM, 'items', id), { ...item('editor', 'document', OTHER_REVISION), createdAt: Timestamp.fromMillis(third.createdAt), liveEpoch: 9 }));
  });

  test('a session left open on replaced content cannot save it back, and a new session starts from the new content', async () => {
    await seedDocument();
    Object.defineProperty(globalThis, 'document', { configurable: true, value: Object.assign(new EventTarget(), { visibilityState: 'visible' }) });
    const session = (epoch: number) => {
      const kept: { update: Uint8Array | null } = { update: null };
      const mesh = { peerId: peerId('editor'), send() {}, serverNow: Date.now, status: () => 'alone', onMessage: () => () => undefined, onJoin: () => () => undefined } as unknown as PeerMesh;
      const recovery = { read: async () => kept.update, write: async (update: Uint8Array) => { kept.update = update; }, clear: async () => { kept.update = null; } };
      return { kept, live: createLiveDocument(as('editor'), { teamId: TEAM, itemId: DOC, epoch }, mesh, { canWrite: true, userName: 'editor', uid: 'editor', recovery }) };
    };
    const old = session(0);
    assert.equal(await old.live.open(), 'seed');
    old.live.start();
    old.live.ydoc.getText('body').insert(0, 'cũ');
    await old.live.save(true);
    assert.equal(old.live.saveState(), 'saved');

    const editor = createTeamStore(as('editor'), { uid: 'editor', name: 'editor', email: people.editor.email, photoURL: '' });
    const content = { kind: 'doc', json: { type: 'doc', content: [] }, page: { size: 'A4', orientation: 'portrait', margins: { top: 20, right: 20, bottom: 20, left: 20 } } } as unknown as FileContent;
    await editor.replaceItemContent((await editor.getItem(TEAM, DOC))!, content, {}, { resetLive: true });
    old.live.ydoc.getText('body').insert(0, 'gõ sau khi thay ');
    await old.live.save();
    assert.equal(old.live.saveState(), 'error');
    assert.ok(old.kept.update);
    const headRef = doc(as('editor'), 'teams', TEAM, 'items', DOC, 'live', 'head');
    assert.equal((await getDoc(headRef)).exists(), false);
    await old.live.destroy(true);
    assert.ok(old.kept.update);
    old.kept.update = null;
    const stale = session(0);
    assert.equal(await stale.live.open(), 'wait');
    await stale.live.destroy(true);

    const fresh = session(1);
    assert.equal(await fresh.live.open(), 'seed');
    fresh.live.start();
    fresh.live.ydoc.getText('body').insert(0, 'mới');
    await fresh.live.save(true);
    assert.equal(fresh.live.saveState(), 'saved');
    assert.equal((await getDoc(headRef)).data()?.epoch, 1);
    await fresh.live.destroy(true);
  });
});
