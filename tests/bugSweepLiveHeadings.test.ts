import assert from 'node:assert/strict';
import test from 'node:test';
import { Schema } from 'prosemirror-model';
import { EditorState } from 'prosemirror-state';
import { redo, undo, ySyncPlugin, yUndoPlugin, yUndoPluginKey } from '@tiptap/y-tiptap';
import * as Y from 'yjs';

const { HeadingNumbers } = await import('../src/editors/doc/headingNumbering.ts');

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'text*' },
    heading: { group: 'block', content: 'text*', defining: true, attrs: { level: { default: 1 }, numberLabel: { default: null }, numberSlot: { default: null } } },
    text: {},
  },
});

const pause = (time: number) => new Promise((done) => { setTimeout(done, time); });
const heading = (text: string, level: number, numberLabel: string | null = null) => ({ type: 'heading', attrs: { level, numberLabel }, content: [{ type: 'text', text }] });
const paragraph = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const labelsOf = (doc: any): string[] => doc.content.filter((node: any) => node.type === 'heading').map((node: any) => `${node.attrs.numberLabel ?? '-'} ${node.content?.[0].text ?? ''}`);

class Client {
  readonly ydoc = new Y.Doc();
  readonly peers = new Set<Client>();
  editable = true;
  composing = false;
  settled = 0;
  sent = 0;
  state: EditorState;
  private readonly views: any[] = [];

  constructor(id: number, room: Client[], editable = true) {
    this.ydoc.clientID = id;
    this.editable = editable;
    const awareness = { getStates: () => new Map(room.map((client) => [client.ydoc.clientID, {}])) };
    const numbers = (HeadingNumbers.config.addProseMirrorPlugins as any).call({ options: { live: { ydoc: this.ydoc, awareness } } });
    this.state = EditorState.create({ schema, plugins: [...numbers, ySyncPlugin(this.ydoc.getXmlFragment('default')), yUndoPlugin()] });
    this.undoManager.captureTimeout = 0;
    for (const plugin of this.state.plugins) if (plugin.spec.view) this.views.push(plugin.spec.view(this as any));
    this.ydoc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === 'network') return;
      this.sent += 1;
      for (const peer of this.peers) Y.applyUpdate(peer.ydoc, update, 'network');
    });
    room.push(this);
  }

  get undoManager(): Y.UndoManager {
    return yUndoPluginKey.getState(this.state).undoManager;
  }

  hasFocus() {
    return false;
  }

  dispatch(transaction: any) {
    const before = this.state;
    if (transaction.getMeta('headingNumbers$')) this.settled += 1;
    this.state = this.state.apply(transaction);
    for (const view of this.views) view.update?.(this, before);
  }

  connect(...others: Client[]) {
    for (const other of others) {
      this.peers.add(other);
      other.peers.add(this);
      Y.applyUpdate(other.ydoc, Y.encodeStateAsUpdate(this.ydoc, Y.encodeStateVector(other.ydoc)), 'network');
      Y.applyUpdate(this.ydoc, Y.encodeStateAsUpdate(other.ydoc, Y.encodeStateVector(this.ydoc)), 'network');
    }
  }

  leave() {
    for (const peer of this.peers) peer.peers.delete(this);
    this.peers.clear();
  }

  find(text: string) {
    let found = -1;
    this.state.doc.forEach((node, offset) => { if (node.textContent === text) found = offset; });
    return found;
  }

  load(...nodes: any[]) {
    this.dispatch(this.state.tr.replaceWith(0, this.state.doc.content.size, nodes.map((node) => schema.nodeFromJSON(node))));
  }

  insert(before: string, ...nodes: any[]) {
    const at = before ? this.find(before) : this.state.doc.content.size;
    this.dispatch(this.state.tr.insert(at, nodes.map((node) => schema.nodeFromJSON(node))));
  }

  relevel(text: string, level: number) {
    const at = this.find(text);
    this.dispatch(this.state.tr.setNodeMarkup(at, undefined, { ...this.state.doc.nodeAt(at)!.attrs, level }));
  }

  remove(text: string) {
    const at = this.find(text);
    this.dispatch(this.state.tr.delete(at, at + this.state.doc.nodeAt(at)!.nodeSize));
  }

  undo = () => undo(this.state);
  redo = () => redo(this.state);

  get labels() {
    return labelsOf(this.state.doc.toJSON());
  }

  close() {
    for (const view of this.views) view.destroy?.();
    this.ydoc.destroy();
  }
}

