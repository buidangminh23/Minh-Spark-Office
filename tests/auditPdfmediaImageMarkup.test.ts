import { test } from 'node:test';
import assert from 'node:assert/strict';
import { drawMarkupText, strokeMarkupPath } from '../src/editors/image/markupMath.ts';

function fakeContext() {
  const calls: { op: string; alpha: number }[] = [];
  const ctx = {
    globalAlpha: 1, fillStyle: '', font: '',
    beginPath() { calls.push({ op: 'beginPath', alpha: this.globalAlpha }); },
    moveTo() { calls.push({ op: 'moveTo', alpha: this.globalAlpha }); },
    lineTo() { calls.push({ op: 'lineTo', alpha: this.globalAlpha }); },
    stroke() { calls.push({ op: 'stroke', alpha: this.globalAlpha }); },
    fillText() { calls.push({ op: 'fillText', alpha: this.globalAlpha }); },
  };
  return { ctx, calls };
}

test('text markup drawn after the highlighter is fully opaque', () => {
  const { ctx, calls } = fakeContext();
  ctx.globalAlpha = 0.35;
  drawMarkupText(ctx, 'Xin chào', { x: 10, y: 20 }, '#ef4444', 4);
  assert.equal(calls.find((call) => call.op === 'fillText')?.alpha, 1);
  assert.equal(ctx.fillStyle, '#ef4444');
  assert.equal(ctx.font, 'bold 16px sans-serif');
});

test('a freehand stroke is painted once as one path so highlighter alpha does not pile up', () => {
  const { ctx, calls } = fakeContext();
  strokeMarkupPath(ctx, [{ x: 0, y: 0 }, { x: 5, y: 5 }, { x: 9, y: 2 }, { x: 14, y: 8 }]);
  assert.equal(calls.filter((call) => call.op === 'stroke').length, 1);
  assert.equal(calls.filter((call) => call.op === 'lineTo').length, 3);
  const none = fakeContext();
  strokeMarkupPath(none.ctx, [{ x: 1, y: 1 }]);
  assert.equal(none.calls.length, 0);
});
