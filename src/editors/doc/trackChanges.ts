import { Extension, Mark, mergeAttributes } from '@tiptap/core';
import { Fragment, Slice, type Mark as PMMark, type Node as PMNode, type ResolvedPos } from '@tiptap/pm/model';
import { Plugin, PluginKey, Selection, type EditorState, type Transaction } from '@tiptap/pm/state';
import { AddMarkStep, Mapping, RemoveMarkStep, ReplaceAroundStep, ReplaceStep, Transform } from '@tiptap/pm/transform';
import { ANONYMOUS_AUTHOR } from '../../lib/currentAuthor';

export type TrackedChange = { id: string; kind: 'insertion' | 'deletion' | 'format'; from: number; to: number; text: string; author: string; date: number; label?: string };

export type ChangeRange = { from: number; to: number };

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    trackChanges: {
      setTrackChanges: (enabled: boolean) => ReturnType;
      acceptChange: (range: { from: number; to: number }) => ReturnType;
      rejectChange: (range: { from: number; to: number }) => ReturnType;
      acceptAllChanges: () => ReturnType;
      rejectAllChanges: () => ReturnType;
      resolveChanges: (ranges: ChangeRange[], accept: boolean) => ReturnType;
    };
  }
}

const trackKey = new PluginKey('trackChanges');
export const SKIP_META = 'trackChangesSkip';
const WHOLE_BLOCK = 'block:';
const UNTRACKED_MARKS = new Set(['insertion', 'deletion', 'formatChange', 'comment']);
type FormatOp = { op: 'add' | 'remove'; mark: Record<string, unknown> };
const FORMAT_LABELS: Record<string, string> = { bold: 'Đậm', italic: 'Nghiêng', underline: 'Gạch chân', strike: 'Gạch ngang', subscript: 'Chỉ số dưới', superscript: 'Chỉ số trên', textStyle: 'Phông, cỡ hoặc màu chữ', highlight: 'Tô sáng', code: 'Mã', link: 'Liên kết' };

const parseOps = (raw: unknown): FormatOp[] => {
  try {
    return JSON.parse(String(raw || '[]')) as FormatOp[];
  } catch {
    return [];
  }
};

export const formatChangeLabel = (raw: unknown) => {
  const names = [...new Set(parseOps(raw).map((op) => FORMAT_LABELS[String(op.mark.type)] ?? String(op.mark.type)))];
  return names.length ? `Định dạng: ${names.join(', ')}` : 'Định dạng';
};

const changeMark = (name: 'insertion' | 'deletion', tag: 'ins' | 'del') => Mark.create({
  name,
  inclusive: false,
  excludes: 'insertion deletion',
  addAttributes() {
    return {
      author: { default: '', parseHTML: (el) => el.getAttribute('data-author') ?? '', renderHTML: (a) => ({ 'data-author': a.author }) },
      date: { default: 0, parseHTML: (el) => Number(el.getAttribute('data-date')) || 0, renderHTML: (a) => ({ 'data-date': a.date }) },
    };
  },
  parseHTML() {
    return [{ tag: tag }];
  },
  renderHTML({ HTMLAttributes }) {
    return [tag, mergeAttributes(HTMLAttributes, { class: `track-${name}` }), 0];
  },
});

export const InsertionMark = changeMark('insertion', 'ins');
export const DeletionMark = changeMark('deletion', 'del').extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      scope: { default: null, parseHTML: (el: HTMLElement) => el.getAttribute('data-scope'), renderHTML: (a: Record<string, unknown>) => (a.scope ? { 'data-scope': a.scope } : {}) },
    };
  },
});

