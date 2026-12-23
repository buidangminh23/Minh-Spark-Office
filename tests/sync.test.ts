import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createWorkspaceStorage, defaultPage, type DocContent, type FileMeta } from '../src/lib/storage.ts';
import { createStore, delMany, keys } from 'idb-keyval';
import { createSyncedWorkspace, createSyncStateStore, sameRecord } from '../src/lib/syncEngine.ts';
import { RemoteConflictError, type RemoteRecord, type RemoteWorkspace } from '../src/lib/syncTypes.ts';
import { saveAccountSnapshot } from '../src/lib/accountSnapshots.ts';

const content = (text: string): DocContent => ({ kind: 'doc', page: defaultPage(), json: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] } });
const meta = (id: string): FileMeta => ({ id, name: `${id}.docx`, kind: 'doc', createdAt: 1, updatedAt: 1, openedAt: 1, starred: false, deletedAt: null, size: 1, preview: '' });
let sequence = 0;
class FakeRemote implements RemoteWorkspace {
  records = new Map<string, RemoteRecord>();
  listeners = new Set<() => void>();
  online = true;
  beforeWrite?: () => Promise<void>;
  revision = 0;
  subscribe(callback: () => void) { this.listeners.add(callback); return () => { this.listeners.delete(callback); }; }
  check() { if (!this.online) throw Object.assign(new Error('Offline'), { code: 'unavailable' }); }
  async list() { this.check(); return [...this.records.values()].map(({ id, revision, deleted }) => ({ id, revision, deleted })); }
  async read(id: string) { this.check(); return structuredClone(this.records.get(id) ?? null); }
  async write(record: RemoteRecord, expected: string | null, planned?: string) {
    this.check();
    await this.beforeWrite?.();
    const current = this.records.get(record.id) ?? null;
    if (planned && current?.revision === planned) return planned;
    if ((current?.revision ?? null) !== expected) throw new RemoteConflictError(structuredClone(current));
    const revision = planned ?? `${++this.revision}`;
    this.records.set(record.id, structuredClone({ ...record, revision }));
    for (const listener of this.listeners) listener();
    return revision;
  }
}
function client(remote: FakeRemote, uid = 'same-account', device = `device-${++sequence}`) {
  const local = createWorkspaceStorage(device);
  const state = createSyncStateStore(device);
  return { local, state, workspace: createSyncedWorkspace(uid, local, remote, state), reopen: () => createSyncedWorkspace(uid, local, remote, state) };
}

test('two devices transfer document content, metadata, versions, restore, trash, and permanent delete', async () => {
  const remote = new FakeRemote();
  const a = client(remote).workspace;
  const b = client(remote).workspace;
  await a.saveFile(meta('document'), content('initial'));
  await a.syncNow(); await b.syncNow();
  assert.deepEqual(await b.loadContent('document'), content('initial'));
  await a.updateMeta('document', { name: 'renamed', starred: true, deletedAt: 15 });
  const version = await a.saveVersion('document', content('history'), 'old');
  await a.syncNow(); await b.syncNow();
  assert.equal((await b.listFiles())[0].name, 'renamed');
  assert.equal((await b.listFiles())[0].starred, true);
  assert.equal((await b.listFiles())[0].deletedAt, 15);
  assert.equal((await b.listVersions('document'))[0].id, version.id);
  await b.restoreVersion('document', version.id);
  await b.updateMeta('document', { deletedAt: null });
  await b.syncNow(); await a.syncNow();
  assert.deepEqual(await a.loadContent('document'), content('history'));
  await a.deleteVersion('document', version.id);
  await a.syncNow(); await b.syncNow();
  assert.deepEqual(await b.listVersions('document'), []);
  await a.removeFile('document');
  await a.syncNow(); await b.syncNow();
  assert.deepEqual(await b.listFiles(), []);
  assert.equal(await b.loadContent('document'), undefined);
  assert.equal(remote.records.get('document')?.deleted, true);
});

test('offline outbox survives reopening and uploads backup imports', async () => {
  const remote = new FakeRemote();
  remote.online = false;
  const device = client(remote);
  await device.workspace.saveFile(meta('offline'), content('saved offline'));
  await device.workspace.syncNow();
  assert.equal(device.workspace.getStatus().state, 'syncing');
  await device.workspace.syncNow();
  await device.workspace.syncNow();
  assert.equal(device.workspace.getStatus().state, 'offline');
  const reopened = device.reopen();
  assert.deepEqual(await reopened.loadContent('offline'), content('saved offline'));
  await reopened.importBackup({ format: 'minh-office-backup', files: [meta('backup')], contents: { backup: content('backup contents') } });
  remote.online = true;
  await reopened.syncNow();
  assert.equal(reopened.getStatus().state, 'synced');
  const second = client(remote).workspace;
  await second.syncNow();
  assert.equal((await second.listFiles()).length, 2);
});