const SAMPLE = [heading('a', 1, 'Chương I.'), heading('b', 2, '1.1.'), heading('c', 2, '1.2.'), paragraph('text'), heading('d', 1, 'Chương II.'), heading('e', 2, '2.1.')];

async function quiet(clients: Client[]) {
  let sent = -1;
  let still = 0;
  for (let round = 0; round < 60 && still < 4; round += 1) {
    const total = clients.reduce((sum, client) => sum + client.sent, 0);
    still = total === sent ? still + 1 : 0;
    sent = total;
    await pause(130);
  }
  assert.ok(still >= 4, 'clients keep writing');
}

async function room(t: any, count: number, nodes: any[] = SAMPLE) {
  const clients: Client[] = [];
  for (let id = 1; id <= count; id += 1) new Client(id, clients);
  t.after(() => clients.forEach((client) => client.close()));
  clients[0].load(...nodes);
  await pause(5);
  clients.forEach((client, index) => client.connect(...clients.slice(index + 1)));
  await quiet(clients);
  clients.forEach((client) => {
    client.sent = 0;
    client.undoManager.clear();
  });
  return clients;
}

function agreed(clients: Client[], expected: string[]) {
  for (const client of clients) assert.deepEqual(client.labels, expected);
  for (const client of clients) assert.ok(client.state.doc.eq(clients[0].state.doc));
}

const written = (clients: Client[]) => clients.reduce((sum, client) => sum + client.sent, 0);

test('one live client numbers headings at once and undo and redo restore the numbers', async (t) => {
  const [client] = await room(t, 1);
  client.insert('d', heading('new', 1));
  await pause(1);
  const added = ['Chương I. a', '1.1. b', '1.2. c', 'Chương II. new', 'Chương III. d', '3.1. e'];
  assert.deepEqual(client.labels, added);
  client.undo();
  await pause(1);
  assert.deepEqual(client.labels, labelsOf({ content: SAMPLE }));
  client.redo();
  await pause(1);
  assert.deepEqual(client.labels, added);
});

test('headings inserted, deleted and promoted at the same moment get the same numbers everywhere', async (t) => {
  const clients = await room(t, 3);
  const [one, two, three] = clients;
  clients.forEach((client) => client.leave());
  one.insert('d', heading('new', 1));
  two.remove('b');
  three.relevel('e', 1);
  await pause(1);
  one.connect(two, three);
  two.connect(three);
  await quiet(clients);
  agreed(clients, ['Chương I. a', '1.1. c', 'Chương II. new', 'Chương III. d', 'Chương IV. e']);
  assert.ok(written(clients) <= 12, `${written(clients)} updates`);
});

test('two clients adding a heading at the same place never repeat a number', async (t) => {
  const clients = await room(t, 2);
  clients.forEach((client) => client.leave());
  clients[0].insert('d', heading('x', 1));
  clients[1].insert('d', heading('y', 1));
  await pause(1);
  clients[0].connect(clients[1]);
  await quiet(clients);
  assert.deepEqual(clients[0].labels.map((line) => line.slice(0, -2)), ['Chương I.', '1.1.', '1.2.', 'Chương II.', 'Chương III.', 'Chương IV.', '4.1.']);
  agreed(clients, clients[0].labels);
});

test('undo after a remote change takes back only the own edit', async (t) => {
  const clients = await room(t, 2);
  const [one, two] = clients;
  one.insert('d', heading('mine', 1));
  await quiet(clients);
  two.insert('d', heading('theirs', 1));
  await quiet(clients);
  agreed(clients, ['Chương I. a', '1.1. b', '1.2. c', 'Chương II. mine', 'Chương III. theirs', 'Chương IV. d', '4.1. e']);
  assert.equal(one.undoManager.undoStack.length, 1);
  assert.equal(two.undoManager.undoStack.length, 1);
  one.undo();
  await quiet(clients);
  agreed(clients, ['Chương I. a', '1.1. b', '1.2. c', 'Chương II. theirs', 'Chương III. d', '3.1. e']);
  two.undo();
  await quiet(clients);
  agreed(clients, labelsOf({ content: SAMPLE }));
});

