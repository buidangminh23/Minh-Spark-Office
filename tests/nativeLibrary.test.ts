import assert from 'node:assert/strict';
import { test } from 'node:test';
import { importScope, assertPortable } from '../src/lib/nativeImport';
import { accountScope, DRAFTS, frameCall, NativeLibraryError } from '../src/lib/nativeLibrary';
import { createNativeStorage, createNativeWorkspace } from '../src/lib/nativeWorkspace';
import { createReturnHome } from '../src/lib/nativeHome';
import { accountAction, adoptionPending, seedFirebaseSession, type WebSession } from '../src/lib/nativeSession';
import { acquireWorkspaceExit, createWorkspaceLifecycle } from '../src/lib/workspaceLifecycle';
import type { FileContent, FileMeta, FileVersion, WorkspaceStorage } from '../src/lib/storage';
import type { RemoteRecord, SyncState } from '../src/lib/syncTypes';

type Sent = { op: string; fields: Record<string, unknown>; sections: readonly (string | null)[] };
type Call = NonNullable<Parameters<typeof createNativeStorage>[1]>;

const meta = (id: string): FileMeta => ({ id, name: `${id}.xlsx`, kind: 'sheet', createdAt: 1, updatedAt: 2, openedAt: 3, starred: false, deletedAt: null, size: 4, preview: '' });
const content = (text: string) => ({ kind: 'sheet', workbook: { sheets: { text }, sheetOrder: [] } }) as unknown as FileContent;
const record = (id: string, text: string, deleted = false): RemoteRecord => ({ id, revision: `r-${id}`, deleted, meta: deleted ? null : meta(id), content: deleted ? undefined : content(text), versions: [] });

function recorder(answers: Record<string, unknown> = {}) {
  const sent: Sent[] = [];
  const call = (async (op: string, fields: Record<string, unknown> = {}, sections: readonly (string | null)[] = []) => {
    sent.push({ op, fields, sections });
    return answers[op] ?? null;
  }) as Call;
  return { sent, call };
}

const local = (files: Record<string, string>) => ({
  listFiles: async () => Object.keys(files).map(meta),
  loadContent: async (id: string) => content(files[id]),
  listVersions: async (): Promise<FileVersion[]> => [],
}) as unknown as WorkspaceStorage;

test('a call is framed as length, header and sections', () => {
  const frame = frameCall('saveFile', { note: 'đủ dấu' }, ['nội dung', null, '']);
  const length = new DataView(frame.buffer).getUint32(0, true);
  const header = JSON.parse(new TextDecoder().decode(frame.subarray(4, 4 + length)));
  const body = new TextEncoder().encode('nội dung');
  assert.deepEqual(header, { note: 'đủ dấu', op: 'saveFile', sizes: [body.length, null, 0] });
  assert.deepEqual(frame.subarray(4 + length), body);
});

test('the import takes unsent edits over the local copy and keeps bases, order and deletions', async () => {
  const { sent, call } = recorder();
  const state: SyncState & { attempts: Record<string, { revision: string }> } = {
    attempts: { edited: { revision: 'sent' } },
    generation: 9,
    bases: { newest: 'b1', edited: 'b2', removed: 'b3', arrived: 'b4', lost: 'b5' },
    pending: {
      edited: { generation: 1, record: record('edited', 'unsent') },
      removed: { generation: 2, record: record('removed', '', true), baseRevision: null },
    },
    incoming: { arrived: record('arrived', 'from cloud'), gone: record('gone', '', true) },
    lost: { lost: { generation: 3, baseRevision: 'older' } },
  };
  const files = { newest: 'n', edited: 'local', lost: 'l', gone: 'g' };
  const result = await importScope(accountScope('u'), { local: local(files), state }, call);
  assert.equal(sent[0].op, 'discardImport');
  const imported = new Map(sent.slice(1).map((item) => [item.fields.id, item]));
  assert.match(String(imported.get('edited')!.sections[0]), /unsent/);
  assert.deepEqual(imported.get('edited')!.fields.pending, { baseRevision: 'b2', deleted: false, attempt: 'sent' });
  assert.deepEqual(imported.get('lost')!.fields.pending, { baseRevision: 'older', deleted: false, attempt: undefined });
  assert.deepEqual([imported.get('removed')!.fields.pending, imported.get('removed')!.fields.meta], [{ baseRevision: null, deleted: true, attempt: undefined }, null]);
  assert.match(String(imported.get('arrived')!.sections[0]), /from cloud/);
  assert.equal(imported.get('newest')!.fields.baseRevision, 'b1');
  assert.equal(imported.has('gone'), false);
  const order = sent.slice(1).map((item) => item.fields.id);
  assert.ok(order.indexOf('newest') > order.indexOf('edited') && order.indexOf('edited') > order.indexOf('lost'));
  assert.deepEqual([new Set(result.manifest.fileIds), result.manifest.deletedIds], [new Set(['newest', 'edited', 'lost', 'arrived']), ['removed']]);
});