test('backup history survives offline import, reopening, and synchronization to another device', async () => {
  const source = createWorkspaceStorage(`backup-source-${++sequence}`);
  await source.saveFile(meta('backup-history'), content('latest backup content'));
  const first = await source.saveVersion('backup-history', content('original'), 'Original');
  const second = await source.saveVersion('backup-history', content('revised'), 'Revised');
  const backup = JSON.parse(JSON.stringify(await source.exportBackup()));
  const remote = new FakeRemote();
  remote.online = false;
  const device = client(remote);
  assert.equal(await device.workspace.importBackup(backup), 1);
  assert.deepEqual(await device.workspace.listVersions('backup-history'), [second, first]);
  const reopened = device.reopen();
  remote.online = true;
  await reopened.syncNow();
  const receiving = client(remote).workspace;
  await receiving.syncNow();
  assert.deepEqual(await receiving.listVersions('backup-history'), [second, first]);
  assert.deepEqual(await receiving.loadContent('backup-history'), content('latest backup content'));
  assert.deepEqual(await receiving.restoreVersion('backup-history', first.id), content('original'));
  const local = await receiving.saveVersion('backup-history', content('local revision'));
  assert.equal(await receiving.importBackup(backup), 0);
  assert.deepEqual(await receiving.listVersions('backup-history'), [local, second, first]);
  assert.deepEqual(await receiving.loadContent('backup-history'), content('original'));
});

test('invalid backup history creates neither local documents nor pending cloud writes', async () => {
  const remote = new FakeRemote();
  const device = client(remote);
  const backup = {
    format: 'minh-office-backup',
    files: [meta('valid'), meta('invalid')],
    contents: { valid: content('valid'), invalid: content('invalid') },
    versions: { invalid: [{ id: 'version', fileId: 'other', timestamp: 1, label: 'Invalid', content: content('history') }] },
  };
  await assert.rejects(device.workspace.importBackup(backup), /Lịch sử/);
  assert.deepEqual(await device.workspace.listFiles(), []);
  await device.workspace.syncNow();
  assert.equal(remote.records.size, 0);
  assert.deepEqual((await device.state.read()).pending, {});
});

test('malformed snapshot content is rejected before the first backup record enters the outbox', async () => {
  const remote = new FakeRemote();
  const device = client(remote);
  await device.workspace.saveFile(meta('retained'), content('existing'));
  const before = await device.state.read();
  await assert.rejects(device.workspace.importBackup({
    format: 'minh-office-backup',
    files: [meta('first'), meta('second')],
    contents: { first: content('first'), second: content('second') },
    versions: { second: [{ id: 'version', fileId: 'second', timestamp: 1, label: 'Malformed', content: { kind: 'doc' } }] },
  }), /Lịch sử/);
  assert.deepEqual(await device.state.read(), before);
  assert.deepEqual((await device.workspace.listFiles()).map((file) => file.id), ['retained']);
  assert.deepEqual(await device.workspace.loadContent('retained'), content('existing'));
  assert.equal(await device.workspace.loadContent('first'), undefined);
  assert.deepEqual(await device.workspace.listVersions('second'), []);
  await device.workspace.syncNow();
  assert.deepEqual([...remote.records.keys()], ['retained']);
});

test('concurrent edits create a distinct conflict copy and preserve the remote original', async () => {
  const remote = new FakeRemote();
  const a = client(remote).workspace;
  const b = client(remote).workspace;
  await a.saveFile(meta('shared'), content('original'));
  await a.syncNow(); await b.syncNow();
  await a.saveFile(meta('shared'), content('first edit'));
  await b.saveFile(meta('shared'), content('second edit'));
  await a.syncNow(); await b.syncNow(); await a.syncNow();
  const files = await b.listFiles();
  assert.equal(files.length, 2);
  const conflict = files.find((file) => file.id !== 'shared')!;
  assert.match(conflict.name, /bản xung đột/);
  assert.deepEqual(await b.loadContent('shared'), content('first edit'));
  assert.deepEqual(await b.loadContent(conflict.id), content('second edit'));
  assert.equal((await a.listFiles()).length, 2);
});

test('editing during an upload retains a new generation with the acknowledged base', async () => {
  const remote = new FakeRemote();
  const a = client(remote).workspace;
  await a.saveFile(meta('during'), content('first'));
  let entered!: () => void;
  const uploading = new Promise<void>((resolve) => { entered = resolve; });
  let resume!: () => void;
  const wait = new Promise<void>((resolve) => { resume = resolve; });
  remote.beforeWrite = async () => { remote.beforeWrite = undefined; entered(); await wait; };
  const syncing = a.syncNow();
  await uploading;
  await a.saveFile(meta('during'), content('second'));
  resume();
  await syncing;
  assert.deepEqual(remote.records.get('during')?.content, content('second'));
  assert.equal(a.getStatus().pending, 0);
  assert.equal(remote.records.size, 1);
});

test('offline delete versus concurrent remote edit preserves the edited original', async () => {
  const remote = new FakeRemote();
  const a = client(remote).workspace;
  const b = client(remote).workspace;
  await a.saveFile(meta('delete-edit'), content('original'));
  await a.syncNow(); await b.syncNow();
  await b.removeFile('delete-edit');
  await a.saveFile(meta('delete-edit'), content('keep edited'));
  await a.syncNow(); await b.syncNow();
  assert.deepEqual(await b.loadContent('delete-edit'), content('keep edited'));
  assert.equal(remote.records.get('delete-edit')?.deleted, false);
});

