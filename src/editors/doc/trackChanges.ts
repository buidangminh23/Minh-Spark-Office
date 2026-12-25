import { Extension, Mark, mergeAttributes } from '@tiptap/core';
import { Fragment, Slice, type Node as PMNode, type ResolvedPos } from '@tiptap/pm/model';
import { Plugin, PluginKey, Selection, type EditorState, type Transaction } from '@tiptap/pm/state';
import { AddMarkStep, Mapping, RemoveMarkStep, ReplaceAroundStep, ReplaceStep, Transform } from '@tiptap/pm/transform';
import { ANONYMOUS_AUTHOR } from '../../lib/currentAuthor';
import { NO_FLAGS, breakAttributes, carryBreaks, closingsOf, collectBreaks, deadBreaks, flagsOf, insertedClosings, isOwnBreak, isStructural, isTrailingFiller, joinBreak, mapClosings, marksBreaks, nextTextStart, restoredEnds, setFlags, settleClosings, type BreakFlags, type Closings, type DeadBreak } from './trackBreaks';
import { readStamp, writeStamp } from './breakStamp';
import { WHOLE_BLOCK, flagTextblocks, hasInline, isBlank, isCellSlice, isEmptyChain, isWrapperBridge, markDeletedFragment, scopeDeletedSlice } from './trackSlices';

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
const UNTRACKED_MARKS = new Set(['insertion', 'deletion', 'formatChange', 'comment']);
const BREAK_SIGN = '¶';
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
    return [{ tag: `${tag}[data-author]`, priority: 60 }, { tag }];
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

const deletedFlags = (dead: DeadBreak, stamp: string): BreakFlags => ({ ins: null, del: dead.flags?.del ?? stamp });

const restoreBreaks = (out: Transaction, content: Fragment, base: number, dead: DeadBreak[], tracked: Set<DeadBreak>, author: string, stamp: string) => {
  const ends = restoredEnds(content, base);
  dead.forEach((item) => setFlags(out, ends[item.index], tracked.has(item) ? deletedFlags(item, stamp) : item.flags ?? NO_FLAGS));
  const size = out.steps.length;
  dead.filter((item) => !tracked.has(item) && isOwnBreak(item.flags, author)).reverse().forEach((item) => joinBreak(out, ends[item.index]));
  return size;
};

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
  const breaks = marksBreaks(schema.nodes.paragraph) && transactions.some((tr) => tr.docChanged && !shouldSkip(tr) && isStructural(tr));
  const breakStamp = writeStamp(stamp);
  let closings: Closings = breaks ? closingsOf(oldState.doc) : new Map();
  transactions.forEach((tr, trIndex) => {
    if (!tr.docChanged) return;
    if (shouldSkip(tr)) {
      if (breaks) closings = closingsOf(tr.doc);
      return;
    }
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
      const before = tr.docs[index];
      const known = closings;
      const next = tr.docs[index + 1] ?? tr.doc;
      if (breaks) {
        closings = mapClosings(closings, step);
        step.getMap().forEach((_oldStart, _oldEnd, newStart, newEnd) => insertedClosings(next, newStart, newEnd).forEach(({ end, alone }) => { if (alone && !closings.has(end)) closings.set(end, NO_FLAGS); }));
        if (isTrailingFiller(tr, step, before)) insertedClosings(next, before.content.size, next.content.size).forEach(({ end }) => closings.set(end, NO_FLAGS));
      }
      if (!(step instanceof ReplaceStep || step instanceof ReplaceAroundStep)) return;
      if (isSameImage(before.slice(step.from, step.to).content, step.slice.content)) return;
      if (step instanceof ReplaceAroundStep && step.gapFrom > step.from && !later.maps.length && !hasInline(step.slice.content)) {
        const removed = before.slice(step.from, step.gapFrom);
        const marked = markDeletedFragment(removed.content, deletion.create(stamp), author);
        const dead = breaks ? deadBreaks(before, step, step.from, step.gapFrom, known) : [];
        const tracked = new Set(dead.filter((item) => !item.inCell && !isOwnBreak(item.flags, author) && nextTextStart(before, item.end) !== null));
        if (hasInline(marked) || tracked.size) {
          const content = scopeDeletedSlice(marked, false, new Set(dead.map((item) => item.index)));
          const restored = new Transform(before).replace(step.from, step.gapFrom, new Slice(content, removed.openStart, removed.openEnd));
          const at = out.mapping.map(step.from, -1);
          out.replace(at, out.mapping.map(step.getMap().map(step.to, 1), 1), restored.doc.slice(step.from, restored.mapping.map(step.to)));
          const backward = key === 'Backspace' || (key !== 'Delete' && oldState.selection.head >= step.gapFrom);
          caret = backward ? at : at + restored.mapping.map(step.gapFrom) - step.from;
          const settled = restoreBreaks(out, content, at - removed.openStart, dead, tracked, author, breakStamp);
          caret = out.mapping.slice(settled).map(caret, -1);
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
          if (isCellSlice(slice.content)) return;
          const closed = slice.openStart === 0 && slice.openEnd === 0;
          const filled = hasInline(marked);
          const dead = breaks ? deadBreaks(before, step, oldStart, oldEnd, known) : [];
          const tracked = new Set(dead.filter((item) => !item.inCell && !isOwnBreak(item.flags, author) && (closed ? !markDeletedFragment(item.node.content, deletionMark, author).size : nextTextStart(before, item.end) !== null)));
          if (!filled && !tracked.size) return;
          if (closed && !filled) {
            const pending = [...tracked];
            const added = insertedClosings(next, newStart, newEnd);
            if (added.length >= pending.length) {
              pending.forEach((item, order) => closings.set(added[added.length - pending.length + order].end, item.flags ?? NO_FLAGS));
              return;
            }
            const previous = before.resolve(oldStart).nodeBefore;
            const own = previous?.isTextblock && marksBreaks(previous.type) ? flagsOf(previous) : null;
            if (pending.length === 1 && !added.length && own?.ins && isOwnBreak(own, author)) {
              closings.set(newStart - 1, pending[0].flags ?? NO_FLAGS);
              return;
            }
          }
          const content = closed
            ? scopeDeletedSlice(flagTextblocks(marked, new Map([...tracked].map((item) => [item.index, deletedFlags(item, breakStamp)]))), true)
            : scopeDeletedSlice(marked, false, new Set(dead.map((item) => item.index)));
          const sizeBefore = out.doc.content.size;
          const $old = before.resolve(oldStart);
          const emptied = closed && oldStart === $old.start() && oldEnd === $old.end() && isBlank(out.doc.slice(insFrom, insTo).content);
          const refilled = step instanceof ReplaceStep && insFrom === at && (isWrapperBridge(step.slice) || (step.slice.openStart + step.slice.openEnd > 0 && isEmptyChain(step.slice.content)));
          const restoring = new Slice(content, slice.openStart, slice.openEnd);
          const until = emptied || refilled ? insTo : at;
          if (out.maybeStep(new ReplaceStep(at, until, restoring)).failed) out.replace(at, until, restoring);
          const size = out.doc.content.size - sizeBefore;
          changed = true;
          const backward = key === 'Backspace' || (key !== 'Delete' && oldState.selection.head >= oldEnd);
          caret = backward && insTo === insFrom ? at : at + size + (insTo - insFrom);
          if (!closed) {
            const settled = restoreBreaks(out, content, at - slice.openStart, dead, tracked, author, breakStamp);
            caret = out.mapping.slice(settled).map(caret, -1);
          }
          caretTr = trIndex;
        }
      });
    });
  });
  if (breaks && settleClosings(out, newState.doc, closings, stamp)) changed = true;
  if (!changed) return null;
  if (newState.storedMarks && caret === null) out.setStoredMarks(newState.storedMarks);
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
  const kept = collectBreaks(state.doc, scopes, keepMark);
  const dropped = collectBreaks(state.doc, scopes, dropMark);
  kept.forEach((end) => {
    const flags = flagsOf(state.doc.resolve(end).parent);
    setFlags(tr, end, accept ? { ins: null, del: flags.del } : { ins: flags.ins, del: null });
  });
  extents.sort((a, b) => b.from - a.from).forEach((r) => {
    const from = tr.mapping.map(r.from);
    const to = tr.mapping.map(r.to);
    const $from = tr.doc.resolve(from);
    if (!r.block) tr.delete(from, to);
    else if (/cell$/.test(String($from.parent.type.spec.tableRole)) && from === $from.start() && to === $from.end()) tr.replaceWith(from, to, state.schema.nodes.paragraph.create());
    else tr.deleteRange(from, to);
  });
  dropped.reverse().forEach((end) => {
    const result = tr.mapping.mapResult(end, 1);
    if (!result.deletedAfter) joinBreak(tr, result.pos);
  });
  return tr.setMeta(SKIP_META, true);
};

