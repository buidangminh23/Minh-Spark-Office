import { applyTint, INDEXED_PALETTE } from './xlsxColors';
import { DEFAULT_THEME_COLORS } from './xlsxExtras';
import { BUILT_IN } from './xlsxSystemFormats';
import { quoteSheetName } from './sheetShift';
import { ruleLosses, type RuleLosses } from './ruleLosses';
import { joinBiffRecords, readBiffRecords, type BiffRecord } from './xlsBiff';
import { LINES, PATTERNS, UNDERLINES } from './xlsbStyles';
import { decodeFormula, encodeFormula, type PtgPlace } from './xlsPtg';
import { countedFormula, wordedFormula } from './xlsxRuleFormulas';
import {
  boundsOf, CELL_OPERATORS, CLASSIC_ICON_SETS, DATE_GROUPINGS, DATE_PARTS, DYNAMIC_FILTERS, FILTER_OPERATORS, hasCriteria, hasRules, ICON_SETS, isScale, needsExtension, PERIODS, rangeName, rangesOf, ruleTemplate, shownFilter, templateRule, TEXT_TYPES, THRESHOLD_TYPES,
  type BookRules, type ColumnFilter, type Range, type RuleBlock, type RuleLook, type RuleSide, type SheetFilter, type SheetRule, type SheetRules, type Threshold,
} from './xlsxRuleModel';

const RECORD = {
  begin: 0x809, end: 0x0a, strings: 0xfc, continued: 0x3c, drawings: 0xeb, drawing: 0xec, object: 0x5d, encrypted: 0x2f, sheet: 0x85, palette: 0x92, name: 0x18, externSheet: 0x17, supporting: 0x1ae, dimensions: 0x200, defaultWidth: 0x55,
  filterMode: 0x9b, filterInfo: 0x9d, filter: 0x9e, filter12: 0x87e, more12: 0x87f, block: 0x1b0, rule: 0x1b1, block12: 0x879, rule12: 0x87a, extra: 0x87b, unwritten: 0xffff,
};
const RULE_RECORDS = new Set([RECORD.block, RECORD.rule, RECORD.block12, RECORD.rule12, RECORD.extra, RECORD.unwritten]);
const FILTER_RECORDS = new Set([RECORD.filterMode, RECORD.filterInfo, RECORD.filter, RECORD.filter12, RECORD.more12]);
const VIEW_RECORDS = new Set([0x23e, 0x41, 0x1d, 0xa0, 0x99, 0xe5, 0xef, RECORD.dimensions]);
const AFTER_OBJECTS = new Set([0x866, 0x1c, 0xb0, 0x50, 0x23e]);
const DRAWN_RECORDS = new Set([RECORD.drawing, RECORD.object]);
const NAME_FOLLOWERS = new Set([RECORD.name, 0x894, 0x899, 0x89b, RECORD.externSheet]);
const BIFF8 = 0x600;
const FILTER_NAME = 0x0d;
const LAST_ROW = 0xffff;
const LAST_COLUMN = 0xff;
const LONGEST_TEXT = 255;
const LONGEST_RECORD = 8224;
const MOST_PRIORITIES = 0xffff;
const MOST_BLOCKS = 0x7fff;
const DROP_DOWN = 0x14;
const FILTER_ARROW = 3;
const SHAPES_IN_CLUSTER = 1024;
const MOST_DRAWINGS = 0xfff;
const COUNTED_TYPES = ['duplicateValues', 'uniqueValues', 'aboveAverage', 'top10'];
const MOST_AREAS = 513;
const CLASSIC_RULES = 3;
const NONE = 0xffffffff;
const COLOR_RGB = 2;
const CONDITION = { cell: 1, formula: 2, scale: 3, bar: 4, top: 5, icons: 6 };
const VALUE = { none: 0, small: 2, number: 4, text: 6, logical: 8, blank: 12, filled: 14 };
const PART = { number: 0x2000000, font: 0x4000000, border: 0x10000000, pattern: 0x20000000 };
const IGNORED = { left: 0x400, right: 0x800, top: 0x1000, bottom: 0x2000, pattern: 0x10000, front: 0x20000, back: 0x40000, format: 0x80000 };
const ALL_IGNORED = 0x803fffff;
const ITALIC = 0x02;
const STRIKE = 0x80;
const EXTENDED = { front: 4, back: 5, top: 7, bottom: 8, left: 9, right: 10, text: 13 };

class Bytes {
  private readonly bytes: number[] = [];
  u8(...values: number[]) { for (const value of values) this.bytes.push(value & 0xff); return this; }
  u16(...values: number[]) { for (const value of values) this.u8(value, value >> 8); return this; }
  u32(...values: number[]) { for (const value of values) this.u8(value, value >>> 8, value >>> 16, value >>> 24); return this; }
  float(value: number) { return this.raw(new Uint8Array(Float64Array.of(value).buffer)); }
  raw(values: Iterable<number>) { for (const value of values) this.bytes.push(value); return this; }
  zeros(count: number) { for (let index = 0; index < count; index += 1) this.bytes.push(0); return this; }
  units(text: string) { this.u8(1); for (let index = 0; index < text.length; index += 1) this.u16(text.charCodeAt(index)); return this; }
  area({ top, bottom, left, right }: Range) { return this.u16(top, bottom, left, right); }
  color(value: string) { return this.u32(COLOR_RGB).raw(channels(value)).u8(255); }
  get size() { return this.bytes.length; }
  end() { return Uint8Array.from(this.bytes); }
  record(type: number): BiffRecord { return { type, data: this.end(), at: -1 }; }
}

class Reader {
  readonly body: Uint8Array;
  private readonly view: DataView;
  at = 0;
  constructor(body: Uint8Array) {
    this.body = body;
    this.view = new DataView(body.buffer, body.byteOffset, body.byteLength);
  }
  get left() { return this.body.length - this.at; }
  u8() { return this.view.getUint8(this.at++); }
  u16() { this.at += 2; return this.view.getUint16(this.at - 2, true); }
  i16() { this.at += 2; return this.view.getInt16(this.at - 2, true); }
  u32() { this.at += 4; return this.view.getUint32(this.at - 4, true); }
  i32() { this.at += 4; return this.view.getInt32(this.at - 4, true); }
  float() { this.at += 8; return this.view.getFloat64(this.at - 8, true); }
  bytes(size: number) {
    if (size > this.left) throw new RangeError('Record ends too early');
    this.at += size;
    return this.body.subarray(this.at - size, this.at);
  }
  units(count: number) {
    const wide = this.u8() & 1;
    let text = '';
    for (let index = 0; index < count; index += 1) text += String.fromCharCode(wide ? this.u16() : this.u8());
    return text;
  }
  area(): Range { return { top: this.u16(), bottom: this.u16(), left: this.u16(), right: this.u16() }; }
}

const channels = (color: string) => [1, 3, 5].map((at) => Number.parseInt(color.slice(at, at + 2), 16));
const hexColor = (parts: Iterable<number>) => `#${[...parts].map((part) => part.toString(16).padStart(2, '0')).join('').toUpperCase()}`;
const codeOf = (list: readonly string[], value: string | undefined, fallback: number) => {
  const index = list.indexOf(value ?? '');
  return index > 0 ? index : fallback;
};

type Drawings = { ids: number[]; room: number; clusters: { id: number; shapes: number; added: number; page: number }[] };
type Globals = {
  valid: boolean; palette: string[]; sheets: { name: string; start: number; end: number }[];
  names: { sheet: number; name: string; filter?: Range }[]; drawings: Drawings | null; links: { book: number; first: number; last: number }[]; own: number;
};

