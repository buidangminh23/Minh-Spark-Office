import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { joinBackward, splitBlock } from 'prosemirror-commands';
import { history, redo, undo } from 'prosemirror-history';
import { Schema } from 'prosemirror-model';
import { liftListItem, sinkListItem, splitListItem, wrapInList } from 'prosemirror-schema-list';
import { EditorState, TextSelection } from 'prosemirror-state';
import { redo as liveRedo, undo as liveUndo, ySyncPlugin, yUndoPlugin } from '@tiptap/y-tiptap';
import * as Y from 'yjs';
import type { PeerMesh } from '../src/lib/live/peerMesh';

const FIRESTORE = `
export class Timestamp { constructor(ms) { this.ms = ms; } toMillis() { return this.ms; } }
const NOW = Symbol('now');
const check = (db) => { if (db.denied) throw Object.assign(new Error('permission-denied'), { code: 'permission-denied' }); if (!db.online) throw new Error('unavailable'); };
const put = (db, path, data) => {
  db.server.set(path, Object.fromEntries(Object.entries(data).map(([key, value]) => [key, value === NOW ? new Timestamp(Date.now()) : value])));
  for (const entry of [...db.server.watchers]) if (entry.path === path) queueMicrotask(() => entry.fire());
};
const snapshot = (db, path) => { const data = db.server.get(path); return { exists: () => data !== undefined, data: () => data }; };
export const doc = (db, ...parts) => ({ db, path: parts.join('/') });
export const serverTimestamp = () => NOW;
export const getDoc = async ({ db, path }) => { await null; check(db); return snapshot(db, path); };
export const onSnapshot = ({ db, path }, next) => {
  const entry = { path, fire: () => { if (db.online && !db.denied && db.server.watchers.has(entry)) next(snapshot(db, path)); } };
  db.server.watchers.add(entry);
  queueMicrotask(entry.fire);
  return () => db.server.watchers.delete(entry);
};
export const runTransaction = async (db, run) => {
  const writes = [];
  const before = db.server.turn;
  let done;
  db.server.turn = new Promise((resolve) => { done = resolve; });
  await before;
  try {
    check(db);
    const result = await run({ get: async (ref) => { check(db); return snapshot(db, ref.path); }, set: (ref, data) => writes.push([ref.path, data]) });
    check(db);
    for (const [path, data] of writes) put(db, path, data);
    return result;
  } finally { done(); }
};
export const writeBatch = (db) => {
  const steps = [];
  return {
    set: (ref, data) => steps.push(() => put(db, ref.path, data)),
    delete: (ref) => steps.push(() => db.server.delete(ref.path)),
    commit: async () => { await null; check(db); steps.forEach((step) => step()); },
  };
};
`;

registerHooks({
  resolve: (specifier, context, next) => (specifier === 'firebase/firestore' ? { url: `data:text/javascript,${encodeURIComponent(FIRESTORE)}`, shortCircuit: true } : next(specifier, context)),
});
Object.defineProperty(globalThis, 'document', { configurable: true, value: Object.assign(new EventTarget(), { visibilityState: 'visible' }) });
const quiet = console.warn;
console.warn = (...parts: unknown[]) => { if (!String(parts[0]).startsWith('live:')) quiet(...parts); };

const { HeadingNumbers } = await import('../src/editors/doc/headingNumbering.ts');
const { ListSeries } = await import('../src/editors/doc/listSeries.ts');
const { guessFieldMap, stdValue } = await import('../src/editors/doc/mailMerge.ts');
const { parseDelimited } = await import('../src/editors/doc/docTools.ts');
const { createLiveDocument } = await import('../src/lib/live/liveDoc.ts');
const { keepConcurrentWrites } = await import('../src/lib/live/concurrentWrites.ts');
const { mergeText, writeLocalChanges } = await import('../src/lib/live/localChanges.ts');
const { flattenWorkbook, mergeSheetText, SHEET_MAP, unflattenWorkbook } = await import('../src/lib/live/sheetSync.ts');
const { flattenPresentation, readSlides, sharedBase, SLIDE_COMMENT_MAP, SLIDE_MAP, unflattenPresentation, writeSlides } = await import('../src/lib/live/slideSync.ts');
const { readFlat } = await import('../src/lib/live/flatSync.ts');
const { seedStructured } = await import('../src/lib/live/liveSeed.ts');

const random = (start: number) => {
  let seed = start;
  return (limit: number) => {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
    return Math.floor((seed / 0x80000000) * limit);
  };
};
const pause = (ms = 0) => new Promise<void>((done) => { setTimeout(done, ms); });

const numbered = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'text*' },
    heading: { group: 'block', content: 'text*', defining: true, attrs: { level: { default: 1 }, numberLabel: { default: null } } },
    orderedList: { group: 'block', content: 'listItem+', attrs: { start: { default: 1 }, listStyle: { default: null }, series: { default: null } } },
    listItem: { content: 'paragraph block*' },
    text: {},
  },
});
const { heading, listItem, orderedList, paragraph } = numbered.nodes;
const text = (value: string) => numbered.text(value);

function withSteadyClock(run: (edit: () => void) => void) {
  const real = Date.now;
  let clock = 1_000_000;
  Date.now = () => clock;
  try { run(() => { clock += 1000; }); } finally { Date.now = real; }
}