export const FormatChangeMark = Mark.create({
  name: 'formatChange',
  inclusive: false,
  addAttributes() {
    return {
      author: { default: '', parseHTML: (el) => el.getAttribute('data-author') ?? '', renderHTML: (a) => ({ 'data-author': a.author }) },
      date: { default: 0, parseHTML: (el) => Number(el.getAttribute('data-date')) || 0, renderHTML: (a) => ({ 'data-date': a.date }) },
      ops: { default: '[]', parseHTML: (el) => el.getAttribute('data-ops') ?? '[]', renderHTML: (a) => ({ 'data-ops': a.ops, title: formatChangeLabel(a.ops) }) },
    };
  },
  parseHTML() {
    return [{ tag: 'span[data-format-change]' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes, { 'data-format-change': 'true', class: 'track-format' }), 0];
  },
});

const isOwnInsertion = (node: PMNode, author: string) => node.marks.some((mark) => mark.type.name === 'insertion' && mark.attrs.author === author);

const markDeletedFragment = (fragment: Fragment, deletionMark: PMMark, author: string): Fragment => {
  const nodes: PMNode[] = [];
  fragment.forEach((node) => {
    if (!node.isInline) {
      nodes.push(node.copy(markDeletedFragment(node.content, deletionMark, author)));
      return;
    }
    if (isOwnInsertion(node, author)) return;
    nodes.push(node.mark(deletionMark.addToSet(node.marks.filter((m: PMMark) => m.type.name !== 'insertion' && m.type.name !== 'deletion'))));
  });
  return Fragment.fromArray(nodes);
};

const hasInline = (fragment: Fragment) => {
  let found = false;
  fragment.descendants((node) => {
    if (node.isInline) found = true;
    return !found;
  });
  return found;
};

const withScope = (node: PMNode, scope: string) => {
  const mark = node.marks.find((item) => item.type.name === 'deletion');
  return mark ? node.mark(mark.type.create({ ...mark.attrs, scope }).addToSet(node.marks)) : node;
};

const scopeTextblocks = (fragment: Fragment, scopeOf: (index: number, first: boolean, last: boolean, depth: number) => string, depth = 0, counter = { value: 0 }): Fragment => {
  const nodes: PMNode[] = [];
  fragment.forEach((node) => {
    if (!node.isTextblock) {
      nodes.push(node.isLeaf ? node : node.copy(scopeTextblocks(node.content, scopeOf, depth + 1, counter)));
      return;
    }
    const index = counter.value++;
    const inline: PMNode[] = [];
    node.forEach((child, _offset, i) => {
      const scope = scopeOf(index, i === 0, i === node.childCount - 1, depth);
      inline.push(scope ? withScope(child, scope) : child);
    });
    nodes.push(node.copy(Fragment.fromArray(inline)));
  });
  return Fragment.fromArray(nodes);
};

const scopeDeletedSlice = (content: Fragment, closed: boolean): Fragment => {
  if (closed) {
    const kept: PMNode[] = [];
    content.forEach((node) => { if (hasInline(Fragment.from(node))) kept.push(node); });
    return scopeTextblocks(Fragment.fromArray(kept), (_index, _first, _last, depth) => `${WHOLE_BLOCK}${depth}`);
  }
  const filled: boolean[] = [];
  content.descendants((node) => {
    if (node.isTextblock) filled.push(node.childCount > 0);
    return !node.isTextblock;
  });
  const firstFilled = filled.indexOf(true);
  const lastFilled = filled.lastIndexOf(true);
  return scopeTextblocks(content, (index, first, last) => {
    const before = first && index > 0 ? (index > firstFilled ? 'b' : 'B') : '';
    const after = last && index < filled.length - 1 ? (index < lastFilled ? 'a' : 'A') : '';
    return before + after;
  });
};

const isBlank = (content: Fragment) => {
  let blank = content.childCount > 0;
  content.forEach((node) => { if (!node.isTextblock || node.childCount) blank = false; });
  return blank;
};

const isEmptyChain = (content: Fragment): boolean => content.childCount === 1 && !content.firstChild!.isLeaf
  && (content.firstChild!.isTextblock ? content.firstChild!.childCount === 0 : isEmptyChain(content.firstChild!.content));