test('remote delete versus offline local edit preserves the edit as a distinct file', async () => {
  const remote = new FakeRemote();
  const a = client(remote).workspace;
  const b = client(remote).workspace;
  await a.saveFile(meta('deleted'), content('original'));
  await a.syncNow(); await b.syncNow();
  await b.saveFile(meta('deleted'), content('keep edited'));
  await a.removeFile('deleted');
  await a.syncNow(); await b.syncNow();
  assert.equal(await b.loadContent('deleted'), undefined);
  const files = await b.listFiles();
  assert.equal(files.length, 1);
  assert.notEqual(files[0].id, 'deleted');
  assert.deepEqual(await b.loadContent(files[0].id), content('keep edited'));
});

test('account-local migration preserves collisions and never imports guest drafts', async () => {
  const remote = new FakeRemote();
  const a = client(remote).workspace;
  await a.saveFile(meta('existing'), content('remote'));
  await a.syncNow();
  const device = client(remote);
  await device.local.saveFile(meta('existing'), content('old local'));
  const guest = createWorkspaceStorage(null);
  await guest.saveFile(meta('guest-only'), content('private draft'));
  await device.workspace.syncNow();
  assert.equal((await device.workspace.listFiles()).length, 2);
  assert.deepEqual(await device.workspace.loadContent('existing'), content('remote'));
  assert.equal(remote.records.has('guest-only'), false);
});

test('durable snapshot recovers interruption between outbox persistence and local write', async () => {
  const remote = new FakeRemote();
  const device = client(remote);
  const broken = { ...device.local, replaceFile: async () => { throw new Error('Simulated interrupted local write'); } };
  const a = createSyncedWorkspace('crash-account', broken, remote, device.state);
  await assert.rejects(a.saveFile(meta('crash'), content('recover me')));
  const recovered = device.reopen();
  assert.deepEqual(await recovered.loadContent('crash'), content('recover me'));
  await recovered.syncNow();
  assert.deepEqual(remote.records.get('crash')?.content, content('recover me'));
});

test('stopping cancels subscriptions and late uploads remain bound to their original account', async () => {
  const firstRemote = new FakeRemote();
  const secondRemote = new FakeRemote();
  const first = client(firstRemote, 'first-account');
  const second = client(secondRemote, 'second-account').workspace;
  const stop = first.workspace.start();
  assert.equal(firstRemote.listeners.size, 1);
  await first.workspace.saveFile(meta('private'), content('first account'));
  let entered!: () => void;
  const uploading = new Promise<void>((resolve) => { entered = resolve; });
  let resume!: () => void;
  const wait = new Promise<void>((resolve) => { resume = resolve; });
  firstRemote.beforeWrite = async () => { firstRemote.beforeWrite = undefined; entered(); await wait; };
  const syncing = first.workspace.syncNow();
  await uploading;
  stop(); stop();
  assert.equal(firstRemote.listeners.size, 0);
  await second.saveFile(meta('second'), content('second account'));
  await second.syncNow();
  resume(); await syncing;
  assert.equal(secondRemote.records.has('private'), false);
  assert.equal(await second.loadContent('private'), undefined);
  const recovered = first.reopen();
  await recovered.syncNow();
  assert.equal((await recovered.listFiles()).length, 1);
  assert.equal(recovered.getStatus().pending, 0);
});

test('active editors defer remote adoption and preserve subsequent edits until close', async () => {
  const remote = new FakeRemote();
  const a = client(remote).workspace;
  const b = client(remote).workspace;
  await a.saveFile(meta('active'), content('original'));
  await a.syncNow(); await b.syncNow();
  b.setActiveFile('active');
  await a.saveFile(meta('active'), content('remote update'));
  await a.syncNow(); await b.syncNow();
  assert.deepEqual(await b.loadContent('active'), content('original'));
  await b.saveFile(meta('active'), content('local edit after remote update'));
  await b.syncNow();
  assert.equal(b.getStatus().pending, 1);
  assert.match(b.getStatus().message!, /Đóng tài liệu/);
  assert.deepEqual(remote.records.get('active')?.content, content('remote update'));
  await b.saveFile(meta('active'), content('latest local edit'));
  b.setActiveFile(null);
  await b.syncNow();
  const copy = (await b.listFiles()).find((file) => file.id !== 'active')!;
  assert.deepEqual(await b.loadContent(copy.id), content('latest local edit'));
  assert.deepEqual(await b.loadContent('active'), content('remote update'));
  assert.equal(b.getStatus().pending, 0);
});

test('an interrupted remote adoption is replayed on reopening', async () => {
  const remote = new FakeRemote();
  const a = client(remote).workspace;
  await a.saveFile(meta('incoming'), content('remote contents'));
  await a.syncNow();
  const device = client(remote);
  const broken = { ...device.local, replaceFile: async () => { throw new Error('Interrupted download'); } };
  const b = createSyncedWorkspace('download-crash', broken, remote, device.state);
  for (let attempt = 0; attempt < 3; attempt++) await b.syncNow();
  assert.equal(b.getStatus().state, 'error');
  const recovered = device.reopen();
  assert.deepEqual(await recovered.loadContent('incoming'), content('remote contents'));
  await recovered.syncNow();
  assert.equal((await recovered.listFiles()).length, 1);
});

