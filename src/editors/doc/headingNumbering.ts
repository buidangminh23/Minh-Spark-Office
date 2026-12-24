import { Extension } from '@tiptap/core';
import { Fragment, type Node as PMNode, type Schema } from '@tiptap/pm/model';
import { Plugin, PluginKey, type EditorState, type Transaction } from '@tiptap/pm/state';
import { AttrStep, Mapping, Step, StepResult, type Mappable } from '@tiptap/pm/transform';
import type { EditorView } from '@tiptap/pm/view';
import type { Awareness } from 'y-protocols/awareness';
import type * as Y from 'yjs';
import { hasNumber, hasTypedNumber, markRestarts, packSeries, readHeadings, readSlots, unpackSeries, writeLabels, writeSlots, type HeadingSeries, type NumberedHeading } from '../../lib/headingNumbers';
import { SKIP_META } from './trackChanges';

type HeadingAt = { pos: number; level: number; label: string; own: string | null; text: string; listed: boolean };
type OldHeading = HeadingAt & { slot: NumberedHeading };

export type LiveHeadings = { ydoc: Y.Doc; awareness?: Awareness };
type HeadingOptions = { live: LiveHeadings | null };

const numberKey = new PluginKey('headingNumbers');
const REMOTE_META = ['y-sync$', 'history$'];

const LIVE_STORE = 'headingNumbers';
const LIVE_SERIES = 'series';
const SETTLE_DELAY = 150;
const MAX_TURNS = 8;

type LabelChange = { pos: number; label?: string | null; slot?: string | null };

const changedAttrs = ({ label, slot }: LabelChange) => ({ ...(label === undefined ? {} : { numberLabel: label }), ...(slot === undefined ? {} : { numberSlot: slot }) });

function relabelled(parent: PMNode, start: number, changes: LabelChange[], from: number, to: number): PMNode {
  const children: PMNode[] = [];
  let next = from;
  parent.forEach((child, offset) => {
    const pos = start + offset;
    const first = next;
    while (next < to && changes[next].pos < pos + child.nodeSize) next += 1;
    if (first === next) children.push(child);
    else if (changes[first].pos === pos) children.push(child.type.create({ ...child.attrs, ...changedAttrs(changes[first]) }, child.content, child.marks));
    else children.push(relabelled(child, pos + 1, changes, first, next));
  });
  return parent.copy(Fragment.fromArray(children));
}

export class HeadingLabelStep extends Step {
  readonly changes: LabelChange[];

  constructor(changes: LabelChange[]) {
    super();
    this.changes = changes;
  }

  apply(doc: PMNode) {
    if (this.changes.some(({ pos }) => doc.nodeAt(pos)?.type.name !== 'heading')) return StepResult.fail('No heading at the labelled position');
    return StepResult.ok(relabelled(doc, 0, this.changes, 0, this.changes.length));
  }

  invert(doc: PMNode) {
    return new HeadingLabelStep(this.changes.map(({ pos, label, slot }) => {
      const attrs = doc.nodeAt(pos)?.attrs;
      return { pos, ...(label === undefined ? {} : { label: attrs?.numberLabel ?? null }), ...(slot === undefined ? {} : { slot: attrs?.numberSlot ?? null }) };
    }));
  }

  map(mapping: Mappable) {
    const changes = this.changes.flatMap((change) => {
      const result = mapping.mapResult(change.pos, 1);
      return result.deletedAfter ? [] : [{ ...change, pos: result.pos }];
    });
    return changes.length ? new HeadingLabelStep(changes) : null;
  }

  toJSON() {
    return { stepType: 'headingLabels', changes: this.changes };
  }

  static fromJSON(_schema: Schema, json: { changes: LabelChange[] }) {
    return new HeadingLabelStep(json.changes);
  }
}

Step.jsonID('headingLabels', HeadingLabelStep);

function headingsIn(doc: PMNode): HeadingAt[] {
  const found: HeadingAt[] = [];
  doc.descendants((node, pos, parent, index) => {
    if (node.type.name === 'heading') found.push({ pos, level: Math.max(1, Number(node.attrs.level) || 1) - 1, label: String(node.attrs.numberLabel ?? ''), own: (node.attrs.numberSlot as string | null | undefined) ?? null, text: node.textContent, listed: parent?.type.name === 'listItem' && !index });
    return !node.isTextblock;
  });
  return found;
}

