import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { randomBytes } from 'node:crypto';
import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing';
import { collection, doc, getDoc, getDocs, serverTimestamp, setDoc, Timestamp, type Firestore } from 'firebase/firestore';
import type { Auth } from 'firebase/auth';
import { createFirestoreWorkspace, type OrphanJournalStore } from '../src/lib/cloudWorkspace.ts';
import type { OrphanJournal } from '../src/lib/cloudCodec.ts';
import { desktopLoginDocumentId, sealForDesktop } from '../src/lib/desktopAuth.ts';
import type { RemoteRecord } from '../src/lib/syncTypes.ts';

const DRIVER = process.env.NATIVE_CORE_DRIVER;
const PROJECT = 'demo-minh-office-native';
const UID = 'native-owner';
const EMAIL = 'owner@example.com';
const WAIT_MS = 12_000;

type Json = Record<string, unknown>;

const encode = (value: Json) => Buffer.from(JSON.stringify(value)).toString('base64url');

function unsignedToken(claims: Json) {
  const now = Math.floor(Date.now() / 1000);
  return `${encode({ alg: 'none', typ: 'JWT' })}.${encode({ iat: now, exp: now + 3600, ...claims })}.`;
}

function firebaseToken(uid: string) {
  return unsignedToken({ iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, sub: uid, user_id: uid, auth_time: 1, firebase: { sign_in_provider: 'google.com', identities: {} } });
}

function identityService() {
  const calls: string[] = [];
  const server = createServer((request, response) => {
    calls.push(request.url ?? '');
    const profile = { localId: UID, email: EMAIL, displayName: 'Nguyễn Văn A', photoUrl: '' };
    const session = { idToken: firebaseToken(UID), refreshToken: 'refresh-1', expiresIn: '3600' };
    const reply = request.url?.includes(':signInWithIdp') ? { ...profile, ...session }
      : request.url?.includes(':lookup') ? { users: [profile] }
        : { id_token: session.idToken, refresh_token: 'refresh-2', expires_in: '3600', user_id: UID };
    request.resume().on('end', () => response.setHeader('content-type', 'application/json').end(JSON.stringify(reply)));
  });
  return { server, calls };
}

async function until<T>(read: () => Promise<T>, accept: (value: T) => boolean, what: string): Promise<T> {
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    const value = await read();
    if (accept(value)) return value;
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${what}: ${JSON.stringify(value)?.slice(0, 400)}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

class NativeApp {
  private process: ChildProcessWithoutNullStreams;
  private replies = new Map<number, (reply: Json) => void>();
  private sequence = 0;
  readonly events: Json[] = [];

  constructor(folder: string, authPort: number) {
    this.process = spawn(DRIVER!, [folder, PROJECT, `http://${process.env.FIRESTORE_EMULATOR_HOST}`, `http://127.0.0.1:${authPort}`]);
    this.process.stderr.pipe(process.stderr);
    createInterface({ input: this.process.stdout }).on('line', (line) => {
      const message = JSON.parse(line) as Json;
      if ('event' in message) this.events.push(message.event as Json);
      else this.replies.get(message.id as number)?.(message);
    });
  }

  async call<T>(call: string, input: Json = {}): Promise<T> {
    this.sequence += 1;
    const seq = this.sequence;
    const reply = await new Promise<Json>((resolve) => {
      this.replies.set(seq, resolve);
      this.process.stdin.write(`${JSON.stringify({ seq, call, ...input })}\n`);
    });
    if (reply.error) throw new Error(String(reply.error));
    return reply.ok as T;
  }

  synced() {
    return until(() => this.call<Json>('status'), (status) => status.state === 'synced', 'synced status');
  }

  async quit() {
    const closed = new Promise((resolve) => this.process.once('close', resolve));
    this.process.stdin.end();
    await closed;
  }
}

const paragraph = (text: string) => ({ kind: 'doc' as const, json: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] }, page: { size: 'A4' as const, orientation: 'portrait' as const, margins: { top: 1, right: 1.5, bottom: 1, left: 1 }, header: '', footer: '', pageNumbers: false } });
const meta = (id: string, name = 'Tài liệu 😀 “mẫu”') => ({ id, name, kind: 'doc' as const, createdAt: 1, updatedAt: 1, openedAt: 1, starred: false, deletedAt: null, size: 1, preview: 'x' });
const record = (id: string, text: string): RemoteRecord => ({ id, revision: '', deleted: false, meta: meta(id), content: paragraph(text), versions: [{ id: 'v_1', fileId: id, timestamp: 5, label: 'Bản đầu', content: paragraph(`${text} cũ`) }] }) as RemoteRecord;