test('an active tab keeps its editor base when a sibling tab advances shared IndexedDB', async () => {
  const remote = new FakeRemote();
  const firstDevice = client(remote).workspace;
  const secondDevice = client(remote);
  const editingTab = secondDevice.workspace;
  const siblingTab = secondDevice.reopen();
  await firstDevice.saveFile(meta('tab-shared'), content('original'));
  await firstDevice.syncNow(); await editingTab.syncNow();
  editingTab.setActiveFile('tab-shared');
  await editingTab.loadContent('tab-shared');
  await firstDevice.saveFile(meta('tab-shared'), content('remote edit'));
  await firstDevice.syncNow(); await siblingTab.syncNow();
  await editingTab.saveFile(meta('tab-shared'), content('stale editor changes'));
  await editingTab.syncNow();
  assert.deepEqual(remote.records.get('tab-shared')?.content, content('remote edit'));
  editingTab.setActiveFile(null);
  await editingTab.syncNow();
  const copy = (await editingTab.listFiles()).find((file) => file.id !== 'tab-shared')!;
  assert.deepEqual(await editingTab.loadContent(copy.id), content('stale editor changes'));
  assert.deepEqual(await editingTab.loadContent('tab-shared'), content('remote edit'));
});

for (const uploader of ['editing', 'sibling'] as const) {
  test(`an active tab adopts the base when a sibling tab uploads its own edit (next pass by ${uploader} tab)`, async () => {
    const remote = new FakeRemote();
    const device = client(remote);
    const editingTab = device.workspace;
    const siblingTab = device.reopen();
    await editingTab.saveFile(meta('own-upload'), content('original'));
    await editingTab.syncNow();
    editingTab.setActiveFile('own-upload');
    await editingTab.loadContent('own-upload');
    await editingTab.saveFile(meta('own-upload'), content('first edit'));
    await siblingTab.syncNow();
    assert.deepEqual(remote.records.get('own-upload')?.content, content('first edit'));
    await editingTab.saveFile(meta('own-upload'), content('second edit'));
    await (uploader === 'editing' ? editingTab : siblingTab).syncNow();
    assert.deepEqual(remote.records.get('own-upload')?.content, content('second edit'));
    assert.equal(remote.records.size, 1);
    assert.equal((await editingTab.listFiles()).length, 1);
    assert.deepEqual(await editingTab.loadContent('own-upload'), content('second edit'));
    assert.deepEqual(Object.keys((await device.state.read()).pending), []);
    assert.notEqual(editingTab.getStatus().state, 'error');
    await editingTab.saveFile(meta('own-upload'), content('third edit'));
    await siblingTab.syncNow();
    await editingTab.saveFile(meta('own-upload'), content('fourth edit'));
    await editingTab.syncNow();
    assert.deepEqual(remote.records.get('own-upload')?.content, content('fourth edit'));
    assert.equal(remote.records.size, 1);
  });
}

test('a file rejected by the cloud stays local without blocking other pending files', async () => {
  const remote = new FakeRemote();
  const write = remote.write.bind(remote);
  let rejected = 0;
  remote.write = async (record, expected) => {
    if (record.id === 'too-large') { rejected++; throw new Error('cloud/payload-too-large: record exceeds the sync limit'); }
    return write(record, expected);
  };
  const a = client(remote).workspace;
  await a.saveFile(meta('too-large'), content('large file'));
  await a.saveFile(meta('normal'), content('normal file'));
  await a.syncNow();
  assert.equal(rejected, 1);
  assert.deepEqual(remote.records.get('normal')?.content, content('normal file'));
  assert.deepEqual(await a.loadContent('too-large'), content('large file'));
  assert.equal(a.getStatus().pending, 1);
  assert.equal(a.getStatus().state, 'error');
  await a.syncNow();
  assert.equal(rejected, 1);
  assert.equal(a.getStatus().state, 'error');
  await a.saveFile(meta('too-large'), content('smaller file'));
  await a.syncNow();
  assert.equal(rejected, 2);
});

test('remote adoption retries in the same engine after a temporary local write failure', async () => {
  const remote = new FakeRemote();
  const source = client(remote).workspace;
  await source.saveFile(meta('retry-incoming'), content('remote copy'));
  await source.syncNow();
  const device = client(remote);
  let failOnce = true;
  const storage = { ...device.local, replaceFile: async (...args: Parameters<typeof device.local.replaceFile>) => {
    if (failOnce) { failOnce = false; throw new Error('Temporary local storage error'); }
    return device.local.replaceFile(...args);
  } };
  const target = createSyncedWorkspace('retry-account', storage, remote, device.state);
  await target.syncNow();
  assert.equal(target.getStatus().state, 'syncing');
  await target.syncNow();
  assert.deepEqual(await target.loadContent('retry-incoming'), content('remote copy'));
  assert.equal(target.getStatus().state, 'synced');
});

test('two open tabs preserve both unsent edits in their shared local outbox', async () => {
  const remote = new FakeRemote();
  const device = client(remote);
  const first = device.workspace;
  const second = device.reopen();
  await first.saveFile(meta('two-tabs'), content('original'));
  await first.syncNow();
  first.setActiveFile('two-tabs');
  second.setActiveFile('two-tabs');
  await first.loadContent('two-tabs');
  await second.loadContent('two-tabs');
  await first.saveFile(meta('two-tabs'), content('first tab edit'));
  await second.saveFile(meta('two-tabs'), content('second tab edit'));
  first.setActiveFile(null);
  second.setActiveFile(null);
  await second.syncNow();
  const files = await first.listFiles();
  assert.equal(files.length, 2);
  const copy = files.find((file) => file.id !== 'two-tabs')!;
  assert.deepEqual(await first.loadContent(copy.id), content('first tab edit'));
  assert.deepEqual(await first.loadContent('two-tabs'), content('second tab edit'));
  assert.equal(remote.records.size, 2);
});