export function collectChanges(doc: PMNode): TrackedChange[] {
  const changes: TrackedChange[] = [];
  const collectBreak = (node: PMNode, end: number) => {
    for (const kind of ['insertion', 'deletion'] as const) {
      const flags = flagsOf(node);
      const stamp = readStamp(kind === 'insertion' ? flags.ins : flags.del);
      if (!stamp) continue;
      const open = changes.find((change) => change.kind === kind && change.to === end && change.author === stamp.author);
      if (open) {
        open.to = end + 1;
        open.text += BREAK_SIGN;
      } else changes.push({ id: `${kind}-${end}`, kind, from: end, to: end + 1, text: BREAK_SIGN, author: stamp.author, date: stamp.date });
    }
  };
  const collectInline = (node: PMNode, pos: number) => {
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
  };
  doc.descendants((node, pos) => {
    if (node.isInline) collectInline(node, pos);
    if (!node.isTextblock) return !node.isInline;
    node.forEach((child, offset) => collectInline(child, pos + 1 + offset));
    if (marksBreaks(node.type)) collectBreak(node, pos + 1 + node.content.size);
    return false;
  });
  return changes;
}

export const changeSelection = (doc: PMNode, change: ChangeRange): ChangeRange => {
  if (doc.resolve(change.to).parent.isTextblock) return { from: change.from, to: change.to };
  return { from: change.from, to: nextTextStart(doc, change.to - 1) ?? change.to - 1 };
};

export const TrackChanges = Extension.create<{ author: string }, { enabled: boolean }>({
  name: 'trackChanges',
  addOptions() {
    return { author: ANONYMOUS_AUTHOR };
  },
  addStorage() {
    return { enabled: false };
  },
  addGlobalAttributes() {
    return breakAttributes();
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
        if (!transactions.some((tr) => tr.docChanged && !shouldSkip(tr))) return null;
        if (!extension.storage.enabled) return carryBreaks(transactions, oldState, newState, shouldSkip)?.setMeta(SKIP_META, true) ?? null;
        const key = lastKey && Date.now() - lastKey.at < 1000 ? lastKey.key : null;
        lastKey = null;
        return trackTransactions(transactions, oldState, newState, extension.options.author, key);
      },
    })];
  },
});