function readGlobals(records: readonly BiffRecord[]): Globals {
  const globals: Globals = { valid: false, palette: INDEXED_PALETTE.slice(8).map((color) => `#${color}`), sheets: [], names: [], links: [], own: -1, drawings: { ids: [], room: MOST_DRAWINGS, clusters: [] } };
  if (records[0]?.type !== RECORD.begin || new Reader(records[0].data).u16() !== BIFF8) return globals;
  const starts = new Map(records.map(({ at }, index) => [at, index]));
  let books = 0;
  const read = ({ type, data }: BiffRecord) => {
    const reader = new Reader(data);
    if (type === RECORD.sheet) {
      const start = starts.get(reader.u32()) ?? -1;
      reader.at = 6;
      const name = reader.units(reader.u8());
      let depth = 0;
      let end = start;
      while (end >= 0 && end < records.length) {
        if (records[end].type === RECORD.begin) depth += 1;
        else if (records[end].type === RECORD.end && (depth -= 1) === 0) break;
        end += 1;
      }
      globals.sheets.push({ name, start: records[start]?.type === RECORD.begin ? start : -1, end: Math.min(end, records.length - 1) });
    } else if (type === RECORD.palette) {
      const count = Math.min(reader.u16(), 56);
      for (let index = 0; index < count && reader.left >= 4; index += 1) globals.palette[index] = hexColor(reader.bytes(4).subarray(0, 3));
    } else if (type === RECORD.supporting) {
      if (data.length === 4 && data[2] === 1 && data[3] === 4) globals.own = books;
      books += 1;
    } else if (type === RECORD.externSheet) {
      for (let count = reader.u16(); count > 0 && reader.left >= 6; count -= 1) globals.links.push({ book: reader.u16(), first: reader.i16(), last: reader.i16() });
    } else if (type === RECORD.name) {
      const flags = reader.u16();
      const count = data[3];
      reader.at = 4;
      const size = reader.u16();
      reader.at = 8;
      const sheet = reader.u16();
      reader.at = 14;
      const name = reader.units(count);
      const builtIn = !!(flags & 0x20);
      const filter = builtIn && name.charCodeAt(0) === FILTER_NAME && size >= 11 && (reader.body[reader.at] & 0x1f) === 0x1b;
      if (filter) reader.at += 3;
      globals.names.push({ sheet, name: builtIn ? '' : name, ...(filter && { filter: masked(reader.area()) }) });
    } else if (type === RECORD.drawings && globals.drawings && !globals.drawings.ids.length) globals.drawings = readDrawings(data);
  };
  for (const record of records) {
    if (record.type === RECORD.end) break;
    if (record.type === RECORD.encrypted) return globals;
    try {
      read(record);
    } catch (error) {
      console.warn('A record of the XLS file could not be read:', error);
      if (record.type === RECORD.sheet) globals.sheets.push({ name: '', start: -1, end: -1 });
      if (record.type === RECORD.name) globals.names.push({ sheet: 0, name: '' });
      if (record.type === RECORD.drawings) globals.drawings = null;
    }
  }
  globals.valid = globals.sheets.some(({ start }) => start >= 0);
  return globals;
}

function readDrawings(data: Uint8Array): Drawings | null {
  const reader = new Reader(data);
  reader.at = 10;
  if (new Reader(data.subarray(2)).u16() !== 0xf000 || reader.u16() !== 0xf006) return null;
  const size = reader.u32();
  reader.at += 4;
  const count = reader.u32() - 1;
  reader.at += 8;
  if (count < 0 || size !== 16 + count * 8 || reader.left < count * 8) return null;
  return { room: Math.floor((LONGEST_RECORD - 32) / 8) - count, ids: Array.from({ length: count }, () => { reader.at += 8; return new Reader(data.subarray(reader.at - 8)).u32(); }), clusters: [] };
}

const masked = ({ top, bottom, left, right }: Range): Range => ({ top, bottom, left: left & LAST_COLUMN, right: right & LAST_COLUMN });

function placeOf(globals: Globals, sheet: number): PtgPlace {
  return {
    layout: 'biff8', row: 0, column: 0, names: globals.names.map((item) => (item.sheet === 0 || item.sheet === sheet + 1 ? item.name : '')),
    local: new Set(globals.names.flatMap((item, index) => (item.sheet === sheet + 1 ? [index] : []))),
    sheets: (index) => {
      const link = globals.links[index];
      if (!link || link.book !== globals.own || link.first !== link.last || link.first < 0) return undefined;
      return link.first === sheet ? '' : globals.sheets[link.first] && `${quoteSheetName(globals.sheets[link.first].name)}!`;
    },
  };
}

function nearest(color: string, palette: readonly string[]) {
  const wanted = channels(color);
  let best = 0;
  let distance = Infinity;
  palette.forEach((entry, index) => {
    const own = channels(entry).reduce((sum, part, at) => sum + (part - wanted[at]) ** 2, 0);
    if (own < distance) [best, distance] = [index, own];
  });
  return best + 8;
}

function lookBytes({ font, fill, border, format }: RuleLook, palette: readonly string[]) {
  let flags = ALL_IGNORED;
  const parts = new Bytes();
  const index = (color: string | undefined, automatic: number) => (color ? nearest(color, palette) : automatic);
  if (format) {
    flags = flags - IGNORED.format + PART.number;
    const code = format.code.slice(0, LONGEST_TEXT);
    parts.u16(code.length * 2 + 5, code.length).units(code);
  }
  if (font) {
    flags += PART.font;
    const styles = (font.italic ? ITALIC : 0) | (font.strike ? STRIKE : 0);
    const kept = NONE - (font.italic === undefined ? 0 : ITALIC) - (font.strike === undefined ? 0 : STRIKE);
    const underline = Number(Object.entries(UNDERLINES).find(([, name]) => name === font.underline)?.[0] ?? (font.underline === 'none' ? 0 : 1));
    parts.zeros(64).u32(NONE, styles).u16(font.bold === undefined ? 0xffff : font.bold ? 700 : 400, 0xffff).u8(font.underline ? underline : 0xff, 0, 0, 0);
    parts.u32(font.color ? nearest(font.color, palette) : NONE, 0, kept, 1, font.underline ? 0 : 1, font.bold === undefined ? 1 : 0, 0, 0, 0).u16(1);
  }
  if (border) {
    flags += PART.border;
    for (const side of ['left', 'right', 'top', 'bottom'] as const) if (border[side]) flags -= IGNORED[side];
    const line = (side: RuleSide) => (border[side] ? Math.max(1, LINES.indexOf(border[side].style)) : 0);
    const shade = (side: RuleSide) => (border[side] ? index(border[side].color, 0x40) : 0);
    parts.u16(line('left') | line('right') << 4 | line('top') << 8 | line('bottom') << 12, shade('left') | shade('right') << 7).u32(shade('top') | shade('bottom') << 7);
  }
  if (fill) {
    flags += PART.pattern;
    if (fill.pattern) flags -= IGNORED.pattern;
    if (fill.front) flags -= IGNORED.front;
    if (fill.back) flags -= IGNORED.back;
    parts.u16(Math.max(0, PATTERNS.indexOf(fill.pattern ?? '')) << 10, index(fill.front, 0x40) | index(fill.back, 0x41) << 7);
  }
  return new Bytes().u32(flags).u16(format ? 0x8001 : 0x8000).raw(parts.end());
}

function fullLook(look: RuleLook, palette: readonly string[]) {
  const colors = ([[EXTENDED.front, look.fill?.front], [EXTENDED.back, look.fill?.back], ...(['top', 'bottom', 'left', 'right'] as const).map((side) => [EXTENDED[side], look.border?.[side]?.color] as const), [EXTENDED.text, look.font?.color]] as const)
    .flatMap(([type, color]) => (color ? [[type, color] as const] : []));
  const body = lookBytes(look, palette);
  if (!colors.length) return body.end();
  body.u16(0, 0xffff, 0, colors.length);
  for (const [type, color] of colors) body.u16(type, 20, COLOR_RGB, 0).raw(channels(color)).u8(255).zeros(8);
  return body.end();
}

function readColor(reader: Reader, palette: readonly string[]): string | undefined {
  const type = reader.u32();
  const value = reader.bytes(4);
  const tint = reader.float();
  if (type === COLOR_RGB) return hexColor(value.subarray(0, 3));
  if (type === 1) return paletteColor(new Reader(value).u32(), palette);
  return type === 3 ? `#${applyTint(DEFAULT_THEME_COLORS[value[0]] ?? '000000', tint)}` : undefined;
}

const paletteColor = (index: number, palette: readonly string[]) => (index < 8 ? `#${INDEXED_PALETTE[index]}` : palette[index - 8]);