test('heading numbers match an independent count through thousands of random edits, undo and redo', () => {
  const expected = (doc: any) => {
    const counts = [0, 0, 0];
    const labels: string[] = [];
    doc.forEach((node: any) => {
      if (node.type !== heading) return;
      const level = node.attrs.level - 1;
      for (let index = 0; index < level; index += 1) counts[index] ||= 1;
      counts[level] += 1;
      counts.fill(0, level + 1);
      labels.push(`${counts.slice(0, level + 1).join('.')}.`);
    });
    return labels;
  };
  const shown = (doc: any) => { const labels: string[] = []; doc.forEach((node: any) => { if (node.type === heading) labels.push(node.attrs.numberLabel); }); return labels; };
  const title = (value: string, level: number, numberLabel: string | null = null) => heading.create({ level, numberLabel }, text(value));
  let edits = 0;
  withSteadyClock((tick) => {
    for (let run = 0; run < 250; run += 1) {
      const pick = random(run * 7919 + 13);
      let state = EditorState.create({
        doc: numbered.nodes.doc.create(null, [title('a', 1, '1.'), title('b', 2, '1.1.'), title('c', 3, '1.1.1.'), title('d', 3, '1.1.2.'), title('e', 2, '1.2.'), paragraph.create(null, text('p')), title('f', 1, '2.')]),
        plugins: [...(HeadingNumbers.config.addProseMirrorPlugins as any).call({}), history({ newGroupDelay: 0 })],
      });
      const dispatch = (tr: any) => { tick(); state = state.apply(tr); };
      for (let step = 0; step < 25; step += 1) {
        const blocks: { node: any; pos: number }[] = [];
        state.doc.forEach((node, pos) => { blocks.push({ node, pos }); });
        const at = blocks[pick(blocks.length)];
        const before = state.doc;
        const edit = pick(8);
        if (edit === 0) dispatch(state.tr.insert(at.pos, title(`x${step}`, 1 + pick(3))));
        if (edit === 1 && blocks.length > 2) dispatch(state.tr.delete(at.pos, at.pos + at.node.nodeSize));
        if (edit === 2) dispatch(state.tr.setNodeMarkup(at.pos, heading, { ...at.node.attrs, level: 1 + pick(3) }));
        if (edit === 3) dispatch(state.tr.setNodeMarkup(at.pos, paragraph));
        if (edit === 4) { dispatch(state.tr.setSelection(TextSelection.create(state.doc, at.pos + 1 + pick(at.node.content.size + 1)))); splitBlock(state, dispatch); }
        if (edit === 5) { dispatch(state.tr.setSelection(TextSelection.create(state.doc, at.pos + 1))); joinBackward(state, dispatch); }
        if (edit === 6 && blocks.length > 2) {
          const target = blocks[pick(blocks.length)];
          const tr = state.tr.delete(at.pos, at.pos + at.node.nodeSize);
          if (target !== at) dispatch(tr.insert(tr.mapping.map(target.pos), at.node));
        }
        if (edit === 7) dispatch(state.tr.insertText('y', at.pos + 1));
        if (state.doc.eq(before)) continue;
        edits += 1;
        const after = state.doc;
        assert.deepEqual(shown(after), expected(after), `run ${run} step ${step} edit ${edit}`);
        undo(state, dispatch);
        assert.ok(state.doc.eq(before), `undo in run ${run} step ${step}`);
        redo(state, dispatch);
        assert.ok(state.doc.eq(after), `redo in run ${run} step ${step}`);
      }
    }
  });
  assert.ok(edits > 4000, String(edits));
});

test('list numbers count on through random edits, and undo and redo give back exactly what was shown', () => {
  const item = (value: string) => listItem.create(null, [paragraph.create(null, text(value))]);
  let edits = 0;
  withSteadyClock((tick) => {
    for (let run = 0; run < 400; run += 1) {
      const pick = random(run * 104729 + 7);
      const names = Array.from({ length: 6 }, (_, index) => `i${index}`);
      let state = EditorState.create({
        doc: numbered.nodes.doc.create(null, [orderedList.create({ series: 'main:1' }, names.map(item)), paragraph.create(null, text('end'))]),
        plugins: [...(ListSeries.config.addProseMirrorPlugins as any).call({ options: {} }), history({ newGroupDelay: 0 })],
      });
      const dispatch = (tr: any) => { tick(); state = state.apply(tr); };
      const verify = (where: string) => {
        let counter = 0;
        state.doc.forEach((node: any) => {
          if (node.type !== orderedList) return;
          assert.ok(node.attrs.series === 'main:1', where);
          assert.equal(node.attrs.start, counter + 1, where);
          counter += node.childCount;
        });
      };
      for (let step = 0; step < 15; step += 1) {
        const spots: number[] = [];
        const listed: number[] = [];
        state.doc.descendants((node, pos) => {
          if (!node.isTextblock) return true;
          spots.push(pos + 1);
          if (state.doc.resolve(pos).parent.type === listItem) listed.push(pos + 1);
          return false;
        });
        const before = state.doc;
        const edit = pick(4);
        if (listed.length < 3) break;
        const caret = listed[pick(listed.length)];
        dispatch(state.tr.setSelection(TextSelection.create(state.doc, caret)));
        if (edit === 0) liftListItem(listItem)(state, dispatch);
        if (edit === 1) { dispatch(state.tr.setSelection(TextSelection.create(state.doc, caret + state.selection.$from.parent.content.size))); dispatch(state.tr.insertText('z')); splitListItem(listItem)(state, dispatch); if (state.selection.$from.parent.content.size === 0) dispatch(state.tr.insertText('n')); }
        if (edit === 2) { const $at = state.selection.$from; const list = $at.node(-2); if (list.childCount > 1) dispatch(state.tr.delete($at.before(-1), $at.after(-1))); }
        if (edit === 3) dispatch(state.tr.insertText('t'));
        if (state.doc.eq(before)) continue;
        edits += 1;
        const after = state.doc;
        verify(`run ${run} step ${step} edit ${edit}`);
        const trail: any[] = [];
        for (let back = 0; back < 6 && !state.doc.eq(before); back += 1) { trail.push(state.doc); undo(state, dispatch); }
        assert.ok(state.doc.eq(before), `undo in run ${run} step ${step} edit ${edit}`);
        for (const _step of trail) redo(state, dispatch);
        assert.ok(state.doc.eq(after), `redo in run ${run} step ${step} edit ${edit}`);
      }
    }
  });
  assert.ok(edits > 3000, String(edits));
  assert.ok(sinkListItem && wrapInList);
});

