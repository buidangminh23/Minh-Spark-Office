import { inferLevel, labelValue, levelLabel, type NumberLevel, type NumberLevels } from './docxNumbering';

export type HeadingLine = { level: number; label: string };
export type NumberedHeading = { series: number; restart?: number; mark?: string } | { fixed: true } | null;

type Series = { levels: NumberLevels; flowing: Set<number>; impliedParents: boolean };
type Counters = { counts: Map<number, number>; implied: Set<number>; last: Map<number, number> };
type Fit = { series: number; value: number; next: number };

export type HeadingSeries = Series[];

const newCounters = (): Counters => ({ counts: new Map(), implied: new Set(), last: new Map() });

const withParents = (counts: Map<number, number> | undefined, level: number) => new Map(Array.from({ length: level }, (_, at): [number, number] => [at, counts?.get(at) ?? 1]));

function nextValue({ counts, implied, last }: Counters, { flowing, impliedParents }: Series, level: number) {
  const counted = implied.has(level) && !impliedParents ? undefined : counts.get(level);
  return (counted ?? (flowing.has(level) ? last.get(level) : undefined) ?? 0) + 1;
}

function count({ counts, implied, last }: Counters, level: number, value: number) {
  for (let at = 0; at < level; at += 1) {
    if (counts.has(at)) continue;
    counts.set(at, 1);
    implied.add(at);
  }
  counts.set(level, value);
  last.set(level, value);
  implied.delete(level);
  for (const deeper of [...counts.keys()]) if (deeper > level) counts.delete(deeper);
  for (const deeper of [...implied]) if (deeper > level) implied.delete(deeper);
}

function fitSeries(label: string, level: number, series: HeadingSeries, counters: Counters[], current: number): Fit | null {
  let found: Fit | null = null;
  for (const index of new Set([current, ...series.keys()])) {
    const own = series[index];
    if (!own?.levels.has(level)) continue;
    const value = labelValue(label, level, own.levels, withParents(counters[index].counts, level));
    if (value === null) continue;
    const next = nextValue(counters[index], own, level);
    if (value === next) return { series: index, value, next };
    found ??= { series: index, value, next };
  }
  return found;
}

function learnLevel(label: string, level: number, series: HeadingSeries, counters: Counters[], current: number): number | null {
  for (const index of new Set([current, ...series.keys(), series.length])) {
    const own = series[index];
    if (own?.levels.has(level)) continue;
    const counts = withParents(counters[index]?.counts, level);
    const learned: NumberLevel | null = inferLevel(label, level, own?.levels ?? new Map(), counts);
    const levels: NumberLevels = learned ? new Map(own?.levels).set(level, { ...learned, start: 1 }) : new Map();
    if (!learned || labelValue(label, level, levels, counts) === null) continue;
    if (!own) {
      series.push({ levels, flowing: new Set(), impliedParents: true });
      counters.push(newCounters());
    } else own.levels = levels;
    return index;
  }
  return null;
}

export function readHeadings(lines: HeadingLine[], known: HeadingSeries = []): { slots: NumberedHeading[]; series: HeadingSeries } {
  const series = known.map(({ levels, flowing, impliedParents }) => ({ levels: new Map(levels), flowing: new Set(flowing), impliedParents }));
  const counters = series.map(newCounters);
  const settled = new Set<string>();
  let current = 0;
  const slots = lines.map(({ level, label }): NumberedHeading => {
    if (!label) return null;
    let fit = fitSeries(label, level, series, counters, current);
    if (!fit && learnLevel(label, level, series, counters, current) !== null) fit = fitSeries(label, level, series, counters, current);
    if (!fit) return { fixed: true };
    const own = series[fit.series];
    const counted = counters[fit.series];
    const previous = counted.counts.has(level) && !counted.implied.has(level) ? undefined : counted.last.get(level);
    const key = `${fit.series}:${level}`;
    if (previous !== undefined && !settled.has(key) && (fit.value === 1 || fit.value === previous + 1)) {
      if (fit.value === 1) own.flowing.delete(level);
      else if (!counted.implied.has(level)) own.flowing.add(level);
      settled.add(key);
    }
    if (counted.implied.has(level) && (fit.value === 1 || fit.value === 2)) own.impliedParents = fit.value === 2;
    const next = nextValue(counted, own, level);
    count(counted, level, fit.value);
    current = fit.series;
    return { series: fit.series, ...(fit.value === next ? {} : { restart: fit.value }) };
  });
  return { slots, series };
}