function readLook(bytes: Uint8Array, palette: readonly string[], sized: boolean): { look: RuleLook; end: number } {
  const reader = new Reader(bytes);
  const flags = reader.u32();
  const more = reader.u16();
  const look: RuleLook = {};
  if (flags & PART.number) {
    if (more & 1) {
      const end = reader.at + reader.u16();
      look.format = { id: 164, code: reader.units(reader.u16()) };
      reader.at = Math.max(end, reader.at);
    } else {
      reader.u8();
      const id = reader.u8();
      const code = BUILT_IN[id];
      if (code) look.format = { id, code };
    }
  }
  if (flags & PART.font) {
    const start = reader.at;
    reader.at = start + 68;
    const styles = reader.u32();
    const weight = reader.u16();
    reader.u16();
    const underline = reader.u8();
    reader.at = start + 80;
    const color = reader.i32();
    reader.u32();
    const kept = reader.u32();
    reader.u32();
    const plainUnderline = reader.u32();
    const plainWeight = reader.u32();
    const shade = color >= 0 ? paletteColor(color, palette) : undefined;
    const font: NonNullable<RuleLook['font']> = {
      ...(!plainWeight && weight <= 1000 && { bold: weight >= 600 }), ...(!(kept & ITALIC) && { italic: !!(styles & ITALIC) }), ...(!(kept & STRIKE) && { strike: !!(styles & STRIKE) }),
      ...(!plainUnderline && UNDERLINES[underline] && { underline: UNDERLINES[underline] }), ...(shade && { color: shade }),
    };
    if (Object.keys(font).length) look.font = font;
    reader.at = start + 118;
  }
  if (flags & 0x8000000) reader.at += 8;
  if (flags & PART.border) {
    const lines = reader.u16();
    const sides = reader.u16();
    const ends = reader.u32();
    const border: NonNullable<RuleLook['border']> = {};
    for (const [side, style, shade] of [['left', lines & 15, sides & 127], ['right', lines >> 4 & 15, sides >> 7 & 127], ['top', lines >> 8 & 15, ends & 127], ['bottom', lines >> 12, ends >> 7 & 127]] as const) {
      const color = paletteColor(shade, palette);
      if (!(flags & IGNORED[side]) && style && LINES[style]) border[side] = { style: LINES[style], ...(color && { color }) };
    }
    if (Object.keys(border).length) look.border = border;
  }
  if (flags & PART.pattern) {
    const pattern = PATTERNS[reader.u16() >> 10];
    const shades = reader.u16();
    const front = flags & IGNORED.front ? undefined : paletteColor(shades & 127, palette);
    const back = flags & IGNORED.back ? undefined : paletteColor(shades >> 7 & 127, palette);
    look.fill = { ...(!(flags & IGNORED.pattern) && pattern && { pattern }), ...(front && { front }), ...(back && { back }) };
  }
  if (flags & 0x40000000) reader.at += 2;
  if (sized && reader.left >= 8) readExtensions(reader, look, palette);
  return { look, end: reader.at };
}

function readExtensions(reader: Reader, look: RuleLook, palette: readonly string[]) {
  reader.at += 6;
  for (let count = reader.u16(); count > 0 && reader.left >= 4; count -= 1) {
    const type = reader.u16();
    const next = reader.at - 2 + reader.u16();
    if (reader.left >= 8 && type >= EXTENDED.front && type <= EXTENDED.text) {
      const kind = reader.u16();
      const tint = reader.i16() / 32767;
      const value = reader.bytes(4);
      const color = kind === COLOR_RGB ? hexColor(value.subarray(0, 3)) : kind === 1 ? paletteColor(value[0], palette) : kind === 3 ? `#${applyTint(DEFAULT_THEME_COLORS[value[0]] ?? '000000', tint)}` : undefined;
      const side = (['top', 'bottom', 'left', 'right'] as const).find((name) => EXTENDED[name] === type);
      if (color && type === EXTENDED.front) look.fill = { ...look.fill, front: color };
      else if (color && type === EXTENDED.back) look.fill = { ...look.fill, back: color };
      else if (color && type === EXTENDED.text) look.font = { ...look.font, color };
      else if (color && side && look.border?.[side]) look.border[side] = { ...look.border[side], color };
    }
    reader.at = Math.max(next, reader.at);
  }
}

type Target = { palette: readonly string[]; losses: RuleLosses; sheet: string; drawings: Drawings | null };
type Encoded = { type: number; compare: number; template: number; parameters: Uint8Array; formulas: Uint8Array[]; look?: RuleLook; body?: Uint8Array };

function thresholdBytes({ type, value }: Threshold, place: PtgPlace): Uint8Array | null {
  const known = codeOf(THRESHOLD_TYPES, type, 1);
  const code = known > 7 ? known - 6 : known;
  if (code === 2 || code === 3) return new Bytes().u8(code).u16(0).end();
  const number = value === undefined || !value.trim() ? 0 : Number(value);
  if (type !== 'formula' && Number.isFinite(number)) return new Bytes().u8(code).u16(0).float(number).end();
  const formula = value ? encodeFormula(value, { ...place, fixed: true }) : null;
  return formula && new Bytes().u8(code).u16(formula.length).raw(formula).end();
}

function scaleBytes(rule: SheetRule, place: PtgPlace): Uint8Array | null {
  const { scale, bar, icons } = rule;
  const thresholds = (scale ?? bar ?? icons)!.thresholds.map((item) => thresholdBytes(item, place));
  if (thresholds.some((item) => item === null)) return null;
  const body = new Bytes();
  const domain = (index: number) => index / (thresholds.length - 1);
  if (scale) {
    body.u8(0, thresholds.length, thresholds.length, 3);
    thresholds.forEach((item, index) => body.raw(item!).float(domain(index)));
    scale.colors.forEach((color, index) => body.float(domain(index)).color(color).float(0));
  } else if (bar) {
    const [min, max] = bar.detail && bar.min === 0 && bar.max === 100 ? [10, 90] : [bar.min, bar.max];
    body.u8(0, bar.hideValue ? 2 : 0, min, max).color(bar.color).float(0);
    for (const item of thresholds) body.raw(item!);
  } else if (icons) {
    body.u8(0, thresholds.length, ICON_SETS.indexOf(icons.set), (icons.hideValue ? 1 : 0) | (icons.reverse ? 4 : 0));
    thresholds.forEach((item, index) => body.raw(item!).u8(icons.thresholds[index].strict ? 0 : 1).u32(0));
  }
  return new Bytes().u16(body.size).raw(body.end()).end();
}

function encodeRule(rule: SheetRule, ranges: readonly Range[], place: PtgPlace): Encoded | null {
  const anchor = { top: place.row, left: place.column };
  const template = ruleTemplate(rule);
  const parameters = (...values: number[]) => { const bytes = new Bytes().u16(...values); return bytes.zeros(16 - bytes.size).end(); };
  if (isScale(rule)) {
    const body = scaleBytes(rule, place);
    return body && { type: rule.scale ? CONDITION.scale : rule.bar ? CONDITION.bar : CONDITION.icons, compare: 0, template, parameters: parameters(), formulas: [], body };
  }
  const base = { compare: 0, template, ...(rule.look && { look: rule.look }) };
  if (rule.type === 'top10') {
    const flags = (rule.bottom ? 0 : 1) | (rule.percent ? 2 : 0);
    const counted = countedFormula(rule, ranges, anchor);
    const formula = counted && encodeFormula(counted, place);
    if (formula) return { ...base, type: CONDITION.formula, parameters: new Bytes().u8(flags).u16(rule.rank ?? 10).zeros(13).end(), formulas: [formula] };
    const body = new Bytes().u16(4).u8(0, flags).u16(rule.rank ?? 10).end();
    return { ...base, type: CONDITION.top, parameters: parameters(), formulas: [], body };
  }
  if (rule.type === 'cellIs') {
    const compare = codeOf(CELL_OPERATORS, rule.operator, 0);
    const formulas = rule.formulas.slice(0, compare < 3 ? 2 : 1).flatMap((formula) => encodeFormula(formula, place) ?? []);
    return compare && formulas.length === (compare < 3 ? 2 : 1) ? { ...base, type: CONDITION.cell, compare, parameters: parameters(), formulas } : null;
  }
  for (const formula of [rule.formulas[0], wordedFormula(rule, anchor), countedFormula(rule, ranges, anchor)]) {
    const encoded = formula && encodeFormula(formula, place);
    if (!encoded) continue;
    const parameter = TEXT_TYPES.includes(rule.type) ? TEXT_TYPES.indexOf(rule.type) : rule.type === 'timePeriod' ? Math.max(0, PERIODS.indexOf(rule.period ?? '')) : rule.deviations ?? 0;
    return { ...base, type: CONDITION.formula, parameters: parameters(parameter), formulas: [encoded] };
  }
  return null;
}

const future = (type: number, area?: Range) => (area ? new Bytes().u16(type, 1).area(area) : new Bytes().u16(type).zeros(10));

function ruleRecord(encoded: Encoded, palette: readonly string[]) {
  const [first, second] = encoded.formulas;
  const body = new Bytes().u8(encoded.type, encoded.compare).u16(first?.length ?? 0, second?.length ?? 0);
  if (encoded.look) body.raw(lookBytes(encoded.look, palette).end());
  else body.zeros(6);
  for (const formula of encoded.formulas) body.raw(formula);
  return body.record(RECORD.rule);
}

function futureRecord(encoded: Encoded, priority: number, stop: boolean, palette: readonly string[]) {
  const [first, second] = encoded.formulas;
  const look = encoded.look && fullLook(encoded.look, palette);
  const body = future(RECORD.rule12).u8(encoded.type, encoded.compare).u16(first?.length ?? 0, second?.length ?? 0).u32(look?.length ?? 0);
  if (look) body.raw(look);
  else body.u16(0);
  for (const formula of encoded.formulas) body.raw(formula);
  return body.u16(0).u8(stop && (!encoded.body || encoded.type === CONDITION.top) ? 3 : 1).u16(priority, encoded.template).u8(16).raw(encoded.parameters).raw(encoded.body ?? []).record(RECORD.rule12);
}