test('mail merge matches common recipient headers to the right fields', () => {
  const english = guessFieldMap(['First Name', 'Last Name', 'Company Name', 'Address Line 1', 'Address Line 2', 'E-mail Address', 'Phone Number', 'Job Title']);
  assert.deepEqual({ ...english }, { firstName: 'First Name', lastName: 'Last Name', company: 'Company Name', address1: 'Address Line 1', address2: 'Address Line 2', email: 'E-mail Address', phone: 'Phone Number' });
  const vietnamese = guessFieldMap(['Tên công ty', 'Họ tên người nhận', 'Chuyên ngành', 'Tình trạng', 'Quan hệ', 'Địa chỉ email', 'Địa chỉ', 'Quận/Huyện', 'Tỉnh/Thành phố']);
  assert.equal(vietnamese.company, 'Tên công ty');
  assert.equal(vietnamese.fullName, 'Họ tên người nhận');
  assert.equal(vietnamese.email, 'Địa chỉ email');
  assert.equal(vietnamese.address1, 'Địa chỉ');
  assert.equal(vietnamese.district, 'Quận/Huyện');
  assert.equal(vietnamese.province, 'Tỉnh/Thành phố');
  const unrelated = guessFieldMap(['Chuyên ngành', 'Tình trạng', 'Quan hệ', 'Cơ quan']);
  assert.equal(unrelated.district, undefined);
  assert.equal(unrelated.province, undefined);
});

test('a gender column greets with Ông or Bà', () => {
  const headers = ['Họ tên', 'Giới tính'];
  const source = { headers, rows: [], fieldMap: { fullName: 'Họ tên', title: 'Giới tính' } } as any;
  assert.equal(stdValue(source, { 'Họ tên': 'A', 'Giới tính': 'Nam' }, 'title'), 'Ông');
  assert.equal(stdValue(source, { 'Họ tên': 'B', 'Giới tính': 'Nữ' }, 'title'), 'Bà');
  assert.equal(stdValue(source, { 'Họ tên': 'C', 'Giới tính': 'TS' }, 'title'), 'TS');
});

test('a recipient CSV keeps a tab or an inch mark inside a cell and honours sep=', () => {
  assert.deepEqual(parseDelimited('Tên,Ghi chú\nA,x\ty\nB,z').rows, [{ Tên: 'A', 'Ghi chú': 'x\ty' }, { Tên: 'B', 'Ghi chú': 'z' }]);
  assert.deepEqual(parseDelimited('Tên,Màn hình\nA,24"\nB,27"').rows, [{ Tên: 'A', 'Màn hình': '24"' }, { Tên: 'B', 'Màn hình': '27"' }]);
  assert.deepEqual(parseDelimited('sep=;\nTên;Tiền\nA;1,5').rows, [{ Tên: 'A', Tiền: '1,5' }]);
});

test('a recipient sheet keeps repeated headers, unnamed columns and dates', async () => {
  const { recordsFromRows, workbookRows } = await import('../src/editors/doc/mergeTable.ts');
  assert.deepEqual(recordsFromRows([['', ''], ['Tên', 'Tên', ''], ['A', 'B', 'C']]), { headers: ['Tên', 'Tên (2)', 'Cột 3'], rows: [{ Tên: 'A', 'Tên (2)': 'B', 'Cột 3': 'C' }] });
  const { formatCellDisplay } = await import('../src/lib/xlsxConvert.ts');
  const sheet = (id: string, cellData: any, extra = {}) => ({ id, name: id, rowCount: 9, columnCount: 9, cellData, rowData: {}, columnData: {}, mergeData: [], ...extra });
  const book = { id: 'b', name: 'b', styles: { d: { n: { pattern: 'dd/mm/yyyy' } } }, sheetOrder: ['h', 's'], sheets: { h: sheet('h', { 0: { 0: { v: 'ẩn' } } }, { hidden: 1 }), s: sheet('s', { 0: { 0: { v: 'Ngày' }, 1: { v: 'Mã' } }, 1: { 0: { v: 45322, t: 2, s: 'd' }, 1: { v: 123456789012, t: 2 } } }) } } as any;
  assert.deepEqual(workbookRows(book, formatCellDisplay), [['Ngày', 'Mã'], ['31/01/2024', '123456789012']]);
});

