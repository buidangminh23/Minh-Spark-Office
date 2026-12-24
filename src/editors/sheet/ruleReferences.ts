import { AbsoluteRefType, IUniverInstanceService, RANGE_TYPE, UniverInstanceType, isFormulaString, type IDisposable, type IMutationInfo, type IRange, type Injector, type Workbook } from '@univerjs/core';
import { LexerTreeBuilder, deserializeRangeWithSheet, generateStringWithSequence, sequenceNodeType, serializeRange, serializeRangeWithSheet, serializeRangeWithSpreadsheet } from '@univerjs/engine-formula';
import { InsertColCommand, InsertRowCommand, RemoveColCommand, RemoveRowCommand, SheetInterceptorService, type RefRangeService } from '@univerjs/sheets';
import { FormulaRefRangeService } from '@univerjs/sheets-formula';

type Axis = 'row' | 'column';
type Shift = { axis: Axis; at: number; count: number; isInserting: boolean };
type Mutations = { redos: IMutationInfo[]; undos: IMutationInfo[] };
type Changed = { formulas: string[]; ranges: IRange[] }[];
type Rule = { subUnitId: string; ranges: IRange[]; formulas: string[]; isFixed?: boolean };
type Entry = Rule & { unitId: string; apply: (changed: Changed) => Mutations };
type Command = { id: string; params?: object };
type Internals = { _injector: Injector; _refRangeService: RefRangeService };
type SheetLookup = (sheetName: string) => string | undefined;

const COMMANDS: Record<string, { axis: Axis; isInserting: boolean }> = {
  [InsertRowCommand.id]: { axis: 'row', isInserting: true },
  [RemoveRowCommand.id]: { axis: 'row', isInserting: false },
  [InsertColCommand.id]: { axis: 'column', isInserting: true },
  [RemoveColCommand.id]: { axis: 'column', isInserting: false },
};

const spanOf = (range: IRange, axis: Axis) => (axis === 'row' ? { start: range.startRow, end: range.endRow } : { start: range.startColumn, end: range.endColumn });
const withSpan = (range: IRange, axis: Axis, start: number, end: number): IRange => (axis === 'row' ? { ...range, startRow: start, endRow: end } : { ...range, startColumn: start, endColumn: end });

const movedIndex = (index: number, { at, count, isInserting }: Shift): number | null => {
  if (index < at) return index;
  if (isInserting) return index + count;
  return index < at + count ? null : index - count;
};

function movedSpan(start: number, end: number, shift: Shift): { start: number; end: number } | null {
  const next = { start: movedIndex(start, shift) ?? shift.at, end: movedIndex(end, shift) ?? shift.at - 1 };
  return next.end < next.start ? null : next;
}

function relativeDistance(ranges: readonly IRange[], distance: number, shift: Shift): number {
  const { axis, at, count } = shift;
  const edge = shift.isInserting ? at : at + count;
  const votes = new Map<number, number>();
  for (const range of ranges) {
    const { start, end } = spanOf(range, axis);
    const cuts = [start, at, edge, at - distance, edge - distance, end + 1].filter((cut) => cut >= start && cut <= end + 1).sort((a, b) => a - b);
    for (let index = 0; index + 1 < cuts.length; index += 1) {
      const cell = movedIndex(cuts[index], shift);
      const target = movedIndex(cuts[index] + distance, shift);
      if (cell === null || target === null || cuts[index + 1] === cuts[index]) continue;
      votes.set(target - cell, (votes.get(target - cell) ?? 0) + cuts[index + 1] - cuts[index]);
    }
  }
  return [...votes].reduce((best, vote) => (vote[1] > best[1] ? vote : best), [distance, 0])[0];
}

function movedReference(token: string, moves: { cells: Shift | null; isTarget: boolean; shift: Shift; from: readonly IRange[]; anchor: number; nextAnchor: number }): string {
  const { range, sheetName, unitId } = deserializeRangeWithSheet(token);
  const { shift, isTarget, cells, from, anchor, nextAnchor } = moves;
  const still = { ...shift, count: 0 };
  const targetShift = isTarget ? shift : still;
  const isAbsolute = (type: AbsoluteRefType | undefined) => type === AbsoluteRefType.ALL || type === (shift.axis === 'row' ? AbsoluteRefType.ROW : AbsoluteRefType.COLUMN);
  const { start, end } = spanOf(range, shift.axis);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return token;
  const flags = [isAbsolute(range.startAbsoluteRefType), isAbsolute(range.endAbsoluteRefType)];
  const spanned = movedSpan(start, end, targetShift);
  const relative = (index: number) => {
    if (cells && isTarget) return nextAnchor + relativeDistance(from, index - anchor, shift);
    if (cells) return index - anchor + nextAnchor;
    return movedIndex(index, targetShift) ?? shift.at;
  };
  if (flags.every(Boolean) && !spanned) return '#REF!';
  const next = [flags[0] ? (spanned?.start ?? start) : relative(start), flags[1] ? (spanned?.end ?? end) : relative(end)];
  if (next[0] < 0 || next[1] < 0) return '#REF!';
  const moved = withSpan(range, shift.axis, next[0], next[1]);
  if (unitId && sheetName) return serializeRangeWithSpreadsheet(unitId, sheetName, moved);
  return sheetName ? serializeRangeWithSheet(sheetName, moved) : serializeRange(moved);
}

