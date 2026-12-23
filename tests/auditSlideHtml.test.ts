import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildStandaloneHtml } from '../src/lib/slideHtmlExport.ts';
import type { PresentationData } from '../src/lib/slideTypes.ts';

function runPlayer(aspectRatio: PresentationData['aspectRatio']) {
  const html = buildStandaloneHtml({ aspectRatio, themeId: 'office-classic', title: 'T', slides: [{ id: 's', layout: 'blank', background: { type: 'solid', value: '#fff' }, elements: [] }] });
  const script = /<script>([\s\S]*)<\/script>/.exec(html)![1];
  const data = /<script type="application\/json" id="deck-data">([\s\S]*?)<\/script>/.exec(html)![1];
  const style: Record<string, string> = {};
  const stage = { className: '', style: { setProperty: (key: string, value: string) => { style[key] = value; }, background: '' }, appendChild: () => undefined, innerHTML: '' };
  const node = { textContent: '', onclick: null };
  const document = { getElementById: (id: string) => (id === 'deck-data' ? { textContent: data } : id === 'stage' ? stage : node) };
  new Function('document', 'window', script)(document, {});
  return { style, stage };
}

test('standalone player sizes the stage and text unit from the real slide width of non 16:9 decks', () => {
  const square = runPlayer('1:1').style;
  assert.equal(square['aspect-ratio'], '1');
  assert.match(square.width, /^min\(90vw, 87\.75vh\)$/);
  assert.equal(square['--unit'], 'calc(min(90vw, 87.75vh) / 540)');
  const a4 = runPlayer('A4').style;
  assert.equal(a4['--unit'].endsWith('/ 764)'), true);
  assert.equal(runPlayer('4:3').stage.className, 'slide-stage is-4x3');
  assert.deepEqual(runPlayer('16:9').style, {});
});