test('each merged letter numbers its own lists', async () => {
  const { ownLists } = await import('../src/editors/doc/mailingsRun.ts');
  const letter = { type: 'doc', content: [{ type: 'orderedList', attrs: { start: 1, series: 'k:1' }, content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'a' }] }] }] }, { type: 'paragraph', content: [{ type: 'text', text: 'x' }] }] };
  const merged = numbered.nodeFromJSON({ type: 'doc', content: [1, 2, 3].flatMap((copy) => ownLists(letter as any, copy).content!) });
  let state = EditorState.create({ doc: merged, plugins: (ListSeries.config.addProseMirrorPlugins as any).call({ options: {} }) });
  state = state.apply(state.tr.insert(0, paragraph.create(null, text('top'))));
  const starts: number[] = [];
  state.doc.forEach((node) => { if (node.type === orderedList) starts.push(node.attrs.start); });
  assert.deepEqual(starts, [1, 1, 1]);
});

test('accept and reject act on the selected change, not on the one that ends where it begins', async () => {
  const { changesAt } = await import('../src/editors/doc/reviewActions.ts');
  const list = [{ from: 5, to: 9, kind: 'deletion' }, { from: 9, to: 12, kind: 'insertion' }] as any[];
  assert.deepEqual(changesAt(list, { from: 9, to: 12 }), [list[1]]);
  assert.deepEqual(changesAt(list, { from: 5, to: 12 }), list);
  assert.deepEqual(changesAt(list, { from: 12, to: 12 }), [list[1]]);
  assert.deepEqual(changesAt(list, { from: 20, to: 20 }), []);
});

type Server = Map<string, any> & { watchers: Set<any>; turn: Promise<void> };
const newServer = (): Server => Object.assign(new Map<string, any>(), { watchers: new Set<any>(), turn: Promise.resolve() });
type Mode = { shuffle?: boolean; repeat?: boolean };

class Room {
  readonly server = newServer();
  readonly peers: Peer[] = [];
  readonly queue: (() => void)[] = [];
  private readonly pick: (limit: number) => number;
  readonly mode: Mode;
  constructor(seed: number, mode: Mode = {}) { this.pick = random(seed); this.mode = mode; }

  post(deliver: () => void) {
    this.queue.push(deliver);
    if (this.mode.repeat && this.pick(3) === 0) this.queue.push(deliver);
  }

  async settle() {
    for (let still = 0; still < 3;) {
      if (!this.queue.length) { still += 1; await pause(); continue; }
      still = 0;
      this.queue.splice(this.mode.shuffle ? this.pick(this.queue.length) : 0, 1)[0]();
    }
  }
}

class Peer {
  readonly links = new Set<Peer>();
  readonly db: any;
  readonly live: any;
  readonly kept: { update: Uint8Array | null };
  private readonly messages = new Set<any>();
  private readonly joins = new Set<any>();
  private readonly room: Room;
  readonly id: string;

  constructor(room: Room, id: string, options: { canWrite?: boolean; epoch?: number; kept?: { update: Uint8Array | null } } = {}) {
    this.room = room;
    this.id = id;
    this.db = { server: room.server, online: true, denied: false };
    this.kept = options.kept ?? { update: null };
    const mesh = {
      peerId: id,
      serverNow: () => Date.now(),
      status: () => (this.links.size ? 'online' : 'alone'),
      send: (channel: number, data: Uint8Array, target?: string) => {
        for (const peer of this.links) if (!target || target === peer.id) room.post(() => { if (this.links.has(peer)) peer.receive(channel, data, this); });
      },
      onMessage: (listener: any) => { this.messages.add(listener); return () => this.messages.delete(listener); },
      onJoin: (listener: any) => { this.joins.add(listener); return () => this.joins.delete(listener); },
    } as unknown as PeerMesh;
    const { kept } = this;
    this.live = createLiveDocument(this.db, { teamId: 't', itemId: 'i', epoch: options.epoch }, mesh, {
      canWrite: options.canWrite ?? true, userName: id, uid: id,
      recovery: { read: async () => kept.update, write: async (update) => { kept.update = update; }, clear: async () => { kept.update = null; } },
    });
    room.peers.push(this);
  }

  receive(channel: number, data: Uint8Array, from: Peer) {
    for (const listener of this.messages) listener(channel, data, { peerId: from.id, uid: from.id });
  }

  link(...others: Peer[]) {
    for (const other of others) {
      this.links.add(other);
      other.links.add(this);
      for (const listener of this.joins) listener({ peerId: other.id });
      for (const listener of other.joins) listener({ peerId: this.id });
    }
  }

  offline() {
    this.db.online = false;
    for (const other of this.links) other.links.delete(this);
    this.links.clear();
  }

  online(...others: Peer[]) {
    this.db.online = true;
    this.link(...others);
  }
}

const docSchema = new Schema({ nodes: { doc: { content: 'block+' }, paragraph: { group: 'block', content: 'text*' }, text: {} } });
const page = { size: 'A4', margin: 1 } as any;
const letters = (...lines: string[]) => docSchema.nodes.doc.create(null, lines.map((line) => docSchema.nodes.paragraph.create(null, docSchema.text(line))));

class Editing {
  state: EditorState;
  private readonly views: any[] = [];
  constructor(ydoc: Y.Doc) {
    this.state = EditorState.create({ schema: docSchema, plugins: [ySyncPlugin(ydoc.getXmlFragment('default')), yUndoPlugin()] });
    for (const plugin of this.state.plugins) if (plugin.spec.view) this.views.push(plugin.spec.view(this as any));
  }
  hasFocus() { return false; }
  dispatch(tr: any) {
    const before = this.state;
    this.state = this.state.apply(tr);
    for (const view of this.views) view.update?.(this, before);
  }
  type(value: string, pick: (limit: number) => number) {
    const blocks: number[] = [];
    this.state.doc.forEach((node, pos) => { blocks.push(pos + 1 + pick(Math.floor(node.content.size / 5) + 1) * 5); });
    this.dispatch(this.state.tr.insertText(value, blocks[pick(blocks.length)]));
  }
  undo() { return liveUndo(this.state); }
  redo() { return liveRedo(this.state); }
  get lines() { const lines: string[] = []; this.state.doc.forEach((node) => { lines.push(node.textContent); }); return lines; }
}