function extraRecord(encoded: Encoded, area: Range, id: number, index: number, priority: number, stop: boolean, palette: readonly string[]) {
  const look = encoded.look && fullLook(encoded.look, palette);
  const body = future(RECORD.extra, area).u32(0).u16(id, index).u8(encoded.compare, encoded.template).u16(priority).u8(stop ? 3 : 1, look ? 1 : 0);
  if (look) body.u32(look.length).raw(look);
  return body.u8(16).raw(encoded.parameters).record(RECORD.extra);
}

const clipped = ({ top, bottom, left, right }: Range) => (top > LAST_ROW || left > LAST_COLUMN ? [] : [{ top, left, bottom: Math.min(bottom, LAST_ROW), right: Math.min(right, LAST_COLUMN) }]);

function measuresRange({ type, scale, bar, icons }: SheetRule) {
  const thresholds = scale?.thresholds ?? bar?.thresholds ?? icons?.thresholds.slice(1) ?? [];
  return COUNTED_TYPES.includes(type) || thresholds.some((item) => item.type !== 'num' && item.type !== 'formula');
}

function blockRecords(blocks: readonly RuleBlock[], place: PtgPlace, target: Target) {
  const groups: BiffRecord[] = [];
  const extras: BiffRecord[] = [];
  const parts = blocks.flatMap(({ sqref, rules }) => {
    const whole = rangesOf(sqref);
    const ranges = whole.flatMap(clipped);
    const anchor = boundsOf(whole);
    const count = Math.ceil(ranges.length / MOST_AREAS);
    return Array.from({ length: count }, (_, index) => ({ rules, anchor, split: count > 1, priorities: [] as number[], ranges: ranges.slice(index * MOST_AREAS, (index + 1) * MOST_AREAS) }));
  });
  const order = parts.flatMap(({ rules, priorities }) => rules.map(({ priority }, index) => ({ priority, index, priorities }))).sort((a, b) => a.priority - b.priority);
  let last = 0;
  for (const { priority, index, priorities } of order) priorities[index] = last = Math.max(priority, last + 1);
  if (last > MOST_PRIORITIES) order.forEach(({ index, priorities }, at) => { priorities[index] = at + 1; });
  let id = 0;
  parts.forEach(({ ranges, rules, anchor, split, priorities }) => {
    const area = boundsOf(ranges);
    const own = { ...place, row: anchor.top, column: anchor.left };
    const where = `${target.sheet}!${rangeName(ranges[0])}`;
    const encoded = rules.flatMap((rule, index) => {
      if (needsExtension(rule)) { target.losses.icons.add(where); return []; }
      const result = (split && measuresRange(rule)) || priorities[index] > MOST_PRIORITIES || id >= MOST_BLOCKS ? null : encodeRule(rule, ranges, own);
      if (!result) { target.losses.rules.add(where); return []; }
      if (rule.bar?.detail) target.losses.bars.add(where);
      return [{ ...result, stop: !!rule.stop, priority: priorities[index] }];
    }).sort((a, b) => a.priority - b.priority);
    if (!encoded.length) return;
    id += 1;
    const classic = encoded.filter(({ body, look }) => !body && !look?.format).slice(0, CLASSIC_RULES);
    const rest = encoded.filter((item) => !classic.includes(item));
    const group = (count: number) => {
      const body = new Bytes().u16(count, 1 | id << 1).area(area).u16(ranges.length);
      for (const range of ranges) body.area(range);
      return body.end();
    };
    if (!classic.length) {
      groups.push(future(RECORD.block12, area).raw(group(rest.length)).record(RECORD.block12), ...rest.map((item) => futureRecord(item, item.priority, item.stop, target.palette)));
      return;
    }
    groups.push(new Bytes().raw(group(classic.length)).record(RECORD.block), ...classic.map((item) => ruleRecord(item, target.palette)));
    classic.forEach((item, index) => extras.push(extraRecord(item, area, id, index, item.priority, item.stop, target.palette)));
    for (const item of rest) extras.push(future(RECORD.extra, area).u32(1).u16(id).record(RECORD.extra), futureRecord(item, item.priority, item.stop, target.palette));
  });
  return [...groups, ...extras];
}

type Operand = { kind: number; sign: number; number?: number; text?: string };

const isPattern = (text: string) => /[*?]/.test(text.replace(/~[~*?]/g, ''));
const escaped = (text: string) => text.replace(/[~*?]/g, '~$&');
const unescaped = (text: string) => text.replace(/~([~*?])/g, '$1');
const isPlain = ({ kind, text }: Operand) => kind === VALUE.blank || kind === VALUE.filled || (kind === VALUE.text && !isPattern(text!));

const operandBytes = ({ kind, sign, number, text }: Operand, future: boolean) => {
  const body = new Bytes().u8(kind, sign);
  if (kind === VALUE.number) return body.float(number ?? 0);
  if (kind !== VALUE.text) return body.zeros(8);
  return body.zeros(future ? 0 : 4).u8(text!.length, isPattern(text!) ? 0 : 1).u16(0).zeros(future ? 4 : 0);
};
const textOperand = (text: string, sign = 2): Operand | null => (text.length > LONGEST_TEXT ? null : text ? { kind: VALUE.text, sign, text } : { kind: VALUE.blank, sign: 2 });

function customOperand({ operator, value }: { operator: string; value: string }): Operand | null {
  const sign = codeOf(FILTER_OPERATORS, operator, 2);
  if (!value.trim() && (sign === 2 || sign === 5)) return { kind: sign === 2 ? VALUE.blank : VALUE.filled, sign };
  const number = value.trim() ? Number(value) : NaN;
  if (!value.trim()) return null;
  return Number.isFinite(number) ? { kind: VALUE.number, sign, number } : textOperand(value, sign);
}

function classicFilter(column: number, flags: number, operands: readonly Operand[]) {
  const simple = flags & 16 ? 0 : operands.reduce((sum, item, index) => sum | (isPlain(item) ? 4 << index : 0), 0);
  const body = new Bytes().u16(column, flags | simple);
  for (let index = 0; index < 2; index += 1) body.raw(operandBytes(operands[index] ?? { kind: VALUE.none, sign: 0 }, false).end());
  for (const { text } of operands) if (text) body.units(text);
  return body.record(RECORD.filter);
}

function futureFilter(column: ColumnFilter, area: Range, shape: { type?: number; code?: number; body?: Uint8Array; operands?: readonly Operand[]; dates?: readonly Bytes[] }) {
  const { type = 0, code = 0, body = new Uint8Array(0), operands = [], dates = [] } = shape;
  const head = future(RECORD.filter12, area).u16(column.column).u32(column.hidden ? 1 : 0, type, code, operands.length, dates.length).u16(8).u32(0, NONE).zeros(16).raw(body);
  const more = [...operands.map((item) => { const bytes = operandBytes(item, true); return item.text ? bytes.units(item.text) : bytes; }), ...dates].map((item) => future(RECORD.more12, area).raw(item.end()).record(RECORD.more12));
  return [head.record(RECORD.filter12), ...more];
}

function columnRecords(column: ColumnFilter, area: Range, target: Target): BiffRecord[] {
  const { values, custom, top, dynamic, color, icon } = column;
  const lost = () => { target.losses.filters.add(target.sheet); return []; };
  if (values) {
    const listed = [...values.texts.filter(Boolean).map((text) => textOperand(escaped(text))), ...(values.blank || values.texts.includes('') ? [textOperand('')] : [])];
    const operands = listed.filter((item) => item !== null);
    if (operands.length < listed.length) lost();
    const dates = values.dates.map((date) => new Bytes().u16(date.year, date.month ?? 1).u32(date.day ?? 1).u16(date.hour ?? 0, date.minute ?? 0, date.second ?? 0, 0).u32(0, Math.max(0, DATE_GROUPINGS.indexOf(date.grouping))));
    if (!operands.length && !dates.length) return [];
    if (operands.length > 2 || dates.length || column.hidden) return futureFilter(column, area, { operands, dates });
    return [classicFilter(column.column, 1, operands)];
  }
  if (custom?.items.length) {
    const operands = custom.items.map(customOperand).filter((item) => item !== null);
    if (operands.length < custom.items.length) return lost();
    return column.hidden && !(custom.and && operands.length > 1) ? futureFilter(column, area, { operands }) : [classicFilter(column.column, custom.and ? 0 : 1, operands)];
  }
  if (top) {
    if (top.value < 1 || top.value > 500) return lost();
    const operands: Operand[] = top.limit === undefined ? [] : [{ kind: VALUE.number, sign: top.bottom ? 3 : 6, number: top.limit }];
    return [classicFilter(column.column, 16 | (top.bottom ? 0 : 32) | (top.percent ? 64 : 0) | Math.round(top.value) << 7, operands)];
  }
  if (dynamic) {
    const code = DYNAMIC_FILTERS[dynamic.type];
    if (!code) return lost();
    const average = code < 3;
    const operands: Operand[] = dynamic.value === undefined ? [{ kind: VALUE.filled, sign: 5 }] : [{ kind: VALUE.number, sign: average ? (code === 1 ? 4 : 1) : 6, number: dynamic.value }];
    if (dynamic.limit !== undefined) operands.push({ kind: VALUE.number, sign: 1, number: dynamic.limit });
    return futureFilter(column, area, { code, operands });
  }
  if (color) return futureFilter(column, area, { type: color.font ? 2 : 1, body: fullLook(color.look, target.palette) });
  if (icon) {
    const set = ICON_SETS.indexOf(icon.set);
    if (set >= CLASSIC_ICON_SETS || (set >= 0 && icon.index === undefined)) return lost();
    return futureFilter(column, area, { type: 3, body: new Bytes().u32(set < 0 ? NONE : set, set < 0 ? NONE : icon.index!).end() });
  }
  return [];
}