test('guest snapshot copies chosen history under a new ID without overwriting an account document', async () => {
  const accountId = `snapshot-target-${++sequence}`;
  const guest = createWorkspaceStorage(`snapshot-draft-${sequence}`);
  await guest.saveFile(meta('collision'), content('guest draft'));
  const originalVersion = await guest.saveVersion('collision', content('guest history'), 'previous guest version');
  const accountLocal = createWorkspaceStorage(accountId);
  await accountLocal.saveFile(meta('collision'), content('existing account document'));
  const saved = await saveAccountSnapshot({ accountId, sourceUserId: undefined, sourceStorage: guest, meta: meta('collision'), content: content('new guest snapshot'), label: 'chosen snapshot' });
  assert.notEqual(saved.meta.id, 'collision');
  assert.deepEqual(await accountLocal.loadContent('collision'), content('existing account document'));
  assert.deepEqual(await accountLocal.loadContent(saved.meta.id), content('new guest snapshot'));
  assert.deepEqual(await guest.loadContent('collision'), content('guest draft'));
  const versions = await saved.storage.listVersions(saved.meta.id);
  assert.equal(versions.length, 2);
  assert.equal(versions[1].id, originalVersion.id);
  assert.ok(versions.every((version) => version.fileId === saved.meta.id));
  const outbox = await createSyncStateStore(accountId).read();
  assert.equal(outbox.pending[saved.meta.id].record.versions.length, 2);
});

test('signed-in snapshot writes its content and version through the durable sync outbox', async () => {
  const accountId = `signed-snapshot-${++sequence}`;
  const sourceStorage = createWorkspaceStorage(accountId);
  await sourceStorage.saveFile(meta('signed-snapshot'), content('original'));
  const saved = await saveAccountSnapshot({ accountId, sourceUserId: accountId, sourceStorage, meta: meta('signed-snapshot'), content: content('latest'), label: 'snapshot' });
  assert.equal(saved.meta.id, 'signed-snapshot');
  const outbox = await createSyncStateStore(accountId).read();
  assert.deepEqual(outbox.pending['signed-snapshot'].record.content, content('latest'));
  assert.equal(outbox.pending['signed-snapshot'].record.versions[0].id, saved.version.id);
});

test('a file open in another document tab keeps its local copy until that tab closes', async () => {
  const remote = new FakeRemote();
  const otherDevice = client(remote).workspace;
  const device = client(remote);
  const homeTab = device.workspace;
  const editorTab = device.reopen();
  await otherDevice.saveFile(meta('tabbed'), content('original'));
  await otherDevice.syncNow(); await homeTab.syncNow();
  editorTab.setActiveFile('tabbed');
  homeTab.setOpenFiles(['tabbed']);
  await otherDevice.saveFile(meta('tabbed'), content('remote edit'));
  await otherDevice.syncNow(); await homeTab.syncNow();
  assert.deepEqual(await homeTab.loadContent('tabbed'), content('original'));
  await editorTab.saveFile(meta('tabbed'), content('tab edit'));
  await homeTab.syncNow();
  assert.deepEqual(remote.records.get('tabbed')?.content, content('remote edit'));
  editorTab.setActiveFile(null);
  homeTab.setOpenFiles([]);
  await homeTab.syncNow();
  const copy = (await homeTab.listFiles()).find((file) => file.id !== 'tabbed')!;
  assert.deepEqual(await homeTab.loadContent(copy.id), content('tab edit'));
  assert.deepEqual(await homeTab.loadContent('tabbed'), content('remote edit'));
});

test('an unrelated file is still adopted while other files are held by tabs', async () => {
  const remote = new FakeRemote();
  const otherDevice = client(remote).workspace;
  const homeTab = client(remote).workspace;
  await otherDevice.saveFile(meta('held'), content('held original'));
  await otherDevice.saveFile(meta('free'), content('free original'));
  await otherDevice.syncNow(); await homeTab.syncNow();
  homeTab.setOpenFiles(['held']);
  await otherDevice.saveFile(meta('held'), content('held remote'));
  await otherDevice.saveFile(meta('free'), content('free remote'));
  await otherDevice.syncNow(); await homeTab.syncNow();
  assert.deepEqual(await homeTab.loadContent('held'), content('held original'));
  assert.deepEqual(await homeTab.loadContent('free'), content('free remote'));
  homeTab.setOpenFiles([]);
  await homeTab.syncNow();
  assert.deepEqual(await homeTab.loadContent('held'), content('held remote'));
});