const closeAll = async (...peers: Peer[]) => { for (const peer of peers) await peer.live.destroy(); };
const { seedDocument } = await import('../src/lib/live/liveSeed.ts') as any;

test('three people typing at once with shuffled and repeated updates lose nothing and end the same', async () => {
  for (const seed of [3, 11, 29]) {
    const room = new Room(seed, { shuffle: true, repeat: true });
    const pick = random(seed * 31);
    const first = new Peer(room, 'a');
    first.live.start();
    assert.equal(await first.live.open(), 'seed');
    seedDocument(first.live.ydoc, letters('00000', '11111'), page, []);
    await first.live.save(true);
    const others = [new Peer(room, 'b'), new Peer(room, 'c')];
    for (const peer of others) { peer.live.start(); assert.equal(await peer.live.open(), 'loaded'); }
    first.link(...others);
    others[0].link(others[1]);
    await room.settle();
    const peers = [first, ...others];
    const editors = peers.map((peer) => new Editing(peer.live.ydoc));
    await pause(5);
    const typed: string[] = [];
    for (let step = 0; step < 90; step += 1) {
      const who = pick(3);
      const token = `<${String(typed.length).padStart(3, '0')}>`;
      typed.push(token);
      editors[who].type(token, pick);
      if (step === 30) peers[2].offline();
      if (step === 60) peers[2].online(peers[0], peers[1]);
      if (pick(4) === 0) await room.settle();
    }
    await room.settle();
    await pause(5);
    const [final] = editors.map((editor) => editor.lines);
    for (const editor of editors) assert.deepEqual(editor.lines, final);
    const whole = final.join('\n');
    for (const token of typed) assert.equal(whole.split(token).length, 2, `${token} in ${whole}`);
    await closeAll(...peers);
    const late = new Peer(room, 'late');
    assert.equal(await late.live.open(), 'loaded');
    assert.deepEqual(new Editing(late.live.ydoc).lines, final);
    await closeAll(late);
  }
});

test('undo right after sharing a document does not empty it', () => {
  const ydoc = new Y.Doc();
  const editor = new Editing(ydoc);
  seedDocument(ydoc, letters('hợp đồng'), page, []);
  assert.deepEqual(editor.lines, ['hợp đồng']);
  editor.undo();
  assert.deepEqual(editor.lines, ['hợp đồng']);
});

test('two people who both start sharing the same file end with one copy', () => {
  const [one, two] = [new Y.Doc(), new Y.Doc()];
  for (const ydoc of [one, two]) seedDocument(ydoc, letters('một', 'hai'), page, []);
  one.getXmlFragment('default').insert(2, [new Y.XmlElement('paragraph')]);
  Y.applyUpdate(two, Y.encodeStateAsUpdate(one));
  Y.applyUpdate(one, Y.encodeStateAsUpdate(two));
  assert.equal(one.getXmlFragment('default').length, 3);
  assert.equal(two.getXmlFragment('default').toString(), one.getXmlFragment('default').toString());
});

test('work kept after a failed first save comes back once, not doubled', async () => {
  const room = new Room(1);
  const kept = { update: null as Uint8Array | null };
  const before = new Peer(room, 'a', { kept });
  before.live.start();
  assert.equal(await before.live.open(), 'seed');
  seedDocument(before.live.ydoc, letters('gốc'), page, []);
  before.db.online = false;
  new Editing(before.live.ydoc).type('sửa  ', () => 0);
  await before.live.destroy();
  assert.ok(kept.update);
  room.server.delete('teams/t/items/i/live/lock');
  const again = new Peer(room, 'a2', { kept });
  again.live.start();
  assert.equal(await again.live.open(), 'loaded');
  assert.deepEqual(new Editing(again.live.ydoc).lines, ['sửa  gốc']);
  await closeAll(again);
});

test('a person joining late does not put back the old page setup', async () => {
  const { sharedPage, writePageChanges } = await import('../src/lib/live/livePage.ts');
  const ydoc = new Y.Doc();
  const map = ydoc.getMap('docMeta');
  const old = { size: 'A4', orientation: 'portrait', header: 'cũ' } as any;
  map.set('page', { ...old, orientation: 'landscape', protectHash: 'x' });
  assert.equal(writePageChanges(map, old, old), false);
  writePageChanges(map, old, { ...old, header: 'mới' });
  assert.deepEqual(sharedPage(map), { size: 'A4', orientation: 'landscape', header: 'mới', protectHash: 'x' });
  writePageChanges(map, sharedPage(map)!, { size: 'A4', orientation: 'landscape', header: 'mới' } as any);
  assert.equal('protectHash' in sharedPage(map)!, false);
});

