type BidiType = 'L' | 'R' | 'AL' | 'EN' | 'AN' | 'ES' | 'CS' | 'ET' | 'NSM' | 'ON' | 'WS' | 'B';

const RTL = '\\u0590-\\u08ff\\u200f\\ufb1d-\\ufdff\\ufe70-\\ufefc\\u{10800}-\\u{10fff}\\u{1e800}-\\u{1efff}';
const HAS_RTL = new RegExp(`[${RTL}]`, 'u');
const ARABIC = /[\u0600-\u07bf\u0860-\u08ff\ufb50-\ufdff\ufe70-\ufefc]/;
const PAIRS: Record<string, string> = { '(': ')', '[': ']', '{': '}', '«': '»' };

export const hasRtlText = (text: string) => HAS_RTL.test(text);

function bidiType(character: string): BidiType {
  if (character === '\n') return 'B';
  if (/\s/u.test(character)) return 'WS';
  if (/[0-9\u06f0-\u06f9]/.test(character)) return 'EN';
  if (/[\u0660-\u0669\u066b\u066c]/.test(character)) return 'AN';
  if (/\p{M}/u.test(character)) return 'NSM';
  if (/[+\-−]/.test(character)) return 'ES';
  if (/[,.:/\u00a0\u060c]/.test(character)) return 'CS';
  if (/[#%°‰\u066a\p{Sc}]/u.test(character)) return 'ET';
  if (HAS_RTL.test(character)) return ARABIC.test(character) ? 'AL' : 'R';
  return /[\p{L}\p{N}\u200e]/u.test(character) ? 'L' : 'ON';
}

export function isRtlParagraph(text: string): boolean {
  for (const character of text) {
    const type = bidiType(character);
    if (type === 'L') return false;
    if (type === 'R' || type === 'AL') return true;
  }
  return false;
}

export function bidiLevels(characters: string[], rtl: boolean): number[] {
  const base = rtl ? 'R' : 'L';
  const original = characters.map(bidiType);
  const types = [...original];
  let previous: BidiType = base;
  let strong: BidiType = base;
  for (let index = 0; index < types.length; index += 1) {
    if (types[index] === 'NSM') types[index] = previous;
    previous = types[index];
    if (types[index] === 'L' || types[index] === 'R' || types[index] === 'AL') strong = types[index];
    else if (types[index] === 'B') strong = base;
    else if (types[index] === 'EN' && strong === 'AL') types[index] = 'AN';
  }
  for (let index = 0; index < types.length; index += 1) {
    const [before, after] = [types[index - 1], types[index + 1]];
    if (types[index] === 'AL') types[index] = 'R';
    else if (types[index] === 'ES' && before === 'EN' && after === 'EN') types[index] = 'EN';
    else if (types[index] === 'CS' && before === after && (before === 'EN' || before === 'AN')) types[index] = before;
  }
  for (let index = 0; index < types.length;) {
    let end = index;
    while (types[end] === 'ET') end += 1;
    if (end > index && (types[index - 1] === 'EN' || types[end] === 'EN')) types.fill('EN', index, end);
    index = Math.max(end, index + 1);
  }
  strong = base;
  for (let index = 0; index < types.length; index += 1) {
    const type = types[index];
    if (type === 'L' || type === 'R') strong = type;
    else if (type === 'B') strong = base;
    else if (type === 'EN' && strong === 'L') types[index] = 'L';
    else if (type === 'ES' || type === 'CS' || type === 'ET') types[index] = 'ON';
  }
  const side = (type: BidiType | undefined) => type === undefined || type === 'B' ? base : type === 'EN' || type === 'AN' ? 'R' : type;
  const open: { index: number; close: string }[] = [];
  const pairs: [number, number][] = [];
  for (const [index, character] of characters.entries()) {
    if (types[index] === 'B') open.length = 0;
    if (types[index] !== 'ON') continue;
    if (PAIRS[character]) open.push({ index, close: PAIRS[character] });
    const match = open.findLastIndex((entry) => entry.close === character);
    if (match >= 0) { pairs.push([open[match].index, index]); open.length = match; }
  }
  for (const [start, end] of pairs.sort((a, b) => a[0] - b[0])) {
    const inside = types.slice(start + 1, end).map(side).filter((type) => type === 'L' || type === 'R');
    if (!inside.length) continue;
    let context: BidiType = base;
    for (let index = start - 1; index >= 0 && !inside.includes(base); index -= 1) {
      if (types[index] === 'B') break;
      const found = side(types[index]);
      if (found === 'L' || found === 'R') { context = found; break; }
    }
    types[start] = types[end] = inside.includes(base) ? base : context;
  }
  const neutral = (type: BidiType) => type === 'ON' || type === 'WS';
  for (let index = 0; index < types.length;) {
    let end = index;
    while (end < types.length && neutral(types[end])) end += 1;
    if (end > index) types.fill(side(types[index - 1]) === side(types[end]) ? side(types[end]) : base, index, end);
    index = Math.max(end, index + 1);
  }
  return types.map((type) => type === 'B' ? Number(rtl) : rtl ? type === 'R' ? 1 : 2 : type === 'L' ? 0 : type === 'R' ? 1 : 2);
}

export function visualOrder<T extends { level: number }>(items: T[]): T[] {
  const ordered = [...items];
  const highest = items.reduce((most, item) => Math.max(most, item.level), 0);
  for (let level = highest; level > 0; level -= 1) {
    for (let start = 0; start < ordered.length;) {
      let end = start;
      while (end < ordered.length && ordered[end].level >= level) end += 1;
      if (end > start) ordered.splice(start, end - start, ...ordered.slice(start, end).reverse());
      start = Math.max(end, start + 1);
    }
  }
  return ordered;
}
