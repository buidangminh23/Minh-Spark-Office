import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createEditHistory } from '../src/lib/editHistory';
import { isTextEntry, undoShortcut } from '../src/lib/undoShortcut';
import { wrappedFocusTarget } from '../src/components/useDialogKeys';
import { fitImageZoom, lowestZoom } from '../src/editors/image/viewMath';
import { cropRect } from '../src/editors/image/cropMath';
import { dataUrlBytes, imageNameForType, imageTypeLabel } from '../src/editors/image/imageName';

type State = { step: number; url: string };
const picture = (step: number, size: number): State => ({ step, url: String.fromCharCode(97 + step).repeat(size) });

test('history steps back and forward and forgets redo after a new edit', () => {
  const history = createEditHistory<number>();
  history.record(0, 1);
  history.record(1, 2);
  assert.equal(history.undo(2), 1);
  assert.equal(history.undo(1), 0);
  assert.equal(history.undo(0), null);
  assert.equal(history.redo(0), 1);
  history.record(1, 5);
  assert.equal(history.canRedo(), false);
  assert.equal(history.undo(5), 1);
});

test('history drops the oldest large pictures but always keeps the last step', () => {
  const history = createEditHistory<State>({ maxBytes: 250, payloads: (state) => [state.url] });
  const states = [0, 1, 2, 3, 4].map((step) => picture(step, 100));
  for (let i = 1; i < states.length; i += 1) history.record(states[i - 1], states[i]);
  assert.equal(history.undo(states[4])!.step, 3);
  assert.equal(history.undo(states[3])!.step, 2);
  assert.equal(history.canUndo(), false);
  const huge = createEditHistory<State>({ maxBytes: 10, payloads: (state) => [state.url] });
  huge.record(states[0], states[1]);
  assert.equal(huge.undo(states[1])!.step, 0);
  assert.equal(huge.redo(states[0])!.step, 1);
});

test('steps that share one large picture cost it once', () => {
  const history = createEditHistory<State>({ maxBytes: 10, payloads: (state) => [state.url] });
  const { url } = picture(0, 5000);
  for (let step = 0; step < 20; step += 1) history.record({ step, url }, { step: step + 1, url });
  let step = 20;
  while (history.canUndo()) step = history.undo({ step, url })!.step;
  assert.equal(step, 0);
});

test('undo shortcuts and text fields are told apart', () => {
  const keys = { ctrlKey: true, metaKey: false, shiftKey: false, altKey: false };
  assert.equal(undoShortcut({ ...keys, key: 'z' }), 'undo');
  assert.equal(undoShortcut({ ...keys, key: 'Z', shiftKey: true }), 'redo');
  assert.equal(undoShortcut({ ...keys, key: 'y' }), 'redo');
  assert.equal(undoShortcut({ ...keys, key: 'z', ctrlKey: false }), null);
  assert.equal(undoShortcut({ ...keys, key: 'z', altKey: true }), null);
  assert.equal(isTextEntry({ tagName: 'INPUT', type: 'text' } as unknown as EventTarget), true);
  assert.equal(isTextEntry({ tagName: 'INPUT', type: 'range' } as unknown as EventTarget), false);
  assert.equal(isTextEntry({ tagName: 'TEXTAREA' } as unknown as EventTarget), true);
  assert.equal(isTextEntry(null), false);
});

test('Tab wraps inside a dialog', () => {
  assert.equal(wrappedFocusTarget(['a', 'b', 'c'], 'c', 'frame', false), 'a');
  assert.equal(wrappedFocusTarget(['a', 'b', 'c'], 'a', 'frame', true), 'c');
  assert.equal(wrappedFocusTarget(['a', 'b', 'c'], 'frame', 'frame', true), 'c');
  assert.equal(wrappedFocusTarget(['a', 'b', 'c'], 'b', 'frame', false), null);
});

test('fit to window follows rotation and lets a panorama shrink below ten percent', () => {
  const stage = { width: 1440, height: 700 };
  assert.equal(fitImageZoom(stage, { width: 800, height: 600 }, 0), 100);
  assert.equal(fitImageZoom(stage, { width: 3000, height: 800 }, 0), 45);
  assert.equal(fitImageZoom(stage, { width: 3000, height: 800 }, 90), 21);
  const zoom = fitImageZoom(stage, { width: 16000, height: 400 }, 0);
  assert.equal(zoom, 8.5);
  assert.ok(16000 * (zoom / 100) <= stage.width);
  assert.equal(lowestZoom(zoom), 8.5);
  assert.equal(lowestZoom(60), 10);
});

test('a crop lands on whole pixels inside the picture', () => {
  assert.deepEqual(cropRect(900, 600, { top: 0, right: 16.67, bottom: 0, left: 16.67 }), { x: 150, y: 0, width: 600, height: 600 });
  assert.deepEqual(cropRect(1, 1, { top: 45, right: 45, bottom: 45, left: 45 }), { x: 0, y: 0, width: 1, height: 1 });
});

test('image names, labels and sizes follow the stored type', () => {
  assert.equal(imageNameForType('a.b.gif', 'image/png'), 'a.b.png');
  assert.equal(imageNameForType('a.JPEG', 'image/jpeg'), 'a.JPEG');
  assert.equal(imageNameForType('Ảnh chụp', 'image/png'), 'Ảnh chụp');
  assert.equal(imageTypeLabel('Ảnh chụp', 'image/jpeg'), 'JPG');
  assert.equal(imageTypeLabel('photo.jpg', 'image/png'), 'PNG');
  assert.equal(imageTypeLabel('photo.heic', 'image/png'), 'HEIC');
  assert.equal(dataUrlBytes(`data:image/png;base64,${Buffer.from('12345').toString('base64')}`, 0), 5);
  assert.equal(dataUrlBytes('blob:abc', 77), 77);
});