export function movedRule(lexer: LexerTreeBuilder, rule: Rule, shift: Shift, changedSheetId: string, sheetIdOf: SheetLookup): { formulas: string[]; ranges: IRange[] } | null {
  const { axis } = shift;
  const isOnChangedSheet = !rule.isFixed && rule.subUnitId === changedSheetId;
  const ranges = isOnChangedSheet
    ? rule.ranges.flatMap((range) => {
        if (range.rangeType === (axis === 'row' ? RANGE_TYPE.COLUMN : RANGE_TYPE.ROW)) return [range];
        const { start, end } = spanOf(range, axis);
        const span = movedSpan(start, end, shift);
        return span ? [withSpan(range, axis, span.start, span.end)] : [];
      })
    : rule.ranges;
  if (!ranges.length) return null;
  const anchor = spanOf(rule.ranges[0], axis).start;
  const nextAnchor = spanOf(ranges[0], axis).start;
  const formulas = rule.formulas.map((formula) => {
    if (!isFormulaString(formula)) return formula;
    const nodes = lexer.sequenceNodesBuilder(formula);
    if (!nodes) return formula;
    const next = nodes.map((node) => {
      if (typeof node === 'string' || node.nodeType !== sequenceNodeType.REFERENCE) return node;
      const { sheetName } = deserializeRangeWithSheet(node.token);
      const isTarget = (sheetName ? sheetIdOf(sheetName) : rule.subUnitId) === changedSheetId;
      return { ...node, token: movedReference(node.token, { cells: isOnChangedSheet ? shift : null, isTarget, shift, from: rule.ranges, anchor, nextAnchor }) };
    });
    return `=${generateStringWithSequence(next)}`;
  });
  return { formulas, ranges };
}

const shiftOf = (command: Command): { shift: Shift; unitId?: string; subUnitId?: string } | null => {
  const kind = COMMANDS[command.id];
  const { range, unitId, subUnitId } = (command.params ?? {}) as { range?: IRange; unitId?: string; subUnitId?: string };
  if (!kind || !range) return null;
  const { start, end } = spanOf(range, kind.axis);
  return { shift: { ...kind, at: start, count: end - start + 1 }, unitId, subUnitId };
};

const trackers = new WeakMap<Injector, Set<Entry>>();

function entriesOf(injector: Injector): Set<Entry> {
  const known = trackers.get(injector);
  if (known) return known;
  const entries = new Set<Entry>();
  trackers.set(injector, entries);
  injector.get(SheetInterceptorService).interceptCommand({
    getMutations: (command) => {
      const change = shiftOf(command);
      const result: Mutations = { redos: [], undos: [] };
      if (!change?.unitId || !change.subUnitId) return result;
      const { shift, unitId, subUnitId } = change;
      const workbook = injector.get(IUniverInstanceService).getUnit<Workbook>(unitId, UniverInstanceType.UNIVER_SHEET);
      for (const entry of entries) {
        if (entry.unitId !== unitId) continue;
        const next = movedRule(injector.get(LexerTreeBuilder), entry, shift, subUnitId, (name) => workbook?.getSheetBySheetName(name)?.getSheetId());
        if (next && JSON.stringify(next) === JSON.stringify({ formulas: entry.formulas, ranges: entry.ranges })) continue;
        const { redos, undos } = entry.apply(next ? [next] : []);
        result.redos.push(...redos);
        result.undos.unshift(...undos);
      }
      return result;
    },
  });
  return entries;
}

type RangeHandler = Parameters<RefRangeService['registerRefRange']>[1];

function withoutStructureChanges(service: FormulaRefRangeService): FormulaRefRangeService {
  const { _refRangeService } = service as unknown as Internals;
  const guards = new Map<RangeHandler, RangeHandler>();
  const registerRefRange: RefRangeService['registerRefRange'] = (range, handler, unitId, subUnitId) => {
    const guard = guards.get(handler) ?? ((command) => (COMMANDS[command.id] ? { redos: [], undos: [] } : handler(command)));
    guards.set(handler, guard);
    return _refRangeService.registerRefRange(range, guard, unitId, subUnitId);
  };
  return Object.create(service, { _refRangeService: { value: { registerRefRange } } }) as FormulaRefRangeService;
}

function track(service: FormulaRefRangeService, entry: Entry, registration: IDisposable): IDisposable {
  const entries = entriesOf((service as unknown as Internals)._injector);
  entries.add(entry);
  return { dispose: () => { entries.delete(entry); registration.dispose(); } };
}

let isInstalled = false;

export function installRuleReferences() {
  if (isInstalled) return;
  isInstalled = true;
  const { registerRangeFormula, registerFormula } = FormulaRefRangeService.prototype;
  FormulaRefRangeService.prototype.registerRangeFormula = function (unitId, subUnitId, ranges, formulas, apply) {
    if (!ranges.length || !formulas.some((formula) => isFormulaString(formula))) return registerRangeFormula.call(this, unitId, subUnitId, ranges, formulas, apply);
    const registration = registerRangeFormula.call(withoutStructureChanges(this), unitId, subUnitId, ranges, formulas, apply);
    return track(this, { unitId, subUnitId, ranges, formulas, apply }, registration);
  };
  FormulaRefRangeService.prototype.registerFormula = function (unitId, subUnitId, formula, apply) {
    if (!isFormulaString(formula)) return registerFormula.call(this, unitId, subUnitId, formula, apply);
    const registration = registerFormula.call(withoutStructureChanges(this), unitId, subUnitId, formula, apply);
    const ranges = [{ startRow: 0, endRow: 0, startColumn: 0, endColumn: 0 }];
    return track(this, { unitId, subUnitId, ranges, formulas: [formula], isFixed: true, apply: ([changed]) => apply(changed.formulas[0]) }, registration);
  };
}
