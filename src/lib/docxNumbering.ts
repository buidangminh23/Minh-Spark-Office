import { symbolText } from './wordSymbols';

export type NumberLevel = { format: string; text: string; start: number; font?: string | null; legal?: boolean; restart?: number; indent?: { left: number; first: number; standard: boolean; given: boolean } };
export type NumberLevels = Map<number, NumberLevel>;

const CSS_FORMATS: Record<string, string> = { decimal: 'decimal', decimalZero: 'decimal-leading-zero', lowerLetter: 'lower-alpha', upperLetter: 'upper-alpha', lowerRoman: 'lower-roman', upperRoman: 'upper-roman', none: 'none' };
const ROMAN: [number, string][] = [[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']];
const DEFAULT_BULLETS = /^[o·•●○]?$/;
const SQUARE_BULLETS = /^[■▪]$/;
const PRIVATE_USE = /[\ue000-\uf8ff]/g;

export const cssFormat = (format: string) => CSS_FORMATS[format] ?? 'decimal';
const legalPath = (level: number, from = 0) => Array.from({ length: level - from + 1 }, (_, index) => `%${from + index + 1}`).join('.');

const roman = (value: number) => {
  let rest = value;
  let out = '';
  for (const [size, digits] of ROMAN) while (rest >= size) { out += digits; rest -= size; }
  return out;
};

export function numberText(format: string, value: number): string {
  switch (format) {
    case 'none': return '';
    case 'decimal-leading-zero': return String(value).padStart(2, '0');
    case 'lower-alpha':
    case 'upper-alpha': {
      if (value < 1) return String(value);
      const letter = String.fromCharCode((format === 'lower-alpha' ? 97 : 65) + ((value - 1) % 26));
      return letter.repeat(Math.ceil(value / 26));
    }
    case 'lower-roman': return value > 0 ? roman(value) : String(value);
    case 'upper-roman': return value > 0 ? roman(value).toUpperCase() : String(value);
    default: return String(value);
  }
}

export const levelLabel = (levels: NumberLevels, level: number, counters: Map<number, number>) => (levels.get(level)?.format === 'bullet' ? '' : (levels.get(level)?.text ?? '').replace(/%(\d)/g, (_, digit: string) => {
  const at = Number(digit) - 1;
  return numberText(levels.get(level)?.legal ? 'decimal' : cssFormat(levels.get(at)?.format ?? 'decimal'), counters.get(at) ?? levels.get(at)?.start ?? 1);
}));

const LABEL_NUMBER = /\d+|(?<![\p{L}\p{N}])(?:[IVXLCDM]+|[ivxlcdm]+|[A-Za-z])(?![\p{L}\p{N}])/gu;

function tokenFormat(token: string): string {
  if (/^\d/.test(token)) return /^0\d$/.test(token) ? 'decimalZero' : 'decimal';
  const upper = token === token.toUpperCase();
  if (token.length > 1 || /^i$/i.test(token)) return upper ? 'upperRoman' : 'lowerRoman';
  return upper ? 'upperLetter' : 'lowerLetter';
}

function tokenValue(format: string, token: string): number | null {
  if (/^\d+$/.test(token)) return Number(token);
  for (let value = 1; value <= 1000; value += 1) if (numberText(cssFormat(format), value) === token) return value;
  return null;
}

export function inferLevel(label: string, level: number, levels: NumberLevels, counters: Map<number, number>): NumberLevel | null {
  const tokens = [...label.matchAll(LABEL_NUMBER)];
  const own = tokens.pop();
  if (!own || label.includes('%')) return null;
  const format = tokenFormat(own[0]);
  const start = tokenValue(format, own[0]);
  if (start === null) return null;
  let text = `${label.slice(0, own.index)}%${level + 1}${label.slice(own.index + own[0].length)}`;
  let legal = false;
  for (let parent = level - 1; parent >= 0 && tokens.length; parent -= 1) {
    const token = tokens.pop()!;
    if (!counters.has(parent) || token[0] !== String(counters.get(parent))) break;
    text = `${text.slice(0, token.index)}%${parent + 1}${text.slice(token.index + token[0].length)}`;
    legal ||= levels.get(parent)?.format !== 'decimal';
  }
  return { format, text, start, ...(legal ? { legal } : {}) };
}

export function labelValue(label: string, level: number, levels: NumberLevels, counters: Map<number, number>): number | null {
  const own = levels.get(level);
  if (!own || [...own.text.matchAll(/%(\d)/g)].some(([, digit]) => Number(digit) - 1 !== level && !counters.has(Number(digit) - 1))) return null;
  const [before, after = ''] = levelLabel(new Map(levels).set(level, { ...own, text: own.text.replace(`%${level + 1}`, '\u0000') }), level, counters).split('\u0000');
  if (!label.startsWith(before) || !label.endsWith(after) || label.length <= before.length + after.length) return null;
  const value = tokenValue(own.format, label.slice(before.length, label.length - after.length));
  return value !== null && levelLabel(levels, level, new Map(counters).set(level, value)) === label ? value : null;
}

export function labelNumbers(label: string, level: number, levels: NumberLevels): Map<number, number> | null {
  const own = levels.get(level);
  if (!own) return null;
  const references: number[] = [];
  const pattern = own.text.trim().split(/%(\d)/).map((part, index) => {
    if (!(index % 2)) return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    references.push(Number(part) - 1);
    return '(\\d+|[A-Za-z]+)';
  }).join('');
  const tokens = references.length ? new RegExp(`^${pattern}$`).exec(label)?.slice(1) : undefined;
  const values = new Map<number, number>();
  for (const [index, token] of (tokens ?? []).entries()) {
    const value = tokenValue(own.legal ? 'decimal' : levels.get(references[index])?.format ?? 'decimal', token);
    if (value !== null) values.set(references[index], value);
  }
  return values.has(level) && levelLabel(levels, level, values).trim() === label ? values : null;
}

export function bulletStyle(level: NumberLevel | undefined): string {
  const text = Array.from(level?.text ?? '', (char) => (/[\ue000-\uf8ff]/.test(char) || /^(?:symbol|wingdings)/i.test(level?.font ?? '') ? symbolText(level?.font ?? null, char.codePointAt(0)!.toString(16)) : char)).join('').replace(PRIVATE_USE, '').trim();
  if (DEFAULT_BULLETS.test(text)) return '';
  return SQUARE_BULLETS.test(text) ? 'square' : text;
}

const isLegalLevel = (level: NumberLevel | undefined, index: number, from = 0) => level?.format === 'decimal' && level.text === `${legalPath(index, from)}.`;

function legalRoot(levels: NumberLevels, index: number): number {
  for (let from = 0; from <= index; from += 1) {
    const last = Math.max(index, from + 1);
    if (Array.from({ length: last - from + 1 }, (_, at) => from + at).every((at) => isLegalLevel(levels.get(at), at, from))) return from;
  }
  return -1;
}

export function linkedAbstract(id: string, links: Map<string, { style?: string; target?: string }>): string {
  const target = links.get(id)?.target;
  return (target !== undefined && [...links].find(([, { style }]) => style === target)?.[0]) || id;
}

export function orderedStyle(levels: NumberLevels, index: number): string {
  const level = levels.get(index);
  if (!level) return '';
  const root = legalRoot(levels, index);
  if (root >= 0) return root === index ? 'multi-legal' : '';
  const plain = index && legalRoot(levels, index - 1) >= 0 ? 'decimal' : '';
  const format = level.legal ? 'decimal' : cssFormat(level.format);
  const own = `%${index + 1}`;
  if (level.text === `${own}.` || (!level.text && format !== 'none')) return format === 'decimal' ? plain : format;
  let first = index;
  while (first && levels.has(first - 1) && levels.get(first - 1)!.format !== 'bullet') first -= 1;
  const text = (first < index ? level.text.replace(legalPath(index, first), '%L') : level.text).replaceAll(own, '%N');
  return /%\d/.test(text) ? (format === 'decimal' ? plain : format) : `label:${format}:${text}`;
}

export function listLabel(style: unknown): { format: string; text: string } | null {
  const match = /^label:([a-z-]+):(.*)$/s.exec(String(style ?? ''));
  return match ? { format: match[1], text: match[2] } : null;
}

export const isLegalLabel = (style: unknown) => Boolean(listLabel(style)?.text.includes('%L'));
export const labelWith = (text: string, own: string, path: string) => text.replaceAll('%L', () => path).replaceAll('%N', () => own);

type ListStyle = { ordered: boolean; style: string };

export const listStyleOf = (levels: NumberLevels, index: number): ListStyle => {
  const level = levels.get(index);
  const ordered = Boolean(level && level.format !== 'bullet');
  return { ordered, style: ordered ? orderedStyle(levels, index) : bulletStyle(level) };
};

export function shownStyle(chain: (ListStyle | undefined)[]): string {
  const style = chain.reduce((outer, own) => (own?.ordered ? own.style || (outer.startsWith('multi-') ? outer : '') : ''), '');
  const last = chain.at(-1);
  return last?.ordered ? `ol:${style}` : `ul:${last?.style ?? ''}`;
}

export const usesPath = (shown: string) => shown === 'ol:multi-legal' || (shown.startsWith('ol:label:') && shown.includes('%L'));

export type OpenList = ListStyle & { numId: string; value: number };

export function joinList(open: OpenList[], { numId, level, numbers }: { numId: string; level: number; numbers: number[] }, levels: NumberLevels): { open: OpenList[]; joined: boolean } {
  const alone = Array.from({ length: level + 1 }, (_, at): OpenList => ({ numId, value: numbers[at], ...listStyleOf(levels, at) }));
  if (!open.length || (!level && open[0].numId !== numId)) return { open: alone, joined: false };
  const current = open[level];
  const own = current?.numId === numId && current.value + 1 === numbers[level] ? { ...current, value: numbers[level] } : alone[level];
  const parents = alone.slice(0, level).map((parent, at) => open[at] ?? parent);
  const nested = [...parents, own];
  const shown = shownStyle(alone);
  const joined = shownStyle(nested) === shown && !(usesPath(shown) && parents.some((parent, at) => parent.ordered !== alone[at].ordered || parent.value !== numbers[at]));
  return joined ? { open: nested, joined } : { open: alone, joined };
}

export type NumberInstance = { abstractId: string; levels: NumberLevels; starts: Map<number, number> };
export type NumberCount = { value: number; heading: boolean; implied?: boolean };
export type NumberStep = { value: number; implied: boolean; at: (level: number) => NumberCount; commit: () => void };

export class NumberCounters {
  private readonly counters = new Map<string, Map<number, NumberCount>>();
  private readonly restarted = new Set<string>();
  private readonly instance: (numId: string) => NumberInstance;

  constructor(instance: (numId: string) => NumberInstance) {
    this.instance = instance;
  }

  next(numId: string, level: number, heading = false): NumberStep {
    const { levels, starts, abstractId } = this.instance(numId);
    const startOf = (at: number) => levels.get(at)?.start ?? 1;
    const counts = new Map([...(this.counters.get(abstractId) ?? [])].filter(([at]) => at <= level || level >= (levels.get(at)?.restart ?? at)));
    const restart = `${numId}:${level}`;
    const restarts = starts.has(level) && !this.restarted.has(restart);
    const implied = !restarts && Boolean(counts.get(level)?.implied);
    const value = restarts ? starts.get(level)! : (counts.get(level)?.value ?? startOf(level) - 1) + 1;
    counts.set(level, { value, heading });
    for (let at = 0; at < level; at += 1) if (!counts.has(at)) counts.set(at, { value: startOf(at), heading: false, implied: true });
    return {
      value,
      implied,
      at: (at) => counts.get(at) ?? { value: startOf(at), heading: false },
      commit: () => {
        this.counters.set(abstractId, counts);
        this.restarted.add(restart);
      },
    };
  }
}

const cssString = (text: string) => `"${text.replace(/["\\;:\r\n<>]/g, (char) => `\\${char.charCodeAt(0).toString(16)} `)}"`;

export function markerContent({ format, text }: { format: string; text: string }): string {
  return `${text} `.split(/(%[NL])/).filter(Boolean).map((part) => (part === '%N' ? `counter(list-item, ${format})` : part === '%L' ? 'counters(var(--path, path), ".")' : cssString(part))).join(' ');
}

const letters = (first: number) => Array.from({ length: 26 }, (_, index) => String.fromCharCode(first + index)).join(' ');

export const LETTER_CSS = [['lower-alpha', 97], ['upper-alpha', 65]].map(([name, first]) => `@counter-style ${name}{system:symbolic;symbols:${letters(Number(first))};suffix:". "}`).join('');

const LEGAL_LISTS = Array.from({ length: 9 }, (_, depth) => `ol[data-list-style="multi-legal"]${'>li>ol:not([data-list-style])'.repeat(depth)}`);

export const LIST_CSS = [
  'ol[data-list-style="multi-outline"]>li>ol:not([data-list-style]){list-style-type:lower-alpha}',
  'ol[data-list-style="multi-outline"]>li>ol:not([data-list-style])>li>ol:not([data-list-style]){list-style-type:lower-roman}',
  `${LEGAL_LISTS.join()}{list-style:none;--legal:inherit;counter-reset:list-item var(--list-start) var(--path,path) var(--list-start) var(--legal,legal) var(--list-start)}`,
  `${LEGAL_LISTS.map((list) => `${list}>li`).join()}{counter-increment:var(--path,path) var(--legal,legal)}`,
  `${LEGAL_LISTS.map((list) => `${list}>li>:first-child::before`).join()}{content:counters(var(--legal,legal),".") ". "}`,
].join('');

const LIST_SCOPES = Array.from({ length: 12 }, (_, depth) => `${':is(ol,ul) '.repeat(depth)}ol{--legal:legal-${depth + 1}}${':is(ol,ul) '.repeat(depth)}ul{--path:path-${depth + 1};--legal:legal-${depth + 1}}`).join('');

export const LABEL_CSS = `ol{--list-start:0;counter-reset:list-item var(--list-start) var(--path,path) var(--list-start)}ol>li{counter-increment:var(--path,path)}${LIST_SCOPES}ol[data-list-style^="label:"]>li::marker{content:var(--list-marker)}[data-number-label]::before{content:attr(data-number-label) " "}`;
