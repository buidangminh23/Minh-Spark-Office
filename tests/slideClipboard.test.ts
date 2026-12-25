import 'fake-indexeddb/auto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { copiedObjects, copiedObjectsId, putCopiedObjects } from '../src/editors/slide/slideClipboard.ts';
import type { SlideElement } from '../src/lib/slideTypes.ts';

const clipboard = () => {
  const values = new Map<string, string>();
  return { setData: (type: string, value: string) => { values.set(type, value); }, getData: (type: string) => values.get(type) ?? '' } as unknown as DataTransfer;
};
const shape = (id: string, text?: string) => ({ id, type: 'shape', x: 1, y: 2, width: 3, height: 4, text }) as SlideElement;

test('copied slide objects travel with the clipboard, also to another presentation window', async () => {
  const data = clipboard();
  const elements = [shape('a', 'một'), shape('b')];
  putCopiedObjects(data, elements);
  elements[0].text = 'sửa sau khi sao chép';
  const id = copiedObjectsId(data)!;
  assert.equal(data.getData('text/plain'), 'một');
  assert.deepEqual((await copiedObjects(id))?.map((element) => element.text), ['một', undefined]);
  await new Promise((resolve) => setTimeout(resolve, 50));
  const otherWindow = await import(`../src/editors/slide/slideClipboard.ts?other`) as { copiedObjects: typeof copiedObjects };
  assert.deepEqual((await otherWindow.copiedObjects(id))?.map((element) => element.id), ['a', 'b']);
  assert.equal(await otherWindow.copiedObjects('khác'), null);
  assert.equal(copiedObjectsId(clipboard()), null);
});