test('a restarted number stays with its place through a deletion, an undo and a merge', async (t) => {
  const clients = await room(t, 2, [heading('a', 1, '1.'), heading('b', 1, '2.'), heading('c', 1, '7.'), heading('d', 1, '8.'), heading('e', 1, '9.')]);
  const [one, two] = clients;
  one.remove('c');
  await quiet(clients);
  agreed(clients, ['1. a', '2. b', '7. d', '8. e']);
  two.insert('e', heading('f', 1));
  await quiet(clients);
  one.undo();
  await quiet(clients);
  agreed(clients, ['1. a', '2. b', '7. c', '8. d', '9. f', '10. e']);
});

test('typed and unnumbered headings stay as they are for every client', async (t) => {
  const clients = await room(t, 2, [heading('Mở đầu', 1), ...SAMPLE]);
  clients[0].insert('d', heading('Điều 7. Khác', 2));
  clients[1].remove('b');
  await quiet(clients);
  agreed(clients, ['- Mở đầu', 'Chương I. a', '1.1. c', '- Điều 7. Khác', 'Chương II. d', '2.1. e']);
});

test('a read-only client never writes', async (t) => {
  const clients: Client[] = [];
  const viewer = new Client(1, clients, false);
  const writer = new Client(2, clients);
  t.after(() => clients.forEach((client) => client.close()));
  writer.load(...SAMPLE);
  viewer.connect(writer);
  await quiet(clients);
  writer.insert('d', heading('new', 1));
  writer.remove('b');
  await quiet(clients);
  agreed(clients, ['Chương I. a', '1.1. c', 'Chương II. new', 'Chương III. d', '3.1. e']);
  assert.equal(viewer.sent, 0);
  assert.equal(viewer.settled, 0);
});

test('labels wait until a composition ends', async (t) => {
  const clients = await room(t, 2);
  clients[0].composing = true;
  clients[0].insert('d', heading('new', 1));
  clients[1].leave();
  await pause(400);
  assert.equal(clients[0].labels[3], '- new');
  clients[0].composing = false;
  await quiet([clients[0]]);
  assert.equal(clients[0].labels[3], 'Chương II. new');
});

test('random edits on three clients, some offline, settle on the numbers one editor would show', async (t) => {
  let seed = 11;
  const below = (limit: number) => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return Math.floor((seed / 2147483648) * limit);
  };
  const clients = await room(t, 3);
  let count = 0;
  for (let round = 0; round < 6; round += 1) {
    const away = clients[below(3)];
    away.leave();
    for (let edit = 0; edit < 6; edit += 1) {
      const client = clients[below(3)];
      const texts = client.labels.map((line) => line.split(' ').at(-1)!);
      const kind = below(5);
      if (kind < 2 || texts.length < 4) client.insert(texts[below(texts.length)] ?? '', heading(`n${count++}`, 1 + below(2)));
      else if (kind === 2) client.remove(texts[1 + below(texts.length - 1)]);
      else if (kind === 3) client.relevel(texts[1 + below(texts.length - 1)], 1 + below(2));
      else client.undo();
      if (below(2)) await pause(below(40));
    }
    away.connect(...clients.filter((client) => client !== away));
    await quiet(clients);
    let [chapter, part] = [0, 0];
    const roman = (value: number): string => [[10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']].reduce(([left, text]: any, [size, mark]: any) => [left % size, text + mark.repeat(Math.floor(left / size))], [value, ''])[1] as string;
    const expected: string[] = [];
    clients[0].state.doc.forEach((node) => {
      if (node.type.name !== 'heading') return;
      if (node.attrs.level === 1) [chapter, part] = [chapter + 1, 0];
      else [chapter, part] = [chapter || 1, part + 1];
      expected.push(`${node.attrs.level === 1 ? `Chương ${roman(chapter)}.` : `${chapter}.${part}.`} ${node.textContent}`);
    });
    agreed(clients, expected);
    assert.ok(written(clients) <= 80, `round ${round}: ${written(clients)} updates`);
    clients.forEach((client) => { client.sent = 0; });
  }
});