function filterRecords(filter: SheetFilter, area: Range, target: Target) {
  if (filter.columns.some(({ column }) => column > area.right - area.left)) target.losses.filters.add(target.sheet);
  const columns = [...filter.columns].sort((a, b) => a.column - b.column).filter(({ column }) => column <= area.right - area.left).flatMap((column) => columnRecords(column, area, target));
  return [...(columns.length ? [new Bytes().record(RECORD.filterMode)] : []), new Bytes().u16(area.right - area.left + 1).record(RECORD.filterInfo), ...columns];
}

function depthsOf(records: readonly BiffRecord[]) {
  let depth = 0;
  return records.map(({ type }) => {
    if (type === RECORD.begin) depth += 1;
    const own = depth;
    if (type === RECORD.end) depth -= 1;
    return own;
  });
}

function keptBlocks(source: readonly BiffRecord[], blocks: readonly RuleBlock[], place: PtgPlace, target: Target): BiffRecord[] | null {
  const losses = ruleLosses();
  const records = blockRecords(blocks, place, { ...target, losses });
  const kept = records.length ? [] : readBlocks(source, { place, palette: target.palette, sheet: target.sheet });
  const held = new Set(blocks.flatMap(({ sqref, rules }) => {
    const first = rangesOf(sqref).flatMap(clipped)[0];
    return first && kept.some((block) => rangesOf(block.sqref).some((range) => rangeName(range) === rangeName(first)) && block.rules.length >= rules.length) ? [`${target.sheet}!${rangeName(first)}`] : [];
  }));
  for (const kind of ['rules', 'icons', 'bars'] as const) for (const where of losses[kind]) if (!held.has(where)) target.losses[kind].add(where);
  return records.length ? records : null;
}

const EMPTY_DRAWING = 80;
const isEmptyDrawing = ({ type, data }: BiffRecord) => type === RECORD.drawing && data.length === EMPTY_DRAWING && new Reader(data.subarray(16)).u32() === 1;
const officeRecord = (head: number, type: number, body: Bytes) => new Bytes().u16(head, type).u32(body.size).raw(body.end());
const isArrow = ({ type, data }: BiffRecord) => type === RECORD.object && data.length > 60 && data[4] === DROP_DOWN && data[22] === 0x0c && data[46] === 0x13 && data[57] === FILTER_ARROW;

function arrowColumns(source: readonly BiffRecord[], row: number): number[] | null {
  const columns: number[] = [];
  for (const [index, record] of source.entries()) {
    if (!isArrow(record)) continue;
    const drawing = source[index - 1];
    const at = drawing?.type === RECORD.drawing ? drawing.data.findIndex((_, place, data) => data[place] === 0x10 && data[place + 1] === 0xf0 && data[place + 2] === 18 && !data[place + 3] && !data[place - 1] && !data[place - 2]) : -1;
    if (at < 0 || drawing.data.length < at + 24) return null;
    const anchor = new Reader(drawing.data.subarray(at + 8));
    const column = anchor.u16();
    anchor.at += 2;
    if (anchor.u16() === row) columns.push(column);
  }
  return columns.sort((a, b) => a - b);
}

function drawnShapes(drawn: readonly BiffRecord[]): number | null {
  if (!drawn.length || (drawn.length === 1 && isEmptyDrawing(drawn[0]))) return drawn.length;
  return drawn.length % 2 === 0 && drawn.every((record, index) => (index % 2 ? isArrow(record) : record.type === RECORD.drawing)) ? drawn.length / 2 + 1 : null;
}

function growingDrawing(drawn: readonly BiffRecord[], ids: readonly number[]) {
  if (drawn.some(isArrow) || drawn[0]?.type !== RECORD.drawing || drawn[0].data.length < 40) return null;
  const parts = drawn.filter(({ type }) => type === RECORD.drawing);
  const size = parts.reduce((sum, { data }) => sum + data.length, 0);
  const reader = new Reader(drawn[0].data);
  if (reader.u16() !== 0x0f || reader.u16() !== 0xf002 || reader.u32() !== size - 8) return null;
  const id = reader.u16() >> 4;
  if (reader.u16() !== 0xf008 || reader.u32() !== 8 || !ids.includes(id)) return null;
  const count = reader.u32();
  reader.at += 4;
  if (reader.u16() !== 0x0f || reader.u16() !== 0xf003 || reader.u32() !== size - 32) return null;
  const objects = drawn.filter(({ type, data }) => type === RECORD.object && data.length > 8).map(({ data }) => new Reader(data.subarray(6)).u16());
  const grown = (shapes: number, bytes: number, last: number) => {
    const data = drawn[0].data.slice();
    data.set(new Bytes().u32(size - 8 + bytes).end(), 4);
    data.set(new Bytes().u32(count + shapes, last).end(), 16);
    data.set(new Bytes().u32(size - 32 + bytes).end(), 28);
    return { ...drawn[0], data };
  };
  return { id, object: Math.max(0, ...objects), grown };
}

type Arrows = { added: BiffRecord[]; head?: BiffRecord };

function arrowRecords(source: readonly BiffRecord[], filter: SheetFilter, area: Range, target: Target): Arrows {
  const state = new Map(filter.columns.map((column) => [column.column + area.left, column]));
  const wanted = Array.from({ length: area.right - area.left + 1 }, (_, index) => area.left + index).filter((column) => !state.get(column)?.hidden);
  if (arrowColumns(source, area.top)?.join() === wanted.join()) return { added: [] };
  const { drawings } = target;
  const drawn = source.filter(({ type }) => type === RECORD.drawing || type === RECORD.object);
  const replaced = drawnShapes(drawn);
  const base = drawings && replaced === null ? growingDrawing(drawn, drawings.ids) : null;
  if (!drawings || !wanted.length || (replaced === null && (!base || base.object + wanted.length > MOST_BLOCKS)) || Math.max(0, ...drawings.ids) + drawings.clusters.length >= MOST_DRAWINGS || drawings.clusters.length >= drawings.room) {
    if (wanted.length) target.losses.arrows.add(target.sheet);
    return { added: [] };
  }
  const id = base?.id ?? Math.max(0, ...drawings.ids) + drawings.clusters.length + 1;
  const first = (drawings.ids.length + drawings.clusters.length + 1) * SHAPES_IN_CLUSTER;
  drawings.clusters.push({ id, shapes: wanted.length + 1, added: wanted.length + (base ? 0 : 1 - replaced!), page: base || replaced ? 0 : 1 });
  const options = [0x7f, 0x01040104, 0xbf, 0x00080008, 0x1ff, 0x00080000, 0x3bf, 0x00020000];
  const shapes = wanted.map((column, index) => {
    const own = state.get(column);
    const settings = new Bytes();
    for (let at = 0; at < options.length; at += 2) settings.u16(options[at]).u32(options[at + 1]);
    const anchor = new Bytes().u16(1, column, 0, area.top, 0, Math.min(column + 1, LAST_COLUMN), 0, Math.min(area.top + 1, LAST_ROW), 0);
    const shape = officeRecord(0x0f, 0xf004, new Bytes().raw(officeRecord(0x0c92, 0xf00a, new Bytes().u32(first + index + 1, 0xa00)).end()).raw(officeRecord(0x43, 0xf00b, settings).end())
      .raw(officeRecord(0, 0xf010, anchor).end()).raw(officeRecord(0, 0xf011, new Bytes()).end()));
    const object = new Bytes().u16(0x15, 18, DROP_DOWN, (base?.object ?? 0) + index + 1, 0x2101).zeros(12).u16(0x0c, 20).u32(0).u16(0, 0, 0, 1, 10, 0, 16, 1).u16(0x13, 16, 0, 0, 0, FILTER_ARROW << 8 | 1, 0, own && hasCriteria({ ref: '', columns: [own] }) ? 10 : 2, 20, 100).u32(0);
    return { shape, object };
  });
  const patriarch = officeRecord(0x0f, 0xf004, new Bytes().raw(officeRecord(1, 0xf009, new Bytes().zeros(16)).end()).raw(officeRecord(2, 0xf00a, new Bytes().u32(first, 5)).end()));
  const size = shapes.reduce((sum, { shape }) => sum + shape.size, 0);
  const total = size + patriarch.size;
  const head = new Bytes().u16(0x0f, 0xf002).u32(total + 24).raw(officeRecord(id << 4, 0xf008, new Bytes().u32(shapes.length + 1, first + shapes.length)).end()).u16(0x0f, 0xf003).u32(total).raw(patriarch.end());
  const added = shapes.flatMap(({ shape, object }, index) => [(index || base ? shape : head.raw(shape.end())).record(RECORD.drawing), object.record(RECORD.object)]);
  return base ? { added, head: base.grown(shapes.length, size, first + shapes.length) } : { added };
}