const isCellSlice = (content: Fragment) => ['cell', 'header_cell'].includes(String(content.firstChild?.type.spec.tableRole));

const isSameImage = (before: Fragment, after: Fragment) => before.childCount === 1 && after.childCount === 1
  && before.firstChild?.type.name === 'image' && after.firstChild?.type === before.firstChild.type && after.firstChild.attrs.src === before.firstChild.attrs.src;

const trackTransactions = (transactions: readonly Transaction[], oldState: EditorState, newState: EditorState, author: string, key: string | null = null) => {
  const schema = newState.schema;
  const insertion = schema.marks.insertion;
  const deletion = schema.marks.deletion;
  const out = newState.tr;
  const stamp = { author, date: Date.now() };
  let changed = false;
  let caret: number | null = null;
  let caretTr = -1;
  transactions.forEach((tr, trIndex) => {
    if (!tr.docChanged || shouldSkip(tr)) return;
    const after = new Mapping();
    transactions.slice(trIndex + 1).forEach((next) => next.mapping.maps.forEach((map) => after.appendMap(map)));
    tr.steps.forEach((step, index) => {
      const later = new Mapping();
      tr.mapping.maps.slice(index + 1).forEach((map) => later.appendMap(map));
      after.maps.forEach((map) => later.appendMap(map));
      if (step instanceof AddMarkStep || step instanceof RemoveMarkStep) {
        const formatType = schema.marks.formatChange;
        if (!formatType || UNTRACKED_MARKS.has(step.mark.type.name)) return;
        const from = out.mapping.map(later.map(step.from, 1), 1);
        const to = out.mapping.map(later.map(step.to, -1), -1);
        if (to <= from) return;
        const op: FormatOp = { op: step instanceof AddMarkStep ? 'add' : 'remove', mark: step.mark.toJSON() as Record<string, unknown> };
        const targets: { start: number; end: number; ops: FormatOp[] }[] = [];
        out.doc.nodesBetween(from, to, (node, pos) => {
          if (!node.isInline) return true;
          if (node.marks.some((mark) => mark.type === insertion)) return false;
          const existing = node.marks.find((mark) => mark.type === formatType);
          targets.push({ start: Math.max(from, pos), end: Math.min(to, pos + node.nodeSize), ops: [...parseOps(existing?.attrs.ops), op] });
          return false;
        });
        targets.forEach((target) => out.addMark(target.start, target.end, formatType.create({ ...stamp, ops: JSON.stringify(target.ops) })));
        if (targets.length) changed = true;
        return;
      }
      if (!(step instanceof ReplaceStep || step instanceof ReplaceAroundStep)) return;
      const before = tr.docs[index];
      if (isSameImage(before.slice(step.from, step.to).content, step.slice.content)) return;
      if (step instanceof ReplaceAroundStep && step.gapFrom > step.from && !later.maps.length && !hasInline(step.slice.content)) {
        const removed = before.slice(step.from, step.gapFrom);
        const marked = markDeletedFragment(removed.content, deletion.create(stamp), author);
        if (hasInline(marked)) {
          const restored = new Transform(before).replace(step.from, step.gapFrom, new Slice(scopeDeletedSlice(marked, false), removed.openStart, removed.openEnd));
          const at = out.mapping.map(step.from, -1);
          out.replace(at, out.mapping.map(step.getMap().map(step.to, 1), 1), restored.doc.slice(step.from, restored.mapping.map(step.to)));
          const backward = key === 'Backspace' || (key !== 'Delete' && oldState.selection.head >= step.gapFrom);
          caret = backward ? at : at + restored.mapping.map(step.gapFrom) - step.from;
          caretTr = trIndex;
          changed = true;
          return;
        }
      }
      step.getMap().forEach((oldStart, oldEnd, newStart, newEnd) => {
        const at = out.mapping.map(later.map(newStart, -1), -1);
        const insFrom = newEnd > newStart ? out.mapping.map(later.map(newStart, 1), 1) : at;
        const insTo = newEnd > newStart ? Math.max(insFrom, out.mapping.map(later.map(newEnd, -1), -1)) : at;
        if (insTo > insFrom) {
          if (caretTr === trIndex) caret = null;
          out.removeMark(insFrom, insTo, deletion);
          const own = (node: PMNode | null | undefined) => node?.marks.find((mark) => mark.type === insertion && mark.attrs.author === author);
          const adjacent = own(out.doc.resolve(insFrom).nodeBefore) ?? own(out.doc.resolve(insTo).nodeAfter);
          out.addMark(insFrom, insTo, adjacent ?? insertion.create(stamp));
          changed = true;
        }
        if (oldEnd > oldStart) {
          const ownDeletion = (node: PMNode | null | undefined) => node?.marks.find((mark) => mark.type === deletion && mark.attrs.author === author);
          const $at = out.doc.resolve(at);
          const adjacent = ownDeletion($at.nodeAfter) ?? ownDeletion($at.nodeBefore);
          const deletionMark = deletion.create(adjacent ? { ...adjacent.attrs, scope: null } : stamp);
          const slice = before.slice(oldStart, oldEnd);
          const marked = markDeletedFragment(slice.content, deletionMark, author);
          if (!hasInline(marked) || isCellSlice(slice.content)) return;
          const content = scopeDeletedSlice(marked, slice.openStart === 0 && slice.openEnd === 0);
          const sizeBefore = out.doc.content.size;
          const $old = before.resolve(oldStart);
          const emptied = slice.openStart === 0 && slice.openEnd === 0 && oldStart === $old.start() && oldEnd === $old.end() && isBlank(out.doc.slice(insFrom, insTo).content);
          const refilled = step instanceof ReplaceStep && insFrom === at && step.slice.openStart + step.slice.openEnd > 0 && isEmptyChain(step.slice.content);
          out.replace(at, emptied || refilled ? insTo : at, new Slice(content, slice.openStart, slice.openEnd));
          const size = out.doc.content.size - sizeBefore;
          changed = true;
          const backward = key === 'Backspace' || (key !== 'Delete' && oldState.selection.head >= oldEnd);
          caret = backward && insTo === insFrom ? at : at + size + (insTo - insFrom);
          caretTr = trIndex;
        }
      });
    });
  });
  if (!changed) return null;
  if (caret !== null) out.setSelection(Selection.near(out.doc.resolve(Math.max(0, Math.min(caret, out.doc.content.size))), -1));
  return out.setMeta(SKIP_META, true).setMeta('addToHistory', true);
};