test('slides added by two people at the same place both stay where they were put', () => {
  assert.deepEqual(JSON.parse(mergeText('order', '["a","b","c"]', '["a","x","b","c"]', '["a","b","y","c"]')), ['a', 'x', 'b', 'y', 'c']);
  assert.deepEqual(JSON.parse(mergeText('order', '["a","b","c"]', '["c","a","b"]', '["a","b","y","c"]')), ['c', 'a', 'b', 'y']);
  assert.deepEqual(JSON.parse(mergeText('order', '["a","b","c"]', '["a","c"]', '["a","b","c","y"]')), ['a', 'c', 'y']);
  const pick = random(5);
  for (let run = 0; run < 2000; run += 1) {
    const base = ['a', 'b', 'c', 'd', 'e'];
    const change = (name: string) => {
      const list = [...base];
      for (let step = 0; step < 3; step += 1) {
        const at = pick(list.length + 1);
        const kind = pick(3);
        if (kind === 0) list.splice(at, 0, `${name}${step}`);
        if (kind === 1 && list.length > 1) list.splice(at, 1);
        if (kind === 2 && list.length) list.splice(at, 0, ...list.splice(pick(list.length), 1));
      }
      return list;
    };
    const [mine, theirs] = [change('m'), change('t')];
    const merged: string[] = JSON.parse(mergeText('order', JSON.stringify(base), JSON.stringify(mine), JSON.stringify(theirs)));
    const wanted = new Set([...mine, ...theirs].filter((id) => !base.includes(id) || (mine.includes(id) && theirs.includes(id))));
    assert.deepEqual([...merged].sort(), [...wanted].sort(), JSON.stringify({ mine, theirs, merged }));
  }
});

const workbook = () => ({ id: 'w', name: 'w', styles: {}, sheetOrder: ['a', 'b'], sheets: Object.fromEntries(['a', 'b'].map((id) => [id, { id, name: id, rowCount: 50, columnCount: 9, cellData: { 0: { 0: { v: id } } }, rowData: {}, columnData: {}, mergeData: [] }])) }) as any;
const deck = () => ({ kind: 'slide', comments: [], presentation: { aspectRatio: '16:9', themeId: 'default', slides: ['s1', 's2'].map((id) => ({ id, layout: 'blank', background: { type: 'solid', value: '#fff' }, notes: '', transition: { type: 'none' }, elements: [{ id: `${id}e`, type: 'text', x: 0, y: 0, width: 9, height: 9, text: 'x' }] })) } }) as any;

async function join(room: Room, names: string[], seed: (peer: Peer) => void) {
  const peers: Peer[] = [];
  for (const name of names) {
    const peer = new Peer(room, name);
    peer.live.start();
    const opened = await peer.live.open();
    assert.equal(opened, peers.length ? 'loaded' : 'seed');
    if (!peers.length) { seed(peer); await peer.live.save(true); }
    peer.link(...peers);
    peers.push(peer);
  }
  await room.settle();
  return peers;
}

test('three people editing a workbook, one of them offline for a while, keep every cell and sheet', async () => {
  for (const seed of [5, 17]) {
    const room = new Room(seed, { shuffle: true, repeat: true });
    const pick = random(seed * 7);
    const peers = await join(room, ['a', 'b', 'c'], (peer) => { seedStructured(peer.live, { kind: 'sheet', comments: [], workbook: workbook() } as any); });
    const map = (peer: Peer) => peer.live.ydoc.getMap(SHEET_MAP) as Y.Map<unknown>;
    peers.forEach((peer) => keepConcurrentWrites(map(peer), mergeSheetText));
    const wanted = new Map<string, string>();
    for (let step = 0; step < 80; step += 1) {
      const who = pick(3);
      const book = unflattenWorkbook(readFlat(map(peers[who])))!.workbook as any;
      const base = flattenWorkbook(book, { comments: [] } as any);
      if (step % 16 === 5) {
        const id = `n${step}`;
        book.sheets[id] = { ...workbook().sheets.a, id, name: id, cellData: {} };
        book.sheetOrder.splice(1, 0, id);
        wanted.set(id, id);
      } else {
        (book.sheets.a.cellData[step] ??= {})[who] = { v: `v${step}` };
        wanted.set(`c:a:${step}:${who}`, `v${step}`);
      }
      writeLocalChanges(map(peers[who]), base, flattenWorkbook(book, { comments: [] } as any), 'local', { merge: mergeSheetText });
      if (step === 25) peers[1].offline();
      if (step === 55) peers[1].online(peers[0], peers[2]);
      if (pick(5) === 0) await room.settle();
    }
    await room.settle();
    const states = peers.map((peer) => JSON.stringify([...readFlat(map(peer))].sort()));
    assert.equal(states[1], states[0]);
    assert.equal(states[2], states[0]);
    const final = unflattenWorkbook(readFlat(map(peers[0])))!.workbook as any;
    assert.equal(final.sheetOrder[0], 'a');
    assert.equal(final.sheetOrder.at(-1), 'b', JSON.stringify(final.sheetOrder));
    for (const [key, value] of wanted) {
      if (!key.startsWith('c:')) { assert.ok(final.sheets[key]); continue; }
      const [, , row, column] = key.split(':');
      assert.equal(final.sheets.a.cellData[row][column].v, value);
    }
    await closeAll(...peers);
  }
});