function withDrawings(head: BiffRecord[], { ids, clusters }: Drawings): BiffRecord[] {
  if (!clusters.length) return head;
  const at = head.findIndex(({ type }) => type === RECORD.drawings);
  const known = at < 0 ? null : head[at].data;
  const old = known && new Reader(known.subarray(16));
  const more = clusters.reduce((sum, { added }) => sum + added, 0);
  const count = ids.length + clusters.length + 1;
  const last = (count - 1) * SHAPES_IN_CLUSTER + clusters.at(-1)!.shapes;
  const [highest, , saved, pages] = old ? [old.u32(), old.u32(), old.u32(), old.u32()] : [0, 0, 0, 0];
  const table = new Bytes().u32(Math.max(highest, last), count, saved + more, pages + clusters.reduce((sum, { page }) => sum + page, 0)).raw(known?.subarray(32, 32 + ids.length * 8) ?? []);
  for (const { id, shapes } of clusters) table.u32(id, shapes);
  const rest = known?.subarray(32 + ids.length * 8) ?? new Bytes().raw(officeRecord(0x33, 0xf00b, new Bytes().u16(0xbf).u32(0x80008).u16(0x181).u32(0x8000041).u16(0x1c0).u32(0x8000040)).end())
    .raw(officeRecord(0x40, 0xf11e, new Bytes().u32(0x800000d, 0x800000c, 0x8000017, 0x100000f7)).end()).end();
  const size = known ? new Reader(known.subarray(4)).u32() + clusters.length * 8 : table.size + 8 + rest.length;
  const group = { ...new Bytes().u16(0x0f, 0xf000).u32(size).raw(officeRecord(0, 0xf006, table).end()).raw(rest).record(RECORD.drawings), at: at < 0 ? -1 : head[at].at };
  if (known) {
    const next = head[at + 1]?.type === RECORD.drawings ? RECORD.drawings : RECORD.continued;
    const spilled = group.data.length > LONGEST_RECORD ? [{ type: next, data: group.data.subarray(LONGEST_RECORD), at: -1 }] : [];
    return [...head.slice(0, at), { ...group, data: group.data.subarray(0, LONGEST_RECORD) }, ...spilled, ...head.slice(at + 1)];
  }
  const place = head.findIndex(({ type }) => type === RECORD.strings);
  const before = place < 0 ? head.length - 1 : place;
  return [...head.slice(0, before), group, ...head.slice(before)];
}

function ruledSheet(source: readonly BiffRecord[], rules: SheetRules, place: PtgPlace, target: Target): BiffRecord[] {
  const filter = shownFilter(rules);
  const area = filter && rangesOf(filter.ref).flatMap(clipped)[0];
  const depths = depthsOf(source);
  const outer = (index: number, types: ReadonlySet<number>) => depths[index] === 1 && types.has(source[index].type);
  const formats = rules.blocks.length ? keptBlocks(source.filter((_, index) => depths[index] === 1), rules.blocks, place, target) : null;
  const filters = filter && area ? filterRecords(filter, area, target) : null;
  let formatAt = source.findIndex((_, index) => outer(index, RULE_RECORDS));
  if (formatAt < 0) source.forEach((_, index) => { if (outer(index, VIEW_RECORDS)) formatAt = index + 1; });
  let filterAt = source.findIndex((_, index) => outer(index, FILTER_RECORDS));
  if (filterAt < 0) filterAt = source.findIndex((_, index) => outer(index, new Set([RECORD.dimensions])));
  if (formatAt < 0 || filterAt < 0) throw new Error('XLS worksheet has no dimensions');
  const arrows = filter && area ? arrowRecords(source.filter((_, index) => depths[index] === 1), filter, area, target) : { added: [] };
  const drawingAt = arrows.head ? source.findIndex((_, index) => outer(index, DRAWN_RECORDS)) : -1;
  const arrowAt = source.findIndex((_, index) => index >= filterAt && outer(index, AFTER_OBJECTS));
  return source.flatMap((record, index) => [
    ...(index === filterAt ? filters ?? [] : []), ...(index === (arrowAt < 0 ? source.length - 1 : arrowAt) ? arrows.added : []), ...(index === formatAt ? formats ?? [] : []),
    ...((filters && outer(index, FILTER_RECORDS)) || (formats && outer(index, RULE_RECORDS)) || (arrows.added.length && !arrows.head && outer(index, DRAWN_RECORDS)) ? [] : [index === drawingAt ? arrows.head! : record]),
  ]);
}

function filterNames(head: BiffRecord[], globals: Globals, wanted: ReadonlyMap<number, Range>): BiffRecord[] {
  const missing = [...wanted].filter(([sheet]) => !globals.names.some((name) => name.filter && name.sheet === sheet + 1));
  let records = head.map((record) => {
    if (record.type !== RECORD.name) return record;
    const reader = new Reader(record.data);
    const flags = reader.u16();
    reader.at = 8;
    const area = wanted.get(reader.u16() - 1);
    if (!area || !(flags & 0x20) || record.data[record.data.length - 12] !== FILTER_NAME || record.data[record.data.length - 11] !== 0x3b) return record;
    return { ...record, data: Uint8Array.from([...record.data.subarray(0, record.data.length - 8), ...new Bytes().area(area).end()]) };
  });
  if (!missing.length) return records;
  const links = [...globals.links];
  let { own } = globals;
  const extern = records.findIndex(({ type }) => type === RECORD.externSheet);
  if (own < 0) {
    own = records.filter(({ type }) => type === RECORD.supporting).length;
    const at = extern >= 0 ? extern : records.findLastIndex(({ type }) => type === RECORD.sheet) + 1;
    records = [...records.slice(0, at), new Bytes().u16(globals.sheets.length).u8(1, 4).record(RECORD.supporting), ...records.slice(at)];
  }
  const added = missing.map(([sheet, area]) => {
    let link = links.findIndex(({ book, first, last }) => book === own && first === sheet && last === sheet);
    if (link < 0) link = links.push({ book: own, first: sheet, last: sheet }) - 1;
    return new Bytes().u16(0x21).u8(0, 1).u16(11, 0, sheet + 1).zeros(4).u8(0, FILTER_NAME, 0x3b).u16(link).area(area).record(RECORD.name);
  });
  const table = new Bytes().u16(links.length);
  for (const { book, first, last } of links) table.u16(book, first, last);
  const place = records.findIndex(({ type }) => type === RECORD.externSheet);
  if (place >= 0) records = records.map((record, index) => (index === place ? table.record(RECORD.externSheet) : record));
  else {
    const at = records.findLastIndex(({ type }) => type === RECORD.supporting) + 1;
    records = [...records.slice(0, at), table.record(RECORD.externSheet), ...records.slice(at)];
  }
  const at = records.findLastIndex(({ type }) => NAME_FOLLOWERS.has(type)) + 1;
  return [...records.slice(0, at), ...added, ...records.slice(at)];
}

