import { Extension } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { NodeSelection, Plugin, TextSelection } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';

const TEXT_MARKS = new Set(['footnote', 'citation', 'crossRef', 'mergeField', 'mergeBlock', 'docField', 'bookmark', 'indexEntry', 'authorityEntry']);

const BREAKS = new Set(['pageBreak', 'horizontalRule']);

const isInlineAtom = (node: PMNode | null | undefined): node is PMNode => Boolean(node?.isInline && node.isAtom && !node.isText && NodeSelection.isSelectable(node));

function takesNoRoom(view: EditorView, pos: number): boolean {
  const dom = view.nodeDOM(pos);
  if (!(dom instanceof HTMLElement)) return false;
  const style = getComputedStyle(dom);
  return !dom.offsetWidth || style.float !== 'none' || style.position === 'absolute';
}

export function stepOverAtom(view: EditorView, direction: 1 | -1): boolean {
  const { selection, doc } = view.state;
  if (!(selection instanceof TextSelection) || !selection.empty) return false;
  let pos = selection.head;
  let landed = false;
  while (!landed) {
    const $pos = doc.resolve(pos);
    const node = direction > 0 ? $pos.nodeAfter : $pos.nodeBefore;
    if (!isInlineAtom(node)) break;
    landed = !takesNoRoom(view, direction > 0 ? pos : pos - node.nodeSize);
    pos += direction * node.nodeSize;
  }
  if (pos === selection.head) return false;
  view.dispatch(view.state.tr.setSelection(TextSelection.create(doc, pos)).scrollIntoView());
  return landed;
}

export function typePastBreak(view: EditorView, text: string): boolean {
  const { selection, doc, schema } = view.state;
  if (!(selection instanceof NodeSelection) || !BREAKS.has(selection.node.type.name)) return false;
  const tr = view.state.tr;
  if (!doc.resolve(selection.to).nodeAfter?.isTextblock) tr.insert(selection.to, schema.nodes.paragraph.create());
  view.dispatch(tr.setSelection(TextSelection.create(tr.doc, selection.to + 1)).insertText(text).scrollIntoView());
  return true;
}

export const AtomCaret = Extension.create({
  name: 'atomCaret',
  priority: 50,
  addProseMirrorPlugins() {
    return [new Plugin({
      props: {
        handleKeyDown(view, event) {
          if (event.shiftKey || event.metaKey || view.composing || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return false;
          return stepOverAtom(view, event.key === 'ArrowRight' ? 1 : -1);
        },
        handleTextInput: (view, _from, _to, text) => typePastBreak(view, text),
        handleClickOn(view, _pos, node, nodePos, event, direct) {
          if (!direct || !TEXT_MARKS.has(node.type.name) || event.button || event.shiftKey || event.ctrlKey || event.metaKey) return false;
          const dom = view.nodeDOM(nodePos);
          if (!(dom instanceof HTMLElement)) return false;
          const { left, width } = dom.getBoundingClientRect();
          const side = event.clientX < left + width / 2 ? nodePos : nodePos + node.nodeSize;
          view.focus();
          view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, side)));
          return true;
        },
      },
    })];
  },
});