test('the outbox keeps large records out of the state blob and still reads them back', async () => {
  const { createStore, get, keys, set } = await import('idb-keyval');
  const device = `outbox-split-${++sequence}`;
  const store = createSyncStateStore(device);
  const raw = createStore(`minh-office-sync:${device}`, 'outbox');
  const big = content('x'.repeat(200_000));
  const record: RemoteRecord = { id: 'big', meta: meta('big'), content: big, versions: [], deleted: false, revision: '' };
  await store.write({ bases: {}, pending: { big: { generation: 1, record } }, generation: 1 });
  const blob = await get<Record<string, unknown>>('state', raw);
  assert.ok(JSON.stringify(blob).length < 1000);
  assert.deepEqual((await createSyncStateStore(device).read()).pending.big.record.content, big);
  const next: RemoteRecord = { ...record, content: content('y') };
  await store.write({ bases: {}, pending: { big: { generation: 2, record: next } }, generation: 2 });
  const stored = (await keys(raw)).map(String).sort();
  assert.equal(stored.length, 2);
  assert.ok(stored[0].startsWith('record:big:'));
  assert.equal(stored[1], 'state');
  await set('record:big:orphan', record, raw);
  await createSyncStateStore(device).write({ bases: {}, pending: { big: { generation: 2, record: next } }, generation: 2 });
  assert.equal((await keys(raw)).map(String).filter((key) => key.startsWith('record:')).length, 1);
  await store.write({ bases: { big: '7' }, pending: {}, generation: 2 });
  assert.deepEqual((await keys(raw)).map(String), ['state']);
  await set('state', { bases: {}, pending: { legacy: { generation: 3, record: { ...record, id: 'legacy' } } }, generation: 3 }, raw);
  assert.equal((await createSyncStateStore(device).read()).pending.legacy.record.id, 'legacy');
});

test('a single transient failure stays quiet and repeated failures become visible', async () => {
  const remote = new FakeRemote();
  const device = client(remote).workspace;
  await device.saveFile(meta('quiet'), content('quiet'));
  remote.online = false;
  await device.syncNow();
  assert.equal(device.getStatus().state, 'syncing');
  remote.online = true;
  await device.syncNow();
  assert.equal(device.getStatus().state, 'synced');
  remote.online = false;
  await device.syncNow(); await device.syncNow();
  assert.equal(device.getStatus().state, 'syncing');
  await device.syncNow();
  assert.equal(device.getStatus().state, 'offline');
});

test('a save that reached the cloud before the reply was lost is adopted instead of becoming a conflict', async () => {
  const remote = new FakeRemote();
  const device = client(remote).workspace;
  await device.saveFile(meta('lost-ack'), content('first'));
  await device.syncNow();
  device.setActiveFile('lost-ack');
  await device.saveFile(meta('lost-ack'), content('second'));
  const write = remote.write.bind(remote);
  let dropReply = true;
  remote.write = async (record, expected, planned) => {
    const revision = await write(record, expected, planned);
    if (dropReply) { dropReply = false; throw Object.assign(new Error('Network dropped'), { code: 'unavailable' }); }
    return revision;
  };
  await device.syncNow();
  await device.saveFile(meta('lost-ack'), content('third'));
  await device.syncNow();
  assert.equal(device.getStatus().state, 'synced');
  assert.equal(device.getStatus().message, undefined);
  device.setActiveFile(null);
  await device.syncNow();
  assert.deepEqual((await device.listFiles()).map((file) => file.name), ['lost-ack.docx']);
  assert.deepEqual(remote.records.get('lost-ack')?.content, content('third'));
});

test('a star or rename from Home while the file is open in a tab never creates a conflict copy', async () => {
  const remote = new FakeRemote();
  const device = client(remote);
  const home = device.workspace;
  const tab = device.reopen();
  await home.saveFile(meta('shared'), content('start'));
  await home.syncNow();
  tab.setActiveFile('shared');
  home.setOpenFiles(['shared']);
  await tab.saveFile(meta('shared'), content('tab edit'));
  await home.updateMeta('shared', { starred: true });
  await tab.saveFile(meta('shared'), content('tab edit 2'));
  await home.syncNow();
  await home.updateMeta('shared', { name: 'renamed.docx' });
  await home.syncNow();
  await tab.saveFile({ ...meta('shared'), name: 'renamed.docx' }, content('tab edit 3'));
  await home.syncNow();
  assert.equal(home.getStatus().state, 'synced');
  tab.setActiveFile(null);
  home.setOpenFiles([]);
  await home.syncNow();
  const files = await home.listFiles();
  assert.deepEqual(files.map((file) => file.name), ['renamed.docx']);
  assert.equal(files[0].starred, true);
  assert.deepEqual(remote.records.get('shared')?.content, content('tab edit 3'));
});

test('opening a file updates only the local list and uploads nothing', async () => {
  const remote = new FakeRemote();
  const device = client(remote).workspace;
  await device.saveFile(meta('opened'), content('body'));
  await device.syncNow();
  let writes = 0;
  const write = remote.write.bind(remote);
  remote.write = async (...args) => { writes++; return write(...args); };
  await device.updateMeta('opened', { openedAt: 99 });
  assert.equal(device.getStatus().pending, 0);
  await device.syncNow();
  assert.equal(writes, 0);
  assert.equal((await device.listFiles())[0].openedAt, 99);
});

test('a dropped change listener is opened again', async () => {
  const remote = new FakeRemote();
  let subscriptions = 0;
  let failListener: ((error: unknown) => void) | undefined;
  remote.subscribe = (callback, onError) => { subscriptions++; failListener = onError; remote.listeners.add(callback); return () => { remote.listeners.delete(callback); }; };
  const device = client(remote).workspace;
  const stop = device.start();
  try {
    assert.equal(subscriptions, 1);
    failListener?.(Object.assign(new Error('listen stream closed'), { code: 'unavailable' }));
    await new Promise((resolve) => setTimeout(resolve, 4000));
    assert.equal(subscriptions, 2);
  } finally {
    stop();
  }
});