const replacesDocument = (tr: Transaction) => tr.getMeta('preventUpdate') !== undefined
  && tr.steps.some((step, index) => step instanceof ReplaceStep && step.from === 0 && step.to === tr.docs[index].content.size);

const shouldSkip = (tr: Transaction): boolean => {
  if (tr.getMeta(SKIP_META) || tr.getMeta('history$') || tr.getMeta('y-sync$') || tr.getMeta('preventTracking')) return true;
  const root = tr.getMeta('appendedTransaction') as Transaction | undefined;
  if (root && root !== tr && shouldSkip(root)) return true;
  return replacesDocument(tr);
};

const resolveRange = (state: EditorState, range: { from: number; to: number }, markName: string) => {
  const type = state.schema.marks[markName];
  const ranges: { from: number; to: number }[] = [];
  state.doc.nodesBetween(range.from, range.to, (node, pos) => {
    if (node.isInline && node.marks.some((mark) => mark.type === type)) ranges.push({ from: pos, to: pos + node.nodeSize });
  });
  return ranges;
};

type Extent = ChangeRange & { block: boolean };

const deletionMarkOf = (node: PMNode | null | undefined) => node?.marks.find((mark) => mark.type.name === 'deletion');

const wholeBlock = ($pos: ResolvedPos, scope: string, dropped: Set<number>): Extent | null => {
  const depth = $pos.depth - Number(scope.slice(WHOLE_BLOCK.length));
  if (!(depth >= 1)) return null;
  const start = $pos.start(depth);
  let complete = true;
  $pos.node(depth).descendants((node, offset) => {
    if (node.isInline && !dropped.has(start + offset)) complete = false;
    return complete && !node.isInline;
  });
  return complete ? { from: $pos.before(depth), to: $pos.after(depth), block: true } : null;
};