export function writeLabels(headings: { level: number; label: string; slot: NumberedHeading }[], series: HeadingSeries): string[] {
  const counters = series.map(newCounters);
  return headings.map(({ level, label, slot }) => {
    if (!slot) return '';
    if ('fixed' in slot) return label;
    const own = series[slot.series];
    if (!own?.levels.has(level)) return '';
    const counted = counters[slot.series];
    count(counted, level, slot.restart ?? nextValue(counted, own, level));
    return levelLabel(own.levels, level, counted.counts).trim();
  });
}

const ANY_LEVEL = '*';
const NO_NUMBER = '-';
const FIXED = '=';

const slotEntries = (own: string | null) => new Map((own ?? '').split('|').filter(Boolean).map((entry) => entry.split(':') as [string, string]));

function slotReader(series: HeadingSeries) {
  const used = new Set<string>();
  const latest = new Map<number, number>();
  const counts = (index: number | undefined, level: number) => index !== undefined && series[index]?.levels.has(level);
  const read = (own: string | null, level: number): NumberedHeading => {
    const entries = slotEntries(own);
    const entry = entries.get(String(level)) ?? entries.get(ANY_LEVEL);
    if (entry === NO_NUMBER) return null;
    if (entry === FIXED) return { fixed: true };
    const [index, restart, mark] = entry?.split(',') ?? [];
    const preferred = [index === undefined ? undefined : Number(index), latest.get(level), series.findIndex(({ levels }) => levels.has(level))].find((at) => counts(at, level));
    if (preferred === undefined) return null;
    return { series: preferred, ...(mark && preferred === Number(index) && !used.has(mark) ? { restart: Number(restart), mark } : {}) };
  };
  const pass = (level: number, slot: NumberedHeading) => {
    if (!slot || 'fixed' in slot) return;
    latest.set(level, slot.series);
    if (slot.mark) used.add(slot.mark);
  };
  return { read, pass };
}

export function readSlots(headings: { level: number; own: string | null }[], series: HeadingSeries): NumberedHeading[] {
  const reader = slotReader(series);
  return headings.map(({ level, own }) => {
    const slot = reader.read(own, level);
    reader.pass(level, slot);
    return slot;
  });
}

export function writeSlots(headings: { level: number; own: string | null; slot: NumberedHeading }[], series: HeadingSeries): (string | null)[] {
  const reader = slotReader(series);
  return headings.map(({ level, own, slot }) => {
    let written = own;
    if (JSON.stringify(reader.read(own, level)) !== JSON.stringify(slot)) {
      const entries = slotEntries(own);
      if (slot && 'fixed' in slot) entries.set(ANY_LEVEL, FIXED);
      else entries.set(String(level), slot ? [slot.series, ...(slot.mark ? [slot.restart, slot.mark] : [])].join() : NO_NUMBER);
      written = [...entries].map((entry) => entry.join(':')).join('|');
    }
    reader.pass(level, slot);
    return written;
  });
}

export const markRestarts = (slots: NumberedHeading[]): NumberedHeading[] => slots.map((slot, index) => (slot && 'series' in slot && slot.restart !== undefined ? { ...slot, mark: String(index) } : slot));

export const packSeries = (series: HeadingSeries) => JSON.stringify(series.map(({ levels, flowing, impliedParents }) => ({ levels: [...levels], flowing: [...flowing], impliedParents })));

export const unpackSeries = (packed: string): HeadingSeries => (JSON.parse(packed) as { levels: [number, NumberLevel][]; flowing: number[]; impliedParents: boolean }[]).map(({ levels, flowing, impliedParents }) => ({ levels: new Map(levels), flowing: new Set(flowing), impliedParents }));

const TYPED_NUMBER = /^\s*(?:(?:\d+(?:\.\d+)*|[IVXLCDM]+|[ivx]+|\p{L})(?:[.):]|\s+[-–—]\s)|\d+(?:\.\d+)+\s)/u;
const TYPED_TITLE = /^\s*(?:chương|phần|mục|tiết|điều|khoản|bài|phụ lục|chapter|part|section|article|unit|appendix)\s+(?:\d+(?:\.\d+)*|[ivxlcdm]+|[a-z])(?:[.):]|\s+[-–—]\s|\s*$)/iu;

export const hasTypedNumber = (text: string) => TYPED_NUMBER.test(text) || TYPED_TITLE.test(text.normalize('NFC'));
export const hasNumber = (label: string) => inferLevel(label, 0, new Map(), new Map()) !== null;
