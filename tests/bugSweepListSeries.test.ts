import assert from 'node:assert/strict';
import test from 'node:test';
import { history, redo, undo } from 'prosemirror-history';
import { Schema, Slice } from 'prosemirror-model';
import { liftListItem, wrapInList } from 'prosemirror-schema-list';
import { EditorState, TextSelection } from 'prosemirror-state';

const { ListSeries } = await import('../src/editors/doc/listSeries.ts');
const { stampable } = await import('../src/lib/docShapeBlocks.ts');

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'text*' },
    orderedList: { group: 'block', content: 'listItem+', attrs: { start: { default: 1 }, listStyle: { default: null }, series: { default: null } } },
    listItem: { content: 'paragraph block*' },
    text: {},
  },
});
const plugins = (ListSeries.config.addProseMirrorPlugins as any).call({ options: {} });
const { listItem, orderedList, paragraph } = schema.nodes;
const p = (text: string) => paragraph.create(null, text ? schema.text(text) : null);
const li = (text: string, ...more: any[]) => listItem.create(null, [p(text), ...more]);
const ol = (attrs: any, ...items: any[]) => orderedList.create(attrs, items.map((item) => (typeof item === 'string' ? li(item) : item)));
const shown = (parent: any): string => {
  const out: string[] = [];
  parent.forEach((node: any) => {
    if (node.type !== orderedList) { out.push(node.textContent || '-'); return; }
    const items: string[] = [];
    node.forEach((item: any, _offset: number, index: number) => { items.push(`${node.attrs.start + index}${item.firstChild.textContent}${item.childCount > 1 ? `(${shown(item.cut(item.firstChild.nodeSize))})` : ''}`); });
    out.push(`[${items.join(' ')}]`);
  });
  return out.join(' ');
};

function editor(...blocks: any[]) {
  let state = EditorState.create({ doc: schema.nodes.doc.create(null, blocks), plugins: [...plugins, history({ newGroupDelay: 0 })] });
  const dispatch = (tr: any) => { state = state.apply(tr); };
  const at = (text: string) => { let found = -1; state.doc.descendants((node, pos) => { if (node.isText && node.text === text) found = pos; }); assert.notEqual(found, -1); return found; };
  const caret = (text: string) => dispatch(state.tr.setSelection(TextSelection.create(state.doc, at(text))));
  return {
    get state() { return state; },
    dispatch, at, caret,
    lift(text: string) { caret(text); assert.ok(liftListItem(listItem)(state, dispatch)); },
    wrap(text: string) { caret(text); assert.ok(wrapInList(orderedList)(state, dispatch)); },
    undo: () => undo(state, dispatch),
    redo: () => redo(state, dispatch),
    text: () => shown(state.doc),
  };
}
const four = () => ol(null, 'a', 'b', 'c', 'd');

test('items after a line taken out of the list keep counting', () => {
  const e = editor(ol(null, 'a', 'b', 'x', 'c', 'd'));
  e.lift('x');
  assert.equal(e.text(), '[1a 2b] x [3c 4d]');
  e.undo();
  assert.equal(e.text(), '[1a 2b 3x 4c 5d]');
  e.redo();
  assert.equal(e.text(), '[1a 2b] x [3c 4d]');
});

test('later edits in the first part move the numbers of the second', () => {
  const e = editor(ol(null, 'a', 'b', 'x', 'c', 'd'));
  e.lift('x');
  e.dispatch(e.state.tr.insert(e.at('b') - 2, li('new')));
  assert.equal(e.text(), '[1a 2new 3b] x [4c 5d]');
});

test('numbering turned off in the middle and on again joins the list', () => {
  const e = editor(four());
  e.lift('b');
  assert.equal(e.text(), '[1a] b [2c 3d]');
  e.lift('c');
  assert.equal(e.text(), '[1a] b c [2d]');
  const start = e.at('b') - 1;
  e.dispatch(e.state.tr.delete(start, start + 6));
  assert.equal(e.text(), '[1a 2d]');
});

test('a list that starts at five goes on from there', () => {
  const e = editor(ol({ start: 5 }, 'a', 'x', 'b'));
  e.lift('x');
  assert.equal(e.text(), '[5a] x [6b]');
});

test('a list the user restarts or makes anew starts at one', () => {
  const e = editor(ol(null, 'a', 'x', 'b', 'c'), p('later'));
  e.wrap('later');
  assert.match(e.text(), /\[1later\]$/);
  e.lift('x');
  e.dispatch(e.state.tr.setNodeAttribute(e.at('b') - 3, 'start', 1));
  assert.equal(e.text(), '[1a] x [1b 2c] [1later]');
  e.dispatch(e.state.tr.insert(e.at('a') - 2, li('new')));
  assert.equal(e.text(), '[1new 2a] x [1b 2c] [1later]');
});

test('nested levels keep their own count', () => {
  const e = editor(ol(null, 'a', li('b', ol(null, 'p', 'x', 'q')), 'y', 'c'));
  e.lift('y');
  assert.equal(e.text(), '[1a 2b([1p 2x 3q])] y [3c]');
  e.lift('x');
  assert.equal(e.text(), '[1a 2b([1p]) 3x([1q])] y [4c]');
});

test('pasted and moved lists do not stay tied to the list they came from', () => {
  const e = editor(ol(null, 'a', 'x', 'b'));
  e.lift('x');
  const pasted = plugins[0].props.transformPasted(new Slice(e.state.doc.content, 0, 0));
  pasted.content.forEach((node: any) => assert.equal(node.attrs.series ?? null, null));
  assert.equal(shown(pasted.content.firstChild.type.schema.nodes.doc.create(null, pasted.content)), '[1a] x [2b]');
});

test('changes from other people and undo are not renumbered again', () => {
  const e = editor(ol(null, 'a', 'x', 'b'));
  e.caret('x');
  liftListItem(listItem)(e.state, (tr) => e.dispatch(tr.setMeta('y-sync$', { isChangeOrigin: true })));
  assert.equal(e.text(), '[1a] x [1b]');
});

test('the list link does not make an untouched document look changed', () => {
  assert.deepEqual(stampable({ attrs: { start: 1, series: null } }), { attrs: { start: 1 } });
  assert.deepEqual(stampable({ attrs: { start: 1, series: 'a:1' } }), { attrs: { start: 1, series: 'a:1' } });
});