export function writeXlsRules(stream: Uint8Array, rules: BookRules, losses: RuleLosses): Uint8Array {
  const records = readBiffRecords(stream);
  const globals = readGlobals(records);
  if (!globals.valid || !rules.size) return stream;
  const result: BiffRecord[][] = [];
  const filters = new Map<number, Range>();
  let from = records.findIndex(({ type }) => type === RECORD.end) + 1;
  const parts = globals.sheets.map((sheet, index) => ({ ...sheet, index })).filter(({ start }) => start >= from).sort((a, b) => a.start - b.start);
  const head = records.slice(0, from);
  for (const { name, start, end, index } of parts) {
    const own = rules.get(name);
    if (start < from || !own || !hasRules(own)) continue;
    result.push(records.slice(from, start));
    const source = records.slice(start, end + 1);
    try {
      result.push(ruledSheet(source, own, placeOf(globals, index), { palette: globals.palette, losses, sheet: name, drawings: globals.drawings }));
      const filter = shownFilter(own);
      const area = filter && rangesOf(filter.ref).flatMap(clipped)[0];
      if (area) filters.set(index, area);
      if (own.filter ? own.tables.length : own.tables.length > 1) losses.tables.add(name);
    } catch (error) {
      console.warn(`Rules of ${name} could not be written:`, error);
      if (own.blocks.length) losses.rules.add(name);
      if (shownFilter(own)) losses.filters.add(name);
      result.push(source);
    }
    from = end + 1;
  }
  try {
    const named = filterNames(head, globals, filters);
    return joinBiffRecords([globals.drawings ? withDrawings(named, globals.drawings) : named, ...result, records.slice(from)].flat());
  } catch (error) {
    if (!filters.size) throw error;
    console.warn('Filters of the XLS file could not be written:', error);
    for (const index of filters.keys()) losses.filters.add(globals.sheets[index].name);
    return writeXlsRules(stream, new Map([...rules].map(([name, { blocks }]) => [name, { blocks, tables: [] }])), losses);
  }
}

type Draft = Omit<SheetRule, 'priority'> & { priority?: number };
type Context = { place: PtgPlace; palette: readonly string[]; losses?: RuleLosses; sheet: string };

const literalOf = (formula: string | undefined) => /"((?:[^"]|"")*)"/.exec(formula ?? '')?.[1].replaceAll('""', '"');

function rankedRule(reader: Reader): Draft {
  const flags = reader.u8();
  return { type: 'top10', formulas: [], rank: reader.u16(), ...(!(flags & 1) && { bottom: true }), ...(flags & 2 && { percent: true }) };
}

function describedRule(type: number, compare: number, template: number, parameters: Uint8Array | undefined, formulas: readonly (string | null)[]): Draft | null {
  const known = formulas.filter((formula) => formula !== null);
  if (known.length < formulas.length || (!known.length && type < 3)) return null;
  if (type === CONDITION.cell) return CELL_OPERATORS[compare] ? { type: 'cellIs', operator: CELL_OPERATORS[compare], formulas: known } : null;
  const shown = templateRule(template, parameters ? new Reader(parameters).u16() : 0);
  if (shown.type === 'top10' && parameters) return rankedRule(new Reader(parameters));
  if (['cellIs', 'colorScale', 'dataBar', 'iconSet', 'top10'].includes(shown.type)) return { type: 'expression', formulas: known };
  const text = TEXT_TYPES.includes(shown.type) ? literalOf(known[0]) : undefined;
  return { ...shown, formulas: ['duplicateValues', 'uniqueValues', 'aboveAverage'].includes(shown.type) ? [] : known, ...(text !== undefined && { text }) };
}

function readThreshold(reader: Reader, place: PtgPlace): Threshold {
  const type = THRESHOLD_TYPES[reader.u8()] || 'num';
  const size = reader.u16();
  if (size) {
    const value = decodeFormula(reader.bytes(size), place);
    if (!value) throw new Error('Unreadable threshold');
    return { type, value };
  }
  return type === 'min' || type === 'max' ? { type } : { type, value: String(reader.float()) };
}

function readScale(type: number, reader: Reader, { place, palette }: Context): Draft {
  reader.at += 3;
  if (type === CONDITION.scale) {
    const count = reader.u8();
    reader.at += 2;
    const thresholds = Array.from({ length: count }, () => { const item = readThreshold(reader, place); reader.float(); return item; });
    const colors = Array.from({ length: count }, () => { reader.float(); return readColor(reader, palette) ?? '#000000'; });
    return { type: 'colorScale', formulas: [], scale: { thresholds, colors } };
  }
  if (type === CONDITION.bar) {
    const flags = reader.u8();
    const [min, max] = [reader.u8(), reader.u8()];
    const color = readColor(reader, palette) ?? '#638EC6';
    return { type: 'dataBar', formulas: [], bar: { thresholds: [readThreshold(reader, place), readThreshold(reader, place)], color, min, max, ...(flags & 2 && { hideValue: true }) } };
  }
  const count = reader.u8();
  const set = ICON_SETS[reader.u8()] ?? '3TrafficLights1';
  const flags = reader.u8();
  const thresholds = Array.from({ length: count }, () => {
    const item = readThreshold(reader, place);
    const strict = !reader.u8();
    reader.u32();
    return { ...item, ...(strict && { strict }) };
  });
  return { type: 'iconSet', formulas: [], icons: { set, thresholds, ...(flags & 4 && { reverse: true }), ...(flags & 1 && { hideValue: true }) } };
}

function readFutureRule(data: Uint8Array, context: Context): SheetRule | null {
  const reader = new Reader(data);
  reader.at = 12;
  const [type, compare] = [reader.u8(), reader.u8()];
  const sizes = [reader.u16(), reader.u16()];
  const size = reader.u32();
  const look = size ? readLook(reader.bytes(size), context.palette, true).look : undefined;
  if (!size) reader.at += 2;
  const formulas = sizes.filter(Boolean).map((count) => decodeFormula(reader.bytes(count), context.place));
  reader.bytes(reader.u16());
  const flags = reader.u8();
  const priority = reader.u16();
  const template = reader.u16();
  const parameters = reader.bytes(reader.u8());
  let draft: Draft | null;
  if (type === CONDITION.top) {
    reader.at += 3;
    draft = rankedRule(reader);
  } else draft = type >= CONDITION.scale ? readScale(type, reader, context) : describedRule(type, compare, template, parameters, formulas);
  return draft && { ...draft, priority, ...(flags & 2 && { stop: true }), ...(look && type !== CONDITION.scale && type !== CONDITION.bar && type !== CONDITION.icons && { look }) };
}

type Found = { block: RuleBlock; place: PtgPlace; rules: { type: number; compare: number; look?: RuleLook; formulas: (string | null)[]; rule: SheetRule | null }[]; area: Range };

function readFound(reader: Reader, place: PtgPlace): { id: number; found: Found } {
  reader.u16();
  const id = reader.u16() >> 1;
  const area = reader.area();
  const ranges = Array.from({ length: Math.min(reader.u16(), Math.floor(reader.left / 8)) }, () => reader.area());
  return { id, found: { area, rules: [], block: { sqref: (ranges.length ? ranges : [area]).map(rangeName).join(' '), rules: [] }, place: { ...place, row: area.top, column: area.left } } };
}

function readExtra(reader: Reader, found: Found, context: Context) {
  const entry = found.rules[reader.u16()];
  const compare = reader.u8();
  const template = reader.u8();
  const priority = reader.u16();
  const flags = reader.u8();
  const size = reader.u8() ? reader.u32() : 0;
  const look = size ? readLook(reader.bytes(size), context.palette, true).look : undefined;
  const parameters = reader.left > 1 ? reader.bytes(Math.min(reader.u8(), reader.left)) : undefined;
  if (!entry) return;
  const draft = describedRule(entry.type, entry.type === CONDITION.cell ? compare || entry.compare : 0, template, parameters, entry.formulas);
  const shown = look && Object.keys(look).length ? look : entry.look;
  entry.rule = draft && { ...draft, priority, ...(flags & 2 && { stop: true }), ...(shown && { look: shown }) };
}