test('three people editing slides, one of them offline for a while, keep every slide, box and comment', async () => {
  for (const seed of [7, 23]) {
    const room = new Room(seed, { shuffle: true, repeat: true });
    const pick = random(seed * 13);
    const peers = await join(room, ['a', 'b', 'c'], (peer) => { seedStructured(peer.live, deck()); });
    peers.forEach((peer) => [SLIDE_MAP, SLIDE_COMMENT_MAP].forEach((name) => keepConcurrentWrites(peer.live.ydoc.getMap(name))));
    const wanted: string[] = [];
    for (let step = 0; step < 70; step += 1) {
      const { ydoc } = peers[pick(3)].live;
      const shared = readSlides(ydoc);
      const content = unflattenPresentation(shared) as any;
      const base = sharedBase(flattenPresentation(content), shared);
      const { slides } = content.presentation;
      const id = `k${step}`;
      const kind = pick(3);
      if (kind === 0) slides.splice(1, 0, { ...deck().presentation.slides[0], id, elements: [] });
      if (kind === 1) slides[0].elements.push({ id, type: 'text', x: step, y: 0, width: 9, height: 9, text: id });
      if (kind === 2) slides.at(-1).comments = [...(slides.at(-1).comments ?? []), { id, author: 'a', text: id, createdAt: step }];
      wanted.push(`"${id}"`);
      writeSlides(ydoc, base, flattenPresentation(content), 'local');
      if (step === 20) peers[2].offline();
      if (step === 50) peers[2].online(peers[0], peers[1]);
      if (pick(5) === 0) await room.settle();
    }
    await room.settle();
    const finals = peers.map((peer) => JSON.stringify(unflattenPresentation(readSlides(peer.live.ydoc))));
    assert.equal(finals[1], finals[0]);
    assert.equal(finals[2], finals[0]);
    for (const id of wanted) assert.ok(finals[0].includes(`"id":${id}`), id);
    const order = JSON.parse(finals[0]).presentation.slides.map((slide: any) => slide.id);
    assert.equal(order[0], 's1');
    assert.equal(order.at(-1), 's2');
    await closeAll(...peers);
  }
});

test('replacing the document while someone edits keeps their work aside and out of the new one', async () => {
  const room = new Room(2);
  const [owner, guest] = await join(room, ['a', 'b'], (peer) => { seedDocument(peer.live.ydoc, letters('bản cũ'), page, []); });
  owner.offline();
  guest.offline();
  guest.db.online = true;
  const editor = new Editing(guest.live.ydoc);
  const closing = guest.live.destroy(true);
  editor.type('muộn ', () => 0);
  await closing;
  assert.ok(guest.kept.update);
  const copy = new Y.Doc();
  Y.applyUpdate(copy, guest.kept.update!);
  assert.match(copy.getXmlFragment('default').toString(), /muộn bản cũ/);
  for (const name of ['head', 'lock']) room.server.delete(`teams/t/items/i/live/${name}`);
  const next = new Peer(room, 'n', { epoch: 5 });
  next.live.start();
  assert.equal(await next.live.open(), 'seed');
  seedDocument(next.live.ydoc, letters('bản mới'), page, []);
  await next.live.save(true);
  const later = new Peer(room, 'm', { epoch: 5 });
  assert.equal(await later.live.open(), 'loaded');
  assert.deepEqual(new Editing(later.live.ydoc).lines, ['bản mới']);
  await closeAll(next, later);
  owner.db.online = true;
  await closeAll(owner);
});

test('closing a tab saves an edit written during the same close, and the caret leaves at once', async () => {
  const room = new Room(4);
  const [one, two] = await join(room, ['a', 'b'], (peer) => { seedStructured(peer.live, { kind: 'sheet', comments: [], workbook: workbook() } as any); });
  one.live.awareness.setLocalStateField('user', { name: 'a' });
  await room.settle();
  const seen = () => [...two.live.awareness.getStates().values()].filter((state: any) => state.user?.name === 'a').length;
  assert.equal(seen(), 1);
  const closing = one.live.destroy();
  one.live.ydoc.getMap(SHEET_MAP).set('c:a:9:9', '{"v":"cuối"}');
  await closing;
  await room.settle();
  assert.equal(seen(), 0);
  const later = new Peer(room, 'c');
  assert.equal(await later.live.open(), 'loaded');
  assert.equal(later.live.ydoc.getMap(SHEET_MAP).get('c:a:9:9'), '{"v":"cuối"}');
  await closeAll(two, later);
});

test('nothing reaches a document after it is closed', async () => {
  const room = new Room(6);
  const [one, two] = await join(room, ['a', 'b'], (peer) => { seedDocument(peer.live.ydoc, letters('x'), page, []); });
  await two.live.destroy();
  const saved = two.live.ydoc.getXmlFragment('default').toString();
  const revision = room.server.get('teams/t/items/i/live/head').revision;
  new Editing(one.live.ydoc).type('sau  ', () => 0);
  await room.settle();
  assert.equal(two.live.ydoc.getXmlFragment('default').toString(), saved);
  await two.live.save(true);
  assert.equal(room.server.get('teams/t/items/i/live/head').revision, revision);
  await closeAll(one);
});

test('losing write permission mid-session keeps the unsaved text and reports the change once', async () => {
  const room = new Room(8);
  const [one, two] = await join(room, ['a', 'b'], (peer) => { seedDocument(peer.live.ydoc, letters('x'), page, []); });
  two.db.denied = true;
  two.offline();
  new Editing(two.live.ydoc).type('giữ  ', () => 0);
  await two.live.save(true);
  assert.equal(two.live.saveState(), 'error');
  await two.live.destroy();
  const copy = new Y.Doc();
  Y.applyUpdate(copy, two.kept.update!);
  assert.match(copy.getXmlFragment('default').toString(), /giữ {2}x/);
  await closeAll(one);
  const { roleWatcher } = await import('../src/lib/live/roleWatcher.ts');
  const membership = (role: string) => [{ team: { id: 't' }, role }] as any;
  const change = roleWatcher('t', 'editor' as any);
  assert.deepEqual([change([]), change(membership('editor')), change(membership('viewer')), change(membership('viewer'))], [false, false, true, false]);
  const removed = roleWatcher('t', 'editor' as any);
  assert.deepEqual([removed(membership('editor')), removed([])], [false, true]);
});