test('content that JSON would change stops the import', async () => {
  assertPortable({ a: [1, null, { b: undefined }], c: 'x' });
  for (const bad of [new Date(), new Map(), new Uint8Array(2), Number.NaN, [undefined]]) assert.throws(() => assertPortable({ bad }), NativeLibraryError);
  const { call } = recorder();
  const broken = { ...local({ a: 'x' }), loadContent: async () => ({ kind: 'pdf', bytes: new Uint8Array(1) }) as unknown as FileContent };
  await assert.rejects(importScope(DRAFTS, { local: broken as WorkspaceStorage, state: { bases: {}, pending: {}, generation: 0 } }, call), NativeLibraryError);
});

test('a save sends what was in memory when it was called', async () => {
  const { sent, call } = recorder();
  const edited = content('before');
  const saving = createNativeStorage(DRAFTS, call).saveFile({ ...meta('a'), extra: 1 } as FileMeta, edited);
  (edited as unknown as { workbook: { sheets: { text: string } } }).workbook.sheets.text = 'after';
  await saving;
  assert.match(String(sent[0].sections[0]), /before/);
  assert.deepEqual(sent[0].fields.meta, meta('a'));
});

test('a backup only adds files that are missing', async () => {
  const { sent, call } = recorder({ listFiles: [meta('known')] });
  const files = ['known', 'one', 'two'];
  const valid = (id: string) => ({ kind: 'sheet', workbook: { id, name: id, sheets: {}, sheetOrder: [], styles: {}, appVersion: '1', locale: 'viVN' } });
  const backup = { format: 'minh-office-backup', files: files.map(meta), contents: Object.fromEntries(files.map((id) => [id, valid(id)])), versions: {} };
  assert.equal(await createNativeStorage(DRAFTS, call).importBackup(backup), 2);
  assert.deepEqual(sent.filter((item) => item.op === 'replaceFile').map((item) => (item.fields.meta as FileMeta).id), ['two', 'one']);
});

test('a workspace follows its own files and the sync status, and stops when nobody listens', async () => {
  const { sent, call } = recorder({ syncStatus: { state: 'synced', pending: 0 } });
  let receive: ((event: never) => void) | undefined;
  const follow = (listener: (event: never) => void) => { receive = listener; return () => { receive = undefined; }; };
  const workspace = createNativeWorkspace('u', { call, follow: follow as never, ownsOpenFiles: false });
  let heard = 0;
  const stop = workspace.subscribe(() => { heard += 1; });
  await new Promise((resolve) => { setImmediate(resolve); });
  assert.deepEqual([workspace.getStatus().state, heard], ['synced', 1]);
  receive!({ kind: 'filesChanged', value: accountScope('other') } as never);
  receive!({ kind: 'filesChanged', value: accountScope('u') } as never);
  assert.equal(heard, 2);
  workspace.setOpenFiles(['a']);
  assert.equal(sent.some((item) => item.op === 'setOpenFiles'), false);
  stop();
  assert.equal(receive, undefined);
});