function readBlocks(records: readonly BiffRecord[], context: Context): RuleBlock[] {
  const groups = new Map<number, Found>();
  const order: Found[] = [];
  let found: Found | undefined;
  let count = 0;
  const lost = () => context.losses?.rules.add(`${context.sheet}!${found?.block.sqref.split(' ')[0] ?? ''}`);
  for (const { type, data } of records) {
    const reader = new Reader(data);
    if (type === RECORD.extra) found = undefined;
    try {
      if (type === RECORD.block || type === RECORD.block12) {
        found = undefined;
        if (type === RECORD.block12) reader.at = 12;
        const next = readFound(reader, context.place);
        found = next.found;
        if (next.id) groups.set(next.id, found);
        order.push(found);
      } else if (type === RECORD.rule && found) {
        const [kind, compare, first, second] = [reader.u8(), reader.u8(), reader.u16(), reader.u16()];
        const { look, end } = readLook(data.subarray(6), context.palette, false);
        reader.at = 6 + end;
        const formulas = [first, second].filter(Boolean).map((size) => decodeFormula(reader.bytes(size), found!.place));
        const draft = describedRule(kind, compare, kind === CONDITION.cell ? 0 : 1, undefined, formulas);
        count += 1;
        const shown = Object.keys(look).length ? look : undefined;
        found.rules.push({ type: kind, compare, formulas, ...(shown && { look: shown }), rule: draft && { ...draft, priority: count, stop: true, ...(shown && { look: shown }) } });
      } else if (type === RECORD.rule12 && found) {
        const rule = readFutureRule(data, { ...context, place: found.place });
        if (rule) found.rules.push({ type: 0, compare: 0, formulas: [], rule });
        else lost();
      } else if (type === RECORD.extra) {
        reader.at = 12;
        const extended = reader.u32();
        found = groups.get(reader.u16());
        if (!extended && found) readExtra(reader, found, context);
      }
    } catch (error) {
      console.warn('A conditional format of the XLS file could not be read:', error);
      if (type === RECORD.rule) found?.rules.push({ type: 0, compare: 0, formulas: [], rule: null });
      lost();
    }
  }
  return order.flatMap((item) => {
    found = item;
    if (item.rules.some(({ rule }) => !rule)) lost();
    const rules = item.rules.flatMap(({ rule }) => rule ?? []);
    return rules.length ? [{ sqref: item.block.sqref, rules }] : [];
  });
}

function readOperand(reader: Reader, future: boolean): Operand & { length: number; plain?: boolean } {
  const [kind, sign] = [reader.u8(), reader.u8()];
  const value = new Reader(reader.bytes(8));
  if (kind === VALUE.number) return { kind, sign, number: value.float(), length: 0 };
  if (kind === VALUE.small) {
    const raw = value.i32();
    const whole = raw & 2 ? raw >> 2 : new Reader(new Bytes().u32(0, raw & ~3).end()).float();
    return { kind: VALUE.number, sign, number: raw & 1 ? whole / 100 : whole, length: 0 };
  }
  if (kind === VALUE.logical) return { kind, sign, text: value.body[1] ? '' : value.body[0] ? 'TRUE' : 'FALSE', length: 0 };
  const at = future ? 0 : 4;
  return { kind, sign, length: kind === VALUE.text ? value.body[at] : 0, plain: kind === VALUE.text && value.body[at + 1] === 1 };
}

const readText = (reader: Reader, { length, plain, ...item }: ReturnType<typeof readOperand>): Operand => {
  if (item.kind !== VALUE.text) return item;
  const text = length ? reader.units(length) : '';
  return { ...item, text: plain && isPattern(text) ? escaped(text) : text };
};

const operandValue = ({ kind, number, text }: Operand) => (kind === VALUE.blank || kind === VALUE.filled ? ' ' : kind === VALUE.number ? String(number) : text ?? '');
const customOf = (operands: readonly Operand[], and: boolean): ColumnFilter['custom'] => ({
  ...(and && { and }), items: operands.map((item) => ({ operator: item.kind === VALUE.filled ? 'notEqual' : FILTER_OPERATORS[item.sign] || 'equal', value: operandValue(item) })),
});

function valuesOf(operands: readonly Operand[], dates: NonNullable<ColumnFilter['values']>['dates'] = []): ColumnFilter['values'] {
  return { ...(operands.some(({ kind }) => kind === VALUE.blank) && { blank: true }), texts: operands.filter(({ kind }) => kind !== VALUE.blank).map((item) => (item.kind === VALUE.text ? unescaped(operandValue(item)) : operandValue(item))), dates };
}

function readClassicFilter(data: Uint8Array): ColumnFilter {
  const reader = new Reader(data);
  const column = reader.u16();
  const flags = reader.u16();
  const operands = [readOperand(reader, false), readOperand(reader, false)].filter(({ kind }) => kind !== VALUE.none).map((item) => (flags & 16 ? item : readText(reader, item)));
  if (flags & 16) return { column, top: { ...(!(flags & 32) && { bottom: true }), ...(flags & 64 && { percent: true }), value: flags >> 7, ...(operands[0]?.number !== undefined && { limit: operands[0].number }) } };
  if (!operands.length) return { column };
  const both = operands.length > 1 && !(flags & 3);
  const listed = !both && operands.every((item) => item.sign === 2 && item.kind !== VALUE.filled && isPlain(item));
  return listed ? { column, values: valuesOf(operands) } : { column, custom: customOf(operands, both) };
}

function readFutureFilter(data: Uint8Array, more: readonly Uint8Array[], palette: readonly string[]): ColumnFilter | null {
  const reader = new Reader(data);
  reader.at = 12;
  const number = reader.u16();
  const column: ColumnFilter = { column: number, ...(reader.u32() && { hidden: true }) };
  const [type, code, criteria, dates] = [reader.u32(), reader.u32(), reader.u32(), reader.u32()];
  reader.at += 6;
  if (reader.u32() !== NONE) return null;
  reader.at += 16;
  if (type === 1 || type === 2) return { ...column, color: { look: readLook(data.subarray(reader.at), palette, true).look, ...(type === 2 && { font: true }) } };
  if (type === 3) {
    const set = ICON_SETS[reader.u32()];
    return { ...column, icon: { set: set ?? 'NoIcons', ...(set && { index: reader.u32() }) } };
  }
  const parts = more.map((item) => { const part = new Reader(item); part.at = 12; return part; });
  const operands = parts.slice(0, criteria).map((part) => readText(part, readOperand(part, true)));
  const name = Object.keys(DYNAMIC_FILTERS).find((key) => DYNAMIC_FILTERS[key] === code);
  if (name) return { ...column, dynamic: { type: name, ...(operands[0]?.number !== undefined && { value: operands[0].number }), ...(operands[1]?.number !== undefined && { limit: operands[1].number }) } };
  if (operands.some(({ kind, sign, text }) => kind !== VALUE.blank && (sign !== 2 || (operands.length < 3 && kind === VALUE.text && isPattern(text!))))) return { ...column, custom: customOf(operands.slice(0, 2), false) };
  const groups = parts.slice(criteria, criteria + dates).map((part) => {
    const year = part.u16();
    const values = [part.u16(), part.u32(), part.u16(), part.u16(), part.u16()];
    part.at += 6;
    const depth = part.u32();
    return { year, ...Object.fromEntries(DATE_PARTS.slice(0, depth).map((key, index) => [key, values[index]])), grouping: DATE_GROUPINGS[depth] ?? 'year' };
  });
  return { ...column, values: valuesOf(operands, groups) };
}

function readFilter(records: readonly BiffRecord[], area: Range | undefined, context: Context): SheetFilter | undefined {
  if (!area || !records.some(({ type }) => type === RECORD.filterInfo)) return undefined;
  const columns: ColumnFilter[] = [];
  records.forEach(({ type, data }, index) => {
    if (type !== RECORD.filter && type !== RECORD.filter12) return;
    try {
      const more: Uint8Array[] = [];
      while (type === RECORD.filter12 && records[index + 1 + more.length]?.type === RECORD.more12) more.push(records[index + 1 + more.length].data);
      const column = type === RECORD.filter ? readClassicFilter(data) : readFutureFilter(data, more, context.palette);
      if (column && Object.keys(column).length > 1) columns.push(column);
    } catch (error) {
      console.warn('A filter of the XLS file could not be read:', error);
      context.losses?.filters.add(context.sheet);
    }
  });
  const arrows = arrowColumns(records, area.top) ?? [];
  if (arrows.length) {
    for (let column = area.left; column <= area.right; column += 1) {
      if (arrows.includes(column)) continue;
      const known = columns.find((item) => item.column === column - area.left);
      if (known) known.hidden = true;
      else columns.push({ column: column - area.left, hidden: true });
    }
    columns.sort((a, b) => a.column - b.column);
  }
  return { ref: rangeName(area), columns };
}

export function readXlsRules(stream: Uint8Array, losses?: RuleLosses): BookRules {
  const book: BookRules = new Map();
  const records = readBiffRecords(stream);
  const globals = readGlobals(records);
  if (!globals.valid) return book;
  globals.sheets.forEach(({ name, start, end }, index) => {
    if (start < 0) return;
    const source = records.slice(start, end + 1);
    const depths = depthsOf(source);
    const own = source.filter((_, at) => depths[at] === 1);
    const context: Context = { place: placeOf(globals, index), palette: globals.palette, sheet: name, ...(losses && { losses }) };
    const filter = readFilter(own, globals.names.find((item) => item.filter && item.sheet === index + 1)?.filter, context);
    const rules: SheetRules = { blocks: readBlocks(own, context), ...(filter && { filter }), tables: [] };
    if (hasRules(rules)) book.set(name, rules);
  });
  return book;
}