test('an edit that lost a race is merged back even when updates from different people arrive apart', () => {
  for (let seed = 1; seed < 400; seed += 1) {
    const pick = random(seed);
    const queue: { to: number; from: number; update: Uint8Array }[] = [];
    const docs = [1, 2, 3].map((id) => { const ydoc = new Y.Doc(); ydoc.clientID = id; return ydoc; });
    const maps = docs.map((ydoc) => ydoc.getMap('m') as Y.Map<unknown>);
    maps[0].set('order', '["a","b"]');
    docs.slice(1).forEach((ydoc) => Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(docs[0])));
    docs.forEach((ydoc, from) => {
      keepConcurrentWrites(maps[from]);
      ydoc.on('update', (update: Uint8Array, origin: unknown) => { if (origin !== 'net') docs.forEach((_doc, to) => { if (to !== from) queue.push({ to, from, update }); }); });
    });
    const deliver = () => {
      const chosen = queue[pick(queue.length)];
      const [{ to, update }] = queue.splice(queue.findIndex((entry) => entry.to === chosen.to && entry.from === chosen.from), 1);
      Y.applyUpdate(docs[to], update, 'net');
    };
    for (let step = 0; step < 12; step += 1) {
      const who = pick(3);
      while (!maps[who].get('order') && queue.length) deliver();
      const base = readFlat(maps[who]);
      const order = JSON.parse(base.get('order')!);
      order.splice(1, 0, `k${step}`);
      writeLocalChanges(maps[who], base, new Map([['order', JSON.stringify(order)]]), 'local');
      for (let count = pick(4); count > 0 && queue.length; count -= 1) deliver();
    }
    while (queue.length) deliver();
    const finals = maps.map((map) => map.get('order') as string);
    assert.equal(new Set(finals).size, 1, `seed ${seed}`);
    assert.equal(JSON.parse(finals[0]).length, 14, `seed ${seed}: ${finals[0]}`);
  }
});

test('protecting as view only from the File menu does not keep an older, looser protection mode', async () => {
  const { toggleProtection } = await import('../src/editors/doc/actions.ts');
  let current: any = { protectMode: 'tracked' };
  const ctx = () => ({ page: current, setPage: (patch: any) => { current = { ...current, ...patch }; }, setView: () => undefined, ui: { ask: async () => ({ password: 'a', confirm: 'a' }), toast: () => undefined } }) as any;
  await toggleProtection(ctx());
  assert.ok(current.protectHash);
  assert.equal(current.protectMode, 'readonly');
  await toggleProtection(ctx());
  assert.deepEqual([current.protectHash, current.protectMode], [undefined, undefined]);
});

test('combining a file as tracked changes gives either text back when every change is accepted or rejected, singly or all at once', async () => {
  const { getSchema } = await import('@tiptap/core');
  const { default: StarterKit } = await import('@tiptap/starter-kit');
  const { collectChanges, DeletionMark, FormatChangeMark, InsertionMark, TrackChanges } = await import('../src/editors/doc/trackChanges.ts');
  const { combineAsTrackedChanges } = await import('../src/editors/doc/reviewCombine.ts');
  const { changesAt } = await import('../src/editors/doc/reviewActions.ts');
  const schema = getSchema([StarterKit, InsertionMark, DeletionMark, FormatChangeMark, TrackChanges]);
  const words = ['một', 'hai', 'ba', 'bốn', 'năm', 'sáu.', 'bảy,'];
  const run = (state: any, name: string, ...args: unknown[]) => {
    const commands = (TrackChanges.config.addCommands as any).call({ storage: { enabled: true } });
    let result = state;
    commands[name](...args)({ state, tr: state.tr, dispatch: (tr: any) => { result = state.apply(tr); } });
    result.doc.check();
    return result;
  };
  const shown = (state: any) => { const lines: string[] = []; state.doc.forEach((node: any) => { lines.push(node.textContent.replace(/\s+/g, ' ').trim()); }); return lines.filter(Boolean); };
  const pick = random(9);
  const line = () => Array.from({ length: 1 + pick(5) }, () => words[pick(words.length)]).join(' ');
  for (let round = 0; round < 600; round += 1) {
    const mine = Array.from({ length: 1 + pick(4) }, line);
    const other = mine.flatMap((value) => [[], [value, line()], [value.split(' ').map((word) => (pick(3) ? word : words[pick(words.length)])).join(' ')], [value]][pick(4)]);
    if (!other.length) other.push(line());
    let state: any = EditorState.create({ doc: schema.nodeFromJSON({ type: 'doc', content: mine.map((value) => ({ type: 'paragraph', content: [{ type: 'text', text: value }] })) }) });
    combineAsTrackedChanges({ schema, get state() { return state; }, view: { dispatch: (tr: any) => { state = state.apply(tr); } } } as any, other.join('\n'), 'B');
    assert.deepEqual(shown(run(state, 'acceptAllChanges')), other);
    assert.deepEqual(shown(run(state, 'rejectAllChanges')), mine);
    for (const accept of [true, false]) {
      let step = state;
      for (let list = collectChanges(step.doc); list.length; list = collectChanges(step.doc)) step = run(step, 'resolveChanges', changesAt(list, list[pick(list.length)]).map(({ from, to }: any) => ({ from, to })), accept);
      assert.deepEqual(shown(step), accept ? other : mine);
    }
  }
});