function holdsHeading(doc: PMNode, from: number, to: number): boolean {
  let found = false;
  doc.nodesBetween(Math.max(0, from), Math.min(doc.content.size, Math.max(to, from + 1)), (node) => {
    found ||= node.type.name === 'heading';
    return !found && !node.isTextblock;
  });
  return found || doc.resolve(Math.min(from, doc.content.size)).parent.type.name === 'heading';
}

const touchesHeading = (transactions: readonly Transaction[]) => transactions.some((tr) => tr.steps.some((step, index) => {
  const [before, after] = [tr.docs[index], tr.docs[index + 1] ?? tr.doc];
  if (step instanceof AttrStep) return after.nodeAt(step.pos)?.type.name === 'heading';
  let touched = false;
  step.getMap().forEach((oldStart, oldEnd, newStart, newEnd) => {
    touched ||= holdsHeading(before, oldStart, oldEnd) || holdsHeading(after, newStart, newEnd);
  });
  return touched;
}));

function pairHeadings(transactions: readonly Transaction[], before: OldHeading[], after: HeadingAt[], doc: PMNode): Map<HeadingAt, OldHeading> {
  const mapping = new Mapping();
  transactions.forEach((tr) => mapping.appendMapping(tr.mapping));
  const places = new Map(after.map((heading) => [heading.pos, heading]));
  const pairs = new Map<HeadingAt, OldHeading>();
  const replaced: [HeadingAt, OldHeading][] = [];
  for (const heading of before) {
    const { pos, deleted } = mapping.mapResult(heading.pos + 1, 1);
    const $pos = doc.resolve(pos);
    const place = $pos.depth && $pos.parent.type.name === 'heading' ? places.get($pos.before()) : undefined;
    if (!place || pairs.has(place)) continue;
    if (deleted) replaced.push([place, heading]);
    else pairs.set(place, heading);
  }
  for (const [place, heading] of replaced) if (!pairs.has(place) && place.label === heading.label && place.level === heading.level) pairs.set(place, heading);
  return pairs;
}

function passRestarts(before: OldHeading[], kept: Set<OldHeading>) {
  before.forEach((heading, index) => {
    const { slot, level } = heading;
    if (kept.has(heading) || !slot || 'fixed' in slot || slot.restart === undefined) return;
    for (const next of before.slice(index + 1)) {
      if (!next.slot || 'fixed' in next.slot || next.slot.series !== slot.series || next.level > level) continue;
      if (next.level === level && next.slot.restart === undefined) next.slot = { ...next.slot, restart: slot.restart, ...(slot.mark ? { mark: slot.mark } : {}) };
      return;
    }
  });
}

function decideSlots(after: HeadingAt[], pairs: Map<HeadingAt, OldHeading>, series: HeadingSeries): NumberedHeading[] {
  const slots: NumberedHeading[] = [];
  const automatic = (level: number, preferred?: number): NumberedHeading => {
    const at = preferred !== undefined && series[preferred]?.levels.has(level) ? preferred : series.findIndex(({ levels }) => levels.has(level));
    return at < 0 ? null : { series: at };
  };
  const neighbour = (index: number): NumberedHeading | undefined => {
    const { level } = after[index];
    for (let at = index - 1; at >= 0; at -= 1) if (after[at].level === level && !after[at].listed) return slots[at];
    for (let at = index + 1; at < after.length; at += 1) {
      const known = pairs.get(after[at]);
      if (after[at].level === level && known?.level === level) return known.slot;
    }
    return undefined;
  };
  const created = (index: number): NumberedHeading => {
    const { level, text, listed } = after[index];
    if (listed || hasTypedNumber(text)) return null;
    const near = neighbour(index);
    if (near === undefined) return automatic(level);
    return near && 'series' in near ? automatic(level, near.series) : null;
  };
  after.forEach((heading, index) => {
    const known = pairs.get(heading);
    const slot = known?.slot;
    if (known && known.level === heading.level && (slot || !heading.label)) slots.push(slot ?? null);
    else if (slot) slots.push('fixed' in slot ? slot : automatic(heading.level, slot.series));
    else if (heading.label) slots.push((hasNumber(heading.label) ? automatic(heading.level) : null) ?? { fixed: true });
    else slots.push(created(index));
  });
  return slots;
}

const movedBy = (tr: Transaction, meta: string) => tr.getMeta(meta) ?? (tr.getMeta('appendedTransaction') as Transaction | undefined)?.getMeta(meta);