test('the stored web session follows the native one', () => {
  const values = new Map<string, string>();
  const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => void values.set(key, value), removeItem: (key: string) => void values.delete(key) };
  const session: WebSession = { profile: { uid: 'u1', email: '', displayName: '', photoUrl: '' }, refreshToken: 'sample', idToken: 'sample', expiresAt: 5 };
  seedFirebaseSession(session, 'key', storage);
  const key = 'firebase:authUser:key:[DEFAULT]';
  assert.equal(JSON.parse(values.get(key)!).stsTokenManager.expirationTime, 5);
  values.set(key, JSON.stringify({ uid: 'u1', kept: true, stsTokenManager: { refreshToken: 'sample' } }));
  seedFirebaseSession(session, 'key', storage);
  assert.equal(JSON.parse(values.get(key)!).kept, true);
  seedFirebaseSession({ ...session, refreshToken: 'newer' }, 'key', storage);
  assert.equal(JSON.parse(values.get(key)!).stsTokenManager.refreshToken, 'newer');
  seedFirebaseSession(null, 'key', storage);
  assert.equal(values.size, 0);
});

test('the editor goes home only when nothing holds it, the user is idle and no work runs', async (context) => {
  context.mock.timers.enable({ apis: ['setTimeout'] });
  const settle = async (ms: number) => { context.mock.timers.tick(ms); for (let turn = 0; turn < 5; turn++) await Promise.resolve(); };
  const lifecycle = createWorkspaceLifecycle();
  const page = new EventTarget();
  const outcomes: Array<Error | null> = [new NativeLibraryError('home/busy'), new NativeLibraryError('home/failed')];
  let calls = 0;
  let idle = 10_000;
  const home = createReturnHome({ leave: async () => { calls += 1; assert.equal(reaches(), false); const outcome = outcomes.shift(); if (outcome) throw outcome; }, idleMs: () => idle, acquireExit: () => acquireWorkspaceExit(lifecycle, page) });
  const reaches = () => page.dispatchEvent(new Event('keydown', { cancelable: true }));
  context.mock.method(console, 'error', () => undefined);
  const release = home.hold();
  home.start();
  await settle(5000);
  assert.equal(calls, 0);
  idle = 100;
  release();
  await settle(600);
  assert.equal(calls, 0);
  idle = 10_000;
  const owner = Symbol('save');
  lifecycle.setBusy(owner, true);
  await settle(1200);
  assert.equal(calls, 0);
  lifecycle.setBusy(owner, false);
  await settle(600);
  assert.equal(calls, 1);
  assert.equal(lifecycle.isBlocked(), false);
  assert.equal(reaches(), true);
  await settle(5000);
  assert.equal(calls, 2);
  await settle(60_000);
  assert.equal(calls, 2);
});

test('only a real change of account reaches the other side', () => {
  const user = { uid: 'u1', refreshToken: 'new' };
  const held = (refreshToken: string, uid = 'u1') => ({ profile: { uid, email: '', displayName: '', photoUrl: '' }, refreshToken, idToken: '', expiresAt: 0 });
  const decide = (change: Partial<Parameters<typeof accountAction>[0]>) => accountAction({ user, session: null, starting: false, pending: false, ...change });
  assert.equal(decide({ session: held('new') }), 'follow');
  assert.equal(decide({ session: held('revoked') }), 'adopt');
  assert.equal(decide({ session: held('new', 'u2') }), 'adopt');
  assert.equal(decide({}), 'adopt');
  assert.equal(decide({ starting: true }), 'signOutWeb');
  assert.equal(decide({ starting: true, pending: true }), 'adopt');
  assert.equal(decide({ user: null, session: held('new') }), 'signOutNative');
  assert.equal(decide({ user: null, session: held('new'), starting: true }), 'follow');
});

test('a waiting web sign-in counts only while the app still has the same account', () => {
  const waiting = (value: string | null) => ({ getItem: () => value });
  assert.equal(adoptionPending(null, waiting(null)), false);
  assert.equal(adoptionPending(null, waiting('')), true);
  assert.equal(adoptionPending('u2', waiting('')), false);
  assert.equal(adoptionPending('u1', waiting('u1')), true);
});