describe('the native core and the web app share one workspace', { skip: !process.env.FIRESTORE_EMULATOR_HOST || !DRIVER, concurrency: false }, () => {
  let environment: RulesTestEnvironment;
  let identity: { server: Server; calls: string[] };
  let app: NativeApp;
  const folder = mkdtempSync(join(tmpdir(), 'office-core-'));
  const web = () => environment.authenticatedContext(UID).firestore() as unknown as Firestore;
  const journal = (): OrphanJournalStore & { value: OrphanJournal } => ({ value: {}, read() { return { ...this.value }; }, write(next) { this.value = { ...next }; } });
  const cloud = (db = web()) => createFirestoreWorkspace({ currentUser: { uid: UID } } as Auth, db, UID, { journal: journal() });
  const chunks = async (id: string) => (await getDocs(collection(web(), `users/${UID}/files/${id}/chunks`))).size;
  const port = () => (identity.server.address() as AddressInfo).port;

  before(async () => {
    const [host, emulatorPort] = process.env.FIRESTORE_EMULATOR_HOST!.split(':');
    environment = await initializeTestEnvironment({ projectId: PROJECT, firestore: { host, port: Number(emulatorPort), rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8') } });
    await environment.clearFirestore();
    identity = identityService();
    await new Promise<void>((resolve) => { identity.server.listen(0, '127.0.0.1', resolve); });
    app = new NativeApp(folder, port());
  });
  after(async () => {
    await app?.quit();
    identity?.server.close();
    await environment?.cleanup();
    rmSync(folder, { recursive: true, force: true });
  });

  test('the browser hands the sign-in to the app', async () => {
    const invitation = await app.call<{ code: string; url: string }>('signIn');
    assert.match(invitation.code, /^\d{3} \d{3}$/);
    const publicKey = new URLSearchParams(new URL(invitation.url).hash.slice(1)).get('key')!;
    const envelope = await sealForDesktop(publicKey, unsignedToken({ email: EMAIL }));
    const reference = doc(web(), 'desktopLogins', await desktopLoginDocumentId(publicKey));
    await setDoc(reference, { ...envelope, createdAt: serverTimestamp(), expireAt: Timestamp.fromMillis(Date.now() + 10 * 60 * 1000) });
    const session = await until(() => app.call<Json | null>('session'), Boolean, 'session');
    assert.deepEqual([session?.uid, session?.email, session?.displayName], [UID, EMAIL, 'Nguyễn Văn A']);
    assert.equal((await getDoc(reference)).exists(), false);
  });

  test('files written by the web app arrive in the native app unchanged', async () => {
    const large = randomBytes(900_000).toString('base64');
    await cloud().write(record('from-web', 'Xin chào'), null);
    await cloud().write(record('large-web', large), null);
    await app.call('start');
    await until(() => app.call<Json[]>('list'), (files) => files.length === 2, 'two files');
    for (const [id, text] of [['from-web', 'Xin chào'], ['large-web', large]]) {
      assert.deepEqual(await app.call('load', { id }), paragraph(text));
      assert.deepEqual(await app.call('versions', { id }), record(id, text).versions);
    }
    assert.equal((await app.call<Json[]>('list'))[0].name, meta('x').name);
  });

  test('a later web change is heard without asking again', async () => {
    await app.synced();
    const current = await cloud().read('from-web');
    const started = Date.now();
    await cloud().write(record('from-web', 'Sửa trên web'), current!.revision);
    await until(() => app.call<Json>('load', { id: 'from-web' }), (content) => JSON.stringify(content).includes('Sửa trên web'), 'the web change');
    assert.ok(Date.now() - started < 8000, `took ${Date.now() - started} ms`);
  });

  test('files written by the native app open in the web app, small and very large', async () => {
    const large = randomBytes(9_000_000).toString('base64');
    await app.call('save', { meta: meta('from-app'), content: paragraph('Từ ứng dụng') });
    await app.call('saveVersion', { id: 'from-app', content: paragraph('Bản cũ') });
    await app.call('save', { meta: meta('large-app'), content: paragraph(large) });
    await until(() => cloud().read('from-app'), (file) => file?.versions.length === 1, 'small upload');
    const stored = await until(() => cloud().read('large-app'), Boolean, 'large upload');
    assert.deepEqual(stored?.content, paragraph(large));
    const manifest = (await getDoc(doc(web(), `users/${UID}/files/large-app`))).data()!;
    assert.deepEqual([manifest.schema, manifest.chunkCount], [2, await chunks('large-app')]);
    await app.synced();
    await app.call('save', { meta: meta('large-app'), content: paragraph('ngắn lại') });
    await until(() => cloud().read('large-app'), (file) => JSON.stringify(file?.content).includes('ngắn lại'), 'shrunk file');
    await until(() => chunks('large-app'), (count) => count === 1, 'old chunks removed');
  });

  test('a large upload that was cut off continues at once', async () => {
    await app.synced();
    const large = randomBytes(20_000_000).toString('base64');
    await app.call('save', { meta: meta('cut-off'), content: paragraph(large) });
    await app.call('syncNow');
    await until(() => chunks('cut-off'), (count) => count > 0, 'the first chunks');
    await app.call('stop');
    const uploaded = await chunks('cut-off');
    assert.equal((await getDoc(doc(web(), `users/${UID}/files/cut-off`))).exists(), false);
    await app.call('start');
    const stored = await until(() => cloud().read('cut-off'), Boolean, 'the rest of the upload');
    assert.deepEqual(stored?.content, paragraph(large));
    assert.ok(uploaded < await chunks('cut-off'));
    await app.synced();
    await app.call('remove', { id: 'cut-off' });
    await until(() => chunks('cut-off'), (count) => count === 0, 'removed chunks');
  });

  test('edits on both sides are both kept', async () => {
    await app.synced();
    await app.call('hold', { id: 'from-web' });
    const current = await cloud().read('from-web');
    await cloud().write(record('from-web', 'web thắng'), current!.revision);
    await app.call('save', { meta: meta('from-web'), content: paragraph('ứng dụng sửa') });
    await until(() => app.call<Json>('status'), (status) => status.state === 'error', 'waiting for the file to close');
    await app.call('hold', { id: null });
    const files = await until(() => app.call<Json[]>('list'), (list) => list.some((file) => String(file.name).includes('(bản xung đột ')), 'conflict copy');
    const copy = files.find((file) => String(file.name).includes('(bản xung đột '))!;
    assert.deepEqual(await app.call('load', { id: copy.id }), paragraph('ứng dụng sửa'));
    assert.deepEqual(await app.call('load', { id: 'from-web' }), paragraph('web thắng'));
    await until(() => cloud().read(String(copy.id)), Boolean, 'uploaded copy');
  });

  test('deletions travel both ways and the session survives a restart', async () => {
    await app.synced();
    await app.call('remove', { id: 'from-app' });
    await until(() => cloud().read('from-app'), (file) => file?.deleted === true, 'deleted in the cloud');
    const current = await cloud().read('large-app');
    await app.quit();
    await cloud().write({ ...record('large-app', ''), deleted: true, meta: null, content: undefined, versions: [] }, current!.revision);
    app = new NativeApp(folder, port());
    await app.call('start');
    await until(() => app.call<Json[]>('list'), (files) => !files.some((file) => ['large-app', 'from-app'].includes(String(file.id))), 'deleted in the app');
    await app.synced();
  });

  test('adopting a web session and signing out', async () => {
    await app.call('signOut');
    assert.equal(await app.call('session'), null);
    assert.deepEqual(await app.call('list'), []);
    const session = await app.call<Json>('adopt', { refreshToken: 'refresh-web' });
    assert.equal(session.uid, UID);
    assert.ok((await app.call<Json[]>('list')).length > 0);
    assert.ok(identity.calls.every((url) => !url.includes('refresh')));
  });
});