const deletionExtents = (doc: PMNode, drops: ChangeRange[]): Extent[] => {
  const dropped = new Set(drops.map((drop) => drop.from));
  let blocks: { from: number; to: number; node: PMNode }[] | null = null;
  const neighbour = (from: number, direction: 1 | -1, paired: boolean, author: unknown) => {
    if (!blocks) {
      const list: { from: number; to: number; node: PMNode }[] = [];
      doc.descendants((node, pos) => {
        if (node.isTextblock) list.push({ from: pos + 1, to: pos + 1 + node.content.size, node });
        return !node.isTextblock;
      });
      blocks = list;
    }
    let index = blocks.findIndex((block) => block.from === from) + direction;
    if (paired) while (blocks[index] && !blocks[index].node.childCount) index += direction;
    const target = blocks[index];
    if (!target) return null;
    const mark = deletionMarkOf(direction > 0 ? target.node.firstChild : target.node.lastChild);
    const wanted = direction > 0 ? /b/i : /a/i;
    if (paired && (mark?.attrs.author !== author || !wanted.test(String(mark?.attrs.scope ?? '')))) return null;
    return direction > 0 ? target.from : target.to;
  };
  const extents = drops.map((drop): Extent => {
    const mark = deletionMarkOf(doc.nodeAt(drop.from));
    const scope = String(mark?.attrs.scope ?? '');
    const plain = { ...drop, block: false };
    if (!scope) return plain;
    const $from = doc.resolve(drop.from);
    if (scope.startsWith(WHOLE_BLOCK)) return wholeBlock($from, scope, dropped) ?? plain;
    if (/a/i.test(scope) && drop.to === $from.end()) plain.to = neighbour($from.start(), 1, scope.includes('a'), mark?.attrs.author) ?? plain.to;
    if (/b/i.test(scope) && drop.from === $from.start()) plain.from = neighbour($from.start(), -1, scope.includes('b'), mark?.attrs.author) ?? plain.from;
    return plain;
  });
  const merged: Extent[] = [];
  for (const extent of extents.sort((a, b) => a.from - b.from || b.to - a.to)) {
    const last = merged[merged.length - 1];
    if (last && (extent.from < last.to || (extent.from === last.to && extent.block === last.block))) last.to = Math.max(last.to, extent.to);
    else merged.push({ ...extent });
  }
  return merged;
};

const applyResolution = (state: EditorState, tr: Transaction, scopes: ChangeRange[], accept: boolean) => {
  const keepMark = accept ? 'insertion' : 'deletion';
  const dropMark = accept ? 'deletion' : 'insertion';
  const collect = (name: string) => [...new Map(scopes.flatMap((scope) => resolveRange(state, scope, name)).map((range) => [range.from, range])).values()];
  const drops = collect(dropMark);
  collect(keepMark).forEach((r) => tr.removeMark(r.from, r.to, state.schema.marks[keepMark]));
  const formatType = state.schema.marks.formatChange;
  if (formatType) {
    collect('formatChange').forEach((r) => {
      const mark = state.doc.nodeAt(r.from)?.marks.find((m) => m.type === formatType);
      if (!accept) {
        [...parseOps(mark?.attrs.ops)].reverse().forEach((op) => {
          const target = state.schema.markFromJSON(op.mark);
          if (op.op === 'add') tr.removeMark(r.from, r.to, target);
          else tr.addMark(r.from, r.to, target);
        });
      }
      tr.removeMark(r.from, r.to, formatType);
    });
  }
  const extents: Extent[] = accept ? deletionExtents(state.doc, drops) : drops.map((drop) => ({ ...drop, block: false }));
  extents.sort((a, b) => b.from - a.from).forEach((r) => {
    const from = tr.mapping.map(r.from);
    const to = tr.mapping.map(r.to);
    const $from = tr.doc.resolve(from);
    if (!r.block) tr.delete(from, to);
    else if (/cell$/.test(String($from.parent.type.spec.tableRole)) && from === $from.start() && to === $from.end()) tr.replaceWith(from, to, state.schema.nodes.paragraph.create());
    else tr.deleteRange(from, to);
  });
  return tr.setMeta(SKIP_META, true);
};

