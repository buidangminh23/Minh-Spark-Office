import test from 'node:test';
import assert from 'node:assert/strict';
import { attachKeyboardInset, visibleHeight } from '../src/lib/keyboardInset';

test('the part of the frame above the on-screen keyboard is what stays visible', () => {
  assert.equal(visibleHeight(40, 596, 0, 300), 260);
  assert.equal(visibleHeight(40, 596, 25, 300), 285);
});

test('without a keyboard the whole frame is visible', () => {
  assert.equal(visibleHeight(40, 596, 0, 636), 596);
  assert.equal(visibleHeight(400, 200, 0, 300), 0);
});

test('a closed tab leaves no listener on the shell window that outlives it', (t) => {
  const resizeListeners = new Set<unknown>();
  const viewport = {
    offsetTop: 0, height: 600, scale: 1,
    addEventListener: (_type: string, listener: unknown) => resizeListeners.add(listener),
    removeEventListener: (_type: string, listener: unknown) => resizeListeners.delete(listener),
  };
  const frame = Object.assign(new EventTarget(), {
    top: { visualViewport: viewport }, frameElement: null, innerWidth: 800, innerHeight: 600,
    setTimeout, clearTimeout,
  });
  const frameDocument = Object.assign(new EventTarget(), { activeElement: null });
  const scope = globalThis as Record<string, unknown>;
  const previous = { window: scope.window, document: scope.document };
  Object.assign(scope, { window: frame, document: frameDocument });
  t.after(() => { Object.assign(scope, previous); });

  const detach = attachKeyboardInset({} as HTMLElement, () => false, () => {});
  assert.equal(resizeListeners.size, 1);
  frame.dispatchEvent(new Event('pagehide'));
  assert.equal(resizeListeners.size, 0);
  frame.dispatchEvent(new Event('pageshow'));
  assert.equal(resizeListeners.size, 1);
  detach();
  frame.dispatchEvent(new Event('pageshow'));
  assert.equal(resizeListeners.size, 0);
});