function headingStep(state: EditorState, changes: LabelChange[]): Transaction | null {
  return changes.length ? state.tr.step(new HeadingLabelStep(changes)).setMeta(numberKey, true).setMeta(SKIP_META, true) : null;
}

function pairedEdit(transactions: readonly Transaction[], old: OldHeading[], after: HeadingAt[], doc: PMNode) {
  const pairs = pairHeadings(transactions, old, after, doc);
  passRestarts(old, new Set([...pairs].filter(([heading, { level }]) => heading.level === level).map(([, heading]) => heading)));
  return pairs;
}

const onlyMoved = (before: HeadingAt[], after: HeadingAt[]) => after.every(({ label, level }) => !label || before.some((heading) => heading.label === label && heading.level === level));

class LiveNumbering {
  private series: HeadingSeries = [];
  private packed = '';
  private replaced = false;
  private own = false;
  private arrived = true;
  private closed = false;
  private pending = new Map<number, string | null>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly live: LiveHeadings;

  constructor(live: LiveHeadings) {
    this.live = live;
  }

  private get store() {
    return this.live.ydoc.getMap<string>(LIVE_STORE);
  }

  private shared(): HeadingSeries | null {
    const packed = this.store.get(LIVE_SERIES);
    if (!packed) return null;
    if (packed !== this.packed) [this.packed, this.series] = [packed, unpackSeries(packed)];
    return this.series;
  }

  private headings(doc: PMNode): HeadingAt[] {
    return headingsIn(doc).map((heading) => (this.pending.has(heading.pos) ? { ...heading, own: this.pending.get(heading.pos) ?? null } : heading));
  }

  private follow(transactions: readonly Transaction[]) {
    this.pending = new Map([...this.pending].flatMap(([pos, own]) => {
      const place = transactions.reduce((at, tr) => {
        const { pos: next, deletedAfter } = tr.mapping.mapResult(at, 1);
        return at < 0 || deletedAfter ? -1 : next;
      }, pos);
      return place < 0 ? [] : [[place, own] as const];
    }));
  }

  decide(transactions: readonly Transaction[], oldState: EditorState, newState: EditorState) {
    const remote = transactions.some((tr) => REMOTE_META.some((meta) => movedBy(tr, meta)));
    const touched = !remote && touchesHeading(transactions);
    this.arrived ||= remote;
    this.own ||= touched || transactions.some((tr) => movedBy(tr, 'y-sync$')?.isUndoRedoOperation);
    const before = touched ? this.headings(oldState.doc) : [];
    if (this.pending.size) this.follow(transactions);
    const series = touched ? this.shared() : null;
    if (!series) return;
    const after = this.headings(newState.doc);
    const slots = readSlots(before, series);
    const labels = writeLabels(before.map(({ level, label }, index) => ({ level, label, slot: slots[index] })), series);
    const old = before.map((heading, index): OldHeading => ({ ...heading, slot: slots[index] }));
    const settled = new Map(old.map((heading, index) => [heading, labels[index]]));
    const pairs = pairedEdit(transactions, old, after, newState.doc);
    if (!pairs.size && after.some(({ label }) => label)) {
      this.replaced = true;
      return;
    }
    const placed = after.map((heading) => {
      const known = pairs.get(heading);
      return known ? { ...heading, label: settled.get(known) ?? '' } : heading;
    });
    const decided = decideSlots(placed, new Map(placed.flatMap((heading, index) => {
      const known = pairs.get(after[index]);
      return known ? [[heading, known] as const] : [];
    })), series);
    const carried = readSlots(after, series);
    const written = writeSlots(after.map((heading, index) => ({ ...heading, slot: !pairs.has(heading) && heading.own ? carried[index] : decided[index] })), series);
    after.forEach(({ pos, own }, index) => {
      if (written[index] !== own) this.pending.set(pos, written[index]);
    });
  }