export function collectChanges(doc: PMNode): TrackedChange[] {
  const changes: TrackedChange[] = [];
  doc.descendants((node, pos) => {
    if (!node.isInline) return true;
    for (const kind of ['insertion', 'deletion', 'format'] as const) {
      const mark = node.marks.find((m) => m.type.name === (kind === 'format' ? 'formatChange' : kind));
      if (!mark) continue;
      const last = changes[changes.length - 1];
      if (last && last.kind === kind && last.to === pos && last.author === mark.attrs.author) {
        last.to = pos + node.nodeSize;
        last.text += node.textContent;
      } else {
        changes.push({ id: `${kind}-${pos}`, kind, from: pos, to: pos + node.nodeSize, text: node.textContent, author: String(mark.attrs.author), date: Number(mark.attrs.date), label: kind === 'format' ? formatChangeLabel(mark.attrs.ops) : undefined });
      }
    }
    return false;
  });
  return changes;
}

export const TrackChanges = Extension.create<{ author: string }, { enabled: boolean }>({
  name: 'trackChanges',
  addOptions() {
    return { author: ANONYMOUS_AUTHOR };
  },
  addStorage() {
    return { enabled: false };
  },
  addCommands() {
    return {
      setTrackChanges: (enabled) => () => {
        this.storage.enabled = enabled;
        return true;
      },
      acceptChange: (range) => ({ state, tr, dispatch }) => {
        if (dispatch) dispatch(applyResolution(state, tr, [range], true));
        return true;
      },
      rejectChange: (range) => ({ state, tr, dispatch }) => {
        if (dispatch) dispatch(applyResolution(state, tr, [range], false));
        return true;
      },
      acceptAllChanges: () => ({ state, tr, dispatch }) => {
        if (dispatch) dispatch(applyResolution(state, tr, [{ from: 0, to: state.doc.content.size }], true));
        return true;
      },
      rejectAllChanges: () => ({ state, tr, dispatch }) => {
        if (dispatch) dispatch(applyResolution(state, tr, [{ from: 0, to: state.doc.content.size }], false));
        return true;
      },
      resolveChanges: (ranges, accept) => ({ state, tr, dispatch }) => {
        if (dispatch) dispatch(applyResolution(state, tr, ranges, accept));
        return true;
      },
    };
  },
  addProseMirrorPlugins() {
    const extension = this;
    let lastKey: { key: string; at: number } | null = null;
    return [new Plugin({
      key: trackKey,
      props: {
        handleDOMEvents: {
          keydown(_view, event) {
            lastKey = { key: event.key, at: Date.now() };
            return false;
          },
        },
      },
      appendTransaction(transactions, oldState, newState) {
        if (!extension.storage.enabled) return null;
        if (!transactions.some((tr) => tr.docChanged && !shouldSkip(tr))) return null;
        const key = lastKey && Date.now() - lastKey.at < 1000 ? lastKey.key : null;
        lastKey = null;
        return trackTransactions(transactions, oldState, newState, extension.options.author, key);
      },
    })];
  },
});