test('a Home change made before another device edited the file does not rebase a later tab edit onto it', async () => {
  const remote = new FakeRemote();
  const device = client(remote);
  const home = device.workspace;
  const other = client(remote).workspace;
  await home.saveFile(meta('later'), content('v1'));
  await home.syncNow();
  await home.updateMeta('later', { starred: true });
  await home.syncNow();
  await other.syncNow();
  await other.saveFile({ ...meta('later'), starred: true }, content('v2 from other device'));
  await other.syncNow();
  await home.syncNow();
  const tab = device.reopen();
  tab.setActiveFile('later');
  await new Promise((resolve) => setTimeout(resolve, 20));
  await tab.saveFile({ ...meta('later'), starred: true }, content('v3 typed on v2'));
  await home.syncNow();
  tab.setActiveFile(null);
  await home.syncNow();
  assert.deepEqual((await home.listFiles()).map((file) => file.name), ['later.docx']);
  assert.deepEqual(remote.records.get('later')?.content, content('v3 typed on v2'));
});

test('a permanent read error is reported and retried instead of being treated as synced', async () => {
  const remote = new FakeRemote();
  const source = client(remote).workspace;
  await source.saveFile(meta('unreadable'), content('remote'));
  await source.syncNow();
  remote.read = async () => { throw new Error('cloud/invalid-data: Invalid cloud manifest or chunk'); };
  const target = client(remote).workspace;
  await target.syncNow();
  assert.equal(target.getStatus().state, 'error');
});

test('a permission error is retried later instead of blocking the change for good', async () => {
  const remote = new FakeRemote();
  const write = remote.write.bind(remote);
  let deny = true;
  remote.write = async (...args) => {
    if (deny) { deny = false; throw Object.assign(new Error('Missing or insufficient permissions.'), { code: 'permission-denied' }); }
    return write(...args);
  };
  const device = client(remote);
  await device.workspace.saveFile(meta('denied'), content('body'));
  await device.workspace.syncNow();
  assert.equal(device.workspace.getStatus().state, 'error');
  await device.reopen().syncNow();
  assert.deepEqual(remote.records.get('denied')?.content, content('body'));
});

test('a change whose local write failed is never uploaded or overwritten before this device holds it', async () => {
  const remote = new FakeRemote();
  const device = `device-${++sequence}`;
  const base = createWorkspaceStorage(device);
  let failing = false;
  const local = { ...base, replaceFile: async (...args: Parameters<typeof base.replaceFile>) => {
    if (failing) throw Object.assign(new Error('The quota has been exceeded.'), { name: 'QuotaExceededError' });
    return base.replaceFile(...args);
  } };
  const workspace = createSyncedWorkspace('same-account', local, remote, createSyncStateStore(device));
  await workspace.saveFile(meta('quota'), content('first'));
  await workspace.syncNow();
  failing = true;
  await assert.rejects(workspace.saveFile(meta('quota'), content('second')), /quota/i);
  assert.equal(workspace.getStatus().state, 'error');
  assert.match(workspace.getStatus().message ?? '', /Chưa lưu được thay đổi/);
  await workspace.syncNow();
  assert.deepEqual(remote.records.get('quota')?.content, content('first'));
  await assert.rejects(workspace.updateMeta('quota', { name: 'renamed' }), /quota/i);
  failing = false;
  await workspace.updateMeta('quota', { name: 'renamed' });
  assert.deepEqual(await workspace.loadContent('quota'), content('second'));
  await workspace.syncNow();
  assert.deepEqual(remote.records.get('quota')?.content, content('second'));
  assert.equal(remote.records.get('quota')?.meta?.name, 'renamed');
  failing = true;
  await assert.rejects(workspace.saveFile(meta('quota'), content('third')), /quota/i);
  failing = false;
  await workspace.syncNow();
  assert.deepEqual(remote.records.get('quota')?.content, content('third'));
  assert.deepEqual(await workspace.loadContent('quota'), content('third'));
});

test('a queued change whose outbox record went missing is rebuilt from the local copy instead of being dropped', async () => {
  const remote = new FakeRemote();
  const device = `device-${++sequence}`;
  const local = createWorkspaceStorage(device);
  const first = createSyncedWorkspace('same-account', local, remote, createSyncStateStore(device));
  await first.saveFile(meta('lost'), content('synced'));
  await first.syncNow();
  remote.online = false;
  await first.saveFile(meta('lost'), content('edited offline'));
  const outbox = createStore(`minh-office-sync:${device}`, 'outbox');
  const records = (await keys(outbox)).filter((key) => typeof key === 'string' && key.startsWith('record:'));
  assert.ok(records.length > 0);
  await delMany(records, outbox);
  remote.online = true;
  const reopened = createSyncedWorkspace('same-account', local, remote, createSyncStateStore(device));
  const states: string[] = [];
  reopened.subscribe(() => { states.push(reopened.getStatus().state); });
  assert.deepEqual(await reopened.loadContent('lost'), content('edited offline'));
  assert.ok(states.includes('error'));
  await reopened.syncNow();
  assert.deepEqual(remote.records.get('lost')?.content, content('edited offline'));
  assert.match(reopened.getStatus().message ?? '', /dựng lại từ bản lưu trên máy/);
  const other = client(remote).workspace;
  await other.syncNow();
  assert.deepEqual(await other.loadContent('lost'), content('edited offline'));
});