  private settle(view: EditorView) {
    if (this.closed || !view.editable) return;
    if (view.composing) {
      this.wait(view, SETTLE_DELAY);
      return;
    }
    const headings = headingsIn(view.state.doc);
    const { pending } = this;
    this.pending = new Map();
    let series = this.replaced ? null : this.shared();
    let owned = headings.map(({ pos, own }) => pending.get(pos) ?? own);
    if (!series) {
      if (!headings.some(({ label }) => label)) return;
      const read = readHeadings(headings);
      series = read.series;
      const slots = markRestarts(read.slots);
      owned = writeSlots(headings.map(({ level }, index) => ({ level, own: null, slot: slots[index] })), series);
      this.replaced = false;
      this.store.set(LIVE_SERIES, packSeries(series));
    }
    const slots = readSlots(headings.map(({ level }, index) => ({ level, own: owned[index] })), series);
    const labels = writeLabels(headings.map(({ level, label }, index) => ({ level, label, slot: slots[index] })), series);
    const change = headingStep(view.state, headings.flatMap(({ pos, label, own }, index) => {
      const slot = owned[index] === own ? {} : { slot: owned[index] };
      const renamed = labels[index] === label ? {} : { label: labels[index] || null };
      return 'slot' in slot || 'label' in renamed ? [{ pos, ...slot, ...renamed }] : [];
    }));
    if (change) view.dispatch(change.setMeta('addToHistory', false));
  }

  private wait(view: EditorView, delay: number) {
    this.timer ??= setTimeout(() => {
      this.timer = undefined;
      this.settle(view);
    }, delay);
  }

  private turn() {
    const { ydoc, awareness } = this.live;
    const place = [...(awareness?.getStates().keys() ?? [])].sort((left, right) => left - right).indexOf(ydoc.clientID);
    return Math.min(MAX_TURNS, Math.max(0, place));
  }

  schedule(view: EditorView) {
    if (!this.own && !this.arrived) return;
    const urgent = this.own || !this.store.has(LIVE_SERIES);
    this.own = false;
    this.arrived = false;
    if (urgent) queueMicrotask(() => this.settle(view));
    else this.wait(view, SETTLE_DELAY * (this.turn() + 1));
  }

  open() {
    this.arrived = true;
  }

  close() {
    this.closed = true;
    clearTimeout(this.timer);
  }
}

function livePlugin(live: LiveHeadings) {
  let numbering = new LiveNumbering(live);
  return new Plugin({
    key: numberKey,
    appendTransaction(transactions, oldState, newState) {
      const changes = transactions.filter((tr) => tr.docChanged && !tr.getMeta(numberKey));
      if (changes.length) numbering.decide(changes, oldState, newState);
      return null;
    },
    view(view) {
      numbering = new LiveNumbering(live);
      let editable = view.editable;
      numbering.schedule(view);
      return {
        update(current, before) {
          const opened = current.editable && !editable;
          editable = current.editable;
          if (opened) numbering.open();
          if (opened || current.state.doc !== before.doc) numbering.schedule(current);
        },
        destroy: () => numbering.close(),
      };
    },
  });
}

export const HeadingNumbers = Extension.create<HeadingOptions>({
  name: 'headingNumbers',
  addOptions: () => ({ live: null }),
  addProseMirrorPlugins() {
    if (this.options?.live) return [livePlugin(this.options.live)];
    let known: HeadingSeries = [];
    const renumber = (transactions: readonly Transaction[], oldState: EditorState, newState: EditorState): Transaction | null => {
      const [before, after] = [headingsIn(oldState.doc), headingsIn(newState.doc)];
      if (before.length === after.length && before.every(({ level, label }, index) => after[index].level === level && after[index].label === label)) return null;
      const { slots, series } = readHeadings(before, known);
      const old = before.map((heading, index): OldHeading => ({ ...heading, slot: slots[index] }));
      const pairs = pairedEdit(transactions, old, after, newState.doc);
      known = pairs.size || !after.length || onlyMoved(before, after) ? series : [];
      if (!series.length || !after.length || (!pairs.size && after.some(({ label }) => label))) return null;
      const decided = decideSlots(after, pairs, series);
      const labels = writeLabels(after.map(({ level, label }, index) => ({ level, label, slot: decided[index] })), series);
      const renamed = after.flatMap(({ pos, label }, index) => (labels[index] === label ? [] : [{ pos, label: labels[index] || null }]));
      return headingStep(newState, renamed);
    };
    return [new Plugin({
      key: numberKey,
      appendTransaction(transactions, oldState, newState) {
        const changes = transactions.filter((tr) => tr.docChanged);
        if (!changes.length || changes.every((tr) => tr.getMeta(numberKey))) return null;
        if (changes.some((tr) => REMOTE_META.some((meta) => movedBy(tr, meta)))) return null;
        return touchesHeading(changes) ? renumber(changes, oldState, newState) : null;
      },
    })];
  },
});
