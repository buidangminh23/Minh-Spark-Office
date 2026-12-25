import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as Y from 'yjs';
import { createLiveRecovery, liveRecoveryKey, rescueReplacedCopies } from '../src/lib/live/liveRecovery.ts';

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

  assert.equal(await createLiveRecovery('team-a', 'item-1', 2).read(), null);
  await assert.rejects(rescueReplacedCopies('team-a', 'item-1', 2, async () => { throw new Error('đầy bộ nhớ'); }));
  assert.ok(await first.read());
  const rescued: Uint8Array[] = [];
  assert.equal(await rescueReplacedCopies('team-a', 'item-1', 2, async (update) => { rescued.push(update); }), 1);
  assert.deepEqual(rescued, [kept]);
  assert.equal(await first.read(), null);
  await first.write(kept);
  await first.clear();
  assert.equal(await first.read(), null);
});

test('a kept document copy turns back into content with its text, page and comments', async () => {
  const { contentFromLive } = await import('../src/lib/live/liveContent.ts');
  const { prosemirrorJSONToYDoc } = await import('@tiptap/y-tiptap');
  const { Schema } = await import('@tiptap/pm/model');
  const schema = new Schema({ nodes: { doc: { content: 'paragraph+' }, paragraph: { content: 'text*' }, text: {} }, marks: { bold: {} } });
  const json = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'chưa ' }, { type: 'text', text: 'lưu', marks: [{ type: 'bold' }] }] }] };
  const ydoc = prosemirrorJSONToYDoc(schema, json, 'default');
  ydoc.getMap('docMeta').set('page', { orientation: 'landscape' });
  ydoc.getMap('docMeta').set('comments', [{ id: 'c1' }]);
  const base = { kind: 'doc', json: { type: 'doc' }, page: { size: 'A4', orientation: 'portrait' } } as never;
  const content = contentFromLive(ydoc, base) as unknown as { json: { content: { content: { text: string; marks?: { type: string }[] }[] }[] }; page: object; comments: object[] };
  assert.deepEqual(content.json.content[0].content.map(({ text, marks }) => [text, marks?.[0]?.type]), [['chưa ', undefined], ['lưu', 'bold']]);
  assert.deepEqual(content.page, { size: 'A4', orientation: 'landscape' });
  assert.equal(content.comments.length, 1);
  assert.equal(contentFromLive(new Y.Doc(), base), null);
});
