import assert from 'node:assert/strict';
import test from 'node:test';
import { Schema } from 'prosemirror-model';
import { EditorState, NodeSelection, TextSelection } from 'prosemirror-state';

class FakeElement {
  style = { float: 'none', position: 'static' };
  offsetWidth = 10;
  constructor(init: Partial<FakeElement> = {}) { Object.assign(this, init); }
  getBoundingClientRect() { return { left: 100, width: 20 }; }
}
Object.assign(globalThis, { HTMLElement: FakeElement, getComputedStyle: (element: FakeElement) => element.style });

const { AtomCaret } = await import('../src/editors/doc/atomCaret.ts');

const INLINE = ['footnote', 'equation', 'docField', 'citation', 'crossRef', 'bookmark', 'mergeField', 'image', 'indexEntry'];
const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'inline*' },
    pageBreak: { group: 'block', atom: true },
    text: { group: 'inline' },
    ...Object.fromEntries(INLINE.map((name) => [name, { group: 'inline', inline: true, atom: true }])),
  },
});
const { props } = (AtomCaret.config.addProseMirrorPlugins as any).call({ options: {} })[0];
const p = (...content: any[]) => schema.nodes.paragraph.create(null, content.map((item) => (typeof item === 'string' ? schema.text(item) : item)));
const atom = (name: string) => schema.nodes[name].create();

function viewOf(blocks: any[], caret: number, element = new FakeElement()) {
  const view: any = { composing: false, focus() {}, nodeDOM: () => element, dispatch(tr: any) { view.state = view.state.apply(tr); } };
  const doc = schema.nodes.doc.create(null, blocks);
  view.state = EditorState.create({ doc, selection: TextSelection.create(doc, caret) });
  return view;
}
const press = (view: any, key: string, more = {}) => props.handleKeyDown(view, { key, shiftKey: false, metaKey: false, ...more });
const type = (view: any, text: string) => {
  const { from, to } = view.state.selection;
  if (!props.handleTextInput(view, from, to, text)) view.dispatch(view.state.tr.insertText(text, from, to));
};
const shown = (view: any) => { const out: string[] = []; view.state.doc.forEach((node: any) => { let line = node.isAtom ? '=' : ''; node.forEach((item: any) => { line += item.isText ? item.text : '@'; }); out.push(line); }); return out.join('|'); };

for (const name of INLINE) {
  test(`arrow keys step over ${name} and typing keeps it`, () => {
    const right = viewOf([p('hai', atom(name), ' sau')], 4);
    assert.equal(press(right, 'ArrowRight'), true);
    type(right, 'Z');
    assert.equal(shown(right), 'hai@Z sau');
    const left = viewOf([p('hai', atom(name), ' sau')], 5);
    assert.equal(press(left, 'ArrowLeft', { ctrlKey: true }), true);
    type(left, 'Z');
    assert.equal(shown(left), 'haiZ@ sau');
  });
}

test('marks that take no room are passed without using up the key press', () => {
  const view = viewOf([p('hai', atom('indexEntry'), ' sau')], 4, new FakeElement({ offsetWidth: 0 }));
  assert.equal(press(view, 'ArrowRight'), false);
  assert.equal(view.state.selection.from, 5);
});

test('shift with an arrow and plain text are left to the editor', () => {
  const view = viewOf([p('hai', atom('footnote'), ' sau')], 4);
  assert.equal(press(view, 'ArrowRight', { shiftKey: true }), false);
  assert.equal(press(view, 'ArrowLeft'), false);
  assert.equal(view.state.selection.from, 4);
});

test('a click on a note mark puts the caret beside it, a click on a picture selects it', () => {
  const click = (name: string, clientX: number) => {
    const view = viewOf([p('hai', atom(name), ' sau')], 1);
    return [props.handleClickOn(view, 4, view.state.doc.nodeAt(4), 4, { clientX, button: 0 }, true), view.state.selection.from];
  };
  assert.deepEqual(click('footnote', 102), [true, 4]);
  assert.deepEqual(click('footnote', 118), [true, 5]);
  assert.deepEqual(click('image', 118), [false, 1]);
});

test('typing on a selected page break goes after it', () => {
  const view = viewOf([p('mot'), atom('pageBreak'), p('hai')], 1);
  view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, 5)));
  type(view, 'Z');
  assert.equal(shown(view), 'mot|=|Zhai');
  const last = viewOf([p('mot'), atom('pageBreak')], 1);
  last.dispatch(last.state.tr.setSelection(NodeSelection.create(last.state.doc, 5)));
  type(last, 'Z');
  assert.equal(shown(last), 'mot|=|Z');
});