test('record comparison matches the serialized form without building it', () => {
  const reference = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(reference);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, reference(item)]));
    return value;
  };
  const serialized = (record: RemoteRecord) => JSON.stringify(reference({ ...record, revision: '' }));
  const record = (patch: Record<string, unknown> = {}, revision = 'r1'): RemoteRecord => ({ id: 'file', meta: meta('file'), content: content('text'), versions: [], deleted: false, revision, ...patch } as RemoteRecord);
  const big = 'data:image/png;base64,' + 'A'.repeat(200_000);
  const variants: RemoteRecord[] = [
    record(), record({}, 'r2'), record({ deleted: true }), record({ meta: null }), record({ content: undefined }), record({ content: content('other') }),
    record({ meta: { ...meta('file'), name: 'x' } }), record({ meta: { preview: '', size: 1, deletedAt: null, starred: false, openedAt: 1, updatedAt: 1, createdAt: 1, kind: 'doc', name: 'file.docx', id: 'file' } }),
    record({ versions: [{ id: 'v', fileId: 'file', timestamp: 1, label: 'l', content: content('text') }] }),
    record({ versions: [{ label: 'l', timestamp: 1, fileId: 'file', id: 'v', content: content('text') }] }),
    record({ content: { ...content('text'), comments: undefined } }), record({ content: { ...content('text'), comments: [] } }),
    record({ content: { ...content('text'), extra: [undefined, null, Number.NaN, 0, -0, 'a'] } }), record({ content: { ...content('text'), extra: [null, null, null, 0, 0, 'a'] } }),
    record({ content: { ...content('text'), extra: [null, null, null, 0, 0] } }), record({ content: { ...content('text'), extra: { 0: null, 1: null } } }),
    record({ content: { kind: 'image', imageDataUrl: big, mimeType: 'image/png' } }), record({ content: { kind: 'image', imageDataUrl: big + 'B', mimeType: 'image/png' } }),
    record({ content: { kind: 'image', imageDataUrl: big.slice(0, -1) + 'B', mimeType: 'image/png' } }),
  ];
  for (const a of variants) for (const b of variants) assert.equal(sameRecord(a, b), serialized(a) === serialized(b), `${variants.indexOf(a)} vs ${variants.indexOf(b)}`);
  assert.equal(sameRecord(record(), record({}, 'r2')), true);
  assert.equal(sameRecord(record(), record({ content: content('other') })), false);
});

test('an image held as a blob URL is stored and queued as portable data', async () => {
  const remote = new FakeRemote();
  const { workspace } = client(remote);
  const bytes = new Uint8Array([73, 73, 42, 0, 8, 0, 0, 0]);
  const url = URL.createObjectURL(new Blob([bytes], { type: 'image/tiff' }));
  const imageMeta: FileMeta = { ...meta('scan'), kind: 'image', name: 'scan.tiff' };
  await workspace.saveFile(imageMeta, { kind: 'image', imageDataUrl: url, mimeType: 'image/tiff' });
  URL.revokeObjectURL(url);
  const expected = `data:image/tiff;base64,${Buffer.from(bytes).toString('base64')}`;
  assert.equal((await workspace.loadContent('scan') as { imageDataUrl: string }).imageDataUrl, expected);
  await workspace.syncNow();
  assert.equal((remote.records.get('scan')?.content as { imageDataUrl: string }).imageDataUrl, expected);
});

test('a cloud file that cannot be read is not downloaded again on every pass and never holds back the others', async (context) => {
  const remote = new FakeRemote();
  const source = client(remote).workspace;
  await source.saveFile(meta('broken'), content('broken'));
  await source.saveFile(meta('healthy'), content('healthy'));
  await source.syncNow();
  const list = remote.list.bind(remote);
  remote.list = async () => (await list()).map((file) => ({ ...file, name: `${file.id}.docx` }));
  const read = remote.read.bind(remote);
  let broken = true;
  let reads = 0;
  remote.read = async (id) => {
    if (id !== 'broken') return read(id);
    reads++;
    if (broken) throw new DOMException('The I/O read operation failed.', 'NotReadableError');
    return read(id);
  };
  const target = client(remote).workspace;
  context.after(target.start());
  const until = async (done: () => boolean) => { for (let turn = 0; turn < 100 && !done(); turn++) await new Promise((resolve) => setTimeout(resolve, 50)); };
  await until(() => target.getStatus().state === 'error');
  assert.equal(reads, 1);
  assert.match(target.getStatus().message ?? '', /broken\.docx/);
  assert.deepEqual(await target.loadContent('healthy'), content('healthy'));
  await target.saveFile(meta('local'), content('local'));
  await until(() => remote.records.has('local'));
  assert.deepEqual(remote.records.get('local')?.content, content('local'));
  await new Promise((resolve) => setTimeout(resolve, 3000));
  assert.equal(reads, 1);
  await source.saveFile(meta('broken'), content('newer'));
  await source.syncNow();
  await until(() => reads === 2);
  assert.equal(reads, 2);
  broken = false;
  await target.syncNow();
  assert.deepEqual(await target.loadContent('broken'), content('newer'));
  assert.equal(target.getStatus().state, 'synced');
});
