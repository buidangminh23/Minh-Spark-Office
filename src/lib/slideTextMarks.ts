import { textEdits } from './live/textMerge';
import { slideTextSegments, updateTextRanges } from './slideTextLinks';
import type { SlideElement, SlideTextLink, SlideTextMark, SlideTextParagraph } from './slideTypes';

const RAISED_SIZE = 0.66;
const MAX_BASELINE = 100;
const MAX_FONT_SIZE = 4000;
const MAX_SPACE = 1584;
const ALIGNMENTS: ReadonlySet<unknown> = new Set(['left', 'center', 'right', 'justify']);
const NUMBER_TYPE = /^[A-Za-z0-9]{1,40}$/;
export const NO_HIGHLIGHT = 'none';

export type TextPiece = { text: string; start: number; link?: SlideTextLink; mark?: SlideTextMark };
export type RunFormat = Pick<SlideTextMark, 'fontFamily' | 'fontSize' | 'color' | 'highlight' | 'bold' | 'italic' | 'underline' | 'strike'>;
export type ParagraphFormat = Omit<SlideTextParagraph, 'start' | 'text'>;
export type TextRanges = Partial<Pick<SlideElement, 'textLinks' | 'textMarks' | 'textParagraphs'>>;

const isWord = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '';
const isAmount = (value: unknown, limit: number): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= limit;
const isFlag = (value: unknown): value is boolean => typeof value === 'boolean';
const listOf = <T>(value: T[] | undefined): T[] => (Array.isArray(value) ? value.filter(Boolean) : []);

export function runFormat(mark: SlideTextMark | undefined): RunFormat {
  if (!mark) return {};
  const { fontFamily, fontSize, color, highlight, bold, italic, underline, strike } = mark;
  return {
    ...(isWord(fontFamily) && { fontFamily }),
    ...(isAmount(fontSize, MAX_FONT_SIZE) && { fontSize }),
    ...(isWord(color) && { color }),
    ...(isWord(highlight) && { highlight }),
    ...(isFlag(bold) && { bold }),
    ...(isFlag(italic) && { italic }),
    ...(isFlag(underline) && { underline }),
    ...(isFlag(strike) && { strike }),
  };
}

export function paragraphFormat(paragraph: SlideTextParagraph | undefined): ParagraphFormat {
  if (!paragraph) return {};
  const { textAlign, lineHeight, spaceBefore, spaceAfter, indentLevel, rtl, bullet, number } = paragraph;
  return {
    ...(ALIGNMENTS.has(textAlign) && { textAlign }),
    ...(isAmount(lineHeight, 100) && { lineHeight }),
    ...(isAmount(spaceBefore, MAX_SPACE) && { spaceBefore }),
    ...(isAmount(spaceAfter, MAX_SPACE) && { spaceAfter }),
    ...(Number.isInteger(indentLevel) && isAmount(indentLevel, 8) && { indentLevel }),
    ...(rtl === true && { rtl }),
    ...(isWord(bullet) && bullet.length === 1 && { bullet }),
    ...(number && typeof number === 'object' && NUMBER_TYPE.test(number.type) && Number.isInteger(number.start) && isAmount(number.start, 32767) && { number }),
  };
}

const anchored = (range: { start: number; text: string } | null | undefined, text: string) =>
  Boolean(range && typeof range.text === 'string' && Number.isInteger(range.start) && range.start >= 0 && text.startsWith(range.text, range.start));

const usable = (mark: SlideTextMark | null | undefined, text: string): mark is SlideTextMark =>
  Boolean(mark && mark.text && anchored(mark, text) && (mark.equation || mark.baseline || mark.caps || Object.keys(runFormat(mark)).length));

function wholeLines(paragraphs: SlideTextParagraph[] | undefined, text: string): SlideTextParagraph[] {
  return listOf(paragraphs).flatMap((paragraph) => {
    if (!anchored(paragraph, text)) return [];
    const end = paragraph.start + paragraph.text.length;
    if ((paragraph.start > 0 && text[paragraph.start - 1] !== '\n') || (end < text.length && text[end] !== '\n')) return [];
    let start = paragraph.start;
    return paragraph.text.split('\n').map((line) => {
      const item = { ...paragraph, start, text: line };
      start += line.length + 1;
      return item;
    });
  });
}

const isLink = (range: object) => 'url' in range || 'slideId' in range;

export function usableMarks(el: Pick<SlideElement, 'text' | 'textMarks' | 'field'>): SlideTextMark[] {
  return el.field ? [] : listOf(el.textMarks).filter((mark) => usable(mark, el.text ?? ''));
}

export function lineFormats(el: SlideElement): Map<number, ParagraphFormat> {
  const paragraphs = el.field ? [] : wholeLines(el.textParagraphs, el.text ?? '');
  return new Map(paragraphs.map((paragraph) => [paragraph.start, paragraphFormat(paragraph)]));
}

export const hasTextRanges = (el: SlideElement) => Boolean(el.textLinks?.length || el.textMarks?.length || el.textParagraphs?.length);

export function slideTextPieces(text: string, start: number, end: number, links?: SlideTextLink[], marks?: SlideTextMark[]): TextPiece[] {
  const valid = listOf(marks).filter((mark) => usable(mark, text)).sort((a, b) => a.start - b.start);
  let offset = start;
  return slideTextSegments(text, start, end, links).flatMap((segment) => {
    const from = offset;
    const to = from + segment.text.length;
    offset = to;
    const pieces: TextPiece[] = [];
    let cursor = from;
    for (const mark of valid) {
      const left = Math.max(mark.start, from);
      const right = Math.min(mark.start + mark.text.length, to);
      if (right <= left || left < cursor) continue;
      if (cursor < left) pieces.push({ ...segment, start: cursor, text: text.slice(cursor, left) });
      pieces.push({ ...segment, start: left, text: text.slice(left, right), mark });
      cursor = right;
    }
    if (cursor < to || !pieces.length) pieces.push({ ...segment, start: cursor, text: text.slice(cursor, to) });
    return pieces;
  });
}

type Edit = ReturnType<typeof textEdits>[number];

function editsBetween(before: string, after: string): Edit[] {
  if (before.length === after.length && before.toLocaleLowerCase('vi') === after.toLocaleLowerCase('vi')) return [];
  const shortest = Math.min(before.length, after.length);
  let prefix = 0;
  while (prefix < shortest && before[prefix] === after[prefix]) prefix += 1;
  let suffix = 0;
  while (suffix < shortest - prefix && before[before.length - 1 - suffix] === after[after.length - 1 - suffix]) suffix += 1;
  const single = { from: prefix, to: before.length - suffix, text: after.slice(prefix, after.length - suffix) };
  if (single.from === single.to && single.text.endsWith('\n') && before[prefix - 1] === '\n') return [{ from: prefix - 1, to: prefix - 1, text: `\n${single.text.slice(0, -1)}` }];
  return !single.text || single.from === single.to ? [single] : textEdits(before, after);
}

function walkText(before: string, edits: Edit[], visit: (source: number, kept: boolean, edit?: Edit) => void) {
  let at = 0;
  for (const edit of edits) {
    for (; at < edit.from; at += 1) visit(at, true);
    const removed = edit.to > edit.from && before[edit.from] !== '\n' ? edit.from : -1;
    const previous = edit.from > 0 && before[edit.from - 1] !== '\n' ? edit.from - 1 : -1;
    const following = edit.from < before.length && before[edit.from] !== '\n' ? edit.from : -1;
    const source = removed >= 0 ? removed : previous >= 0 ? previous : following;
    for (let index = 0; index < edit.text.length; index += 1) visit(source, false, edit);
    at = edit.to;
  }
  for (; at < before.length; at += 1) visit(at, true);
}

export function updateTextMarks(before: string, after: string, marks: SlideTextMark[], edits = editsBetween(before, after)): SlideTextMark[] {
  const kept = listOf(marks).filter((mark) => mark.text && anchored(mark, before)).sort((a, b) => a.start - b.start);
  const owners = new Int32Array(before.length).fill(-1);
  kept.forEach((mark, index) => {
    for (let at = mark.start; at < mark.start + mark.text.length; at += 1) if (owners[at] < 0) owners[at] = index;
  });
  const moved: SlideTextMark[] = [];
  let position = 0;
  let last = -1;
  walkText(before, edits, (source, same, edit) => {
    let owner = source < 0 ? -1 : owners[source];
    if (owner >= 0 && !same && kept[owner].equation) owner = -1;
    if (owner >= 0 && edit && isLink(kept[owner]) && (owners[edit.from - 1] !== owner || owners[edit.to] !== owner)) owner = -1;
    if (owner >= 0) {
      if (owner !== last) moved.push({ ...kept[owner], start: position, text: '' });
      moved[moved.length - 1].text += after[position];
    }
    last = owner;
    position += 1;
  });
  return moved.filter((mark) => !mark.equation || kept.some((item) => item.equation === mark.equation && item.text === mark.text));
}

export function updateTextParagraphs(before: string, after: string, paragraphs: SlideTextParagraph[], edits = editsBetween(before, after)): SlideTextParagraph[] {
  const kept = new Map(wholeLines(paragraphs, before).map((paragraph) => [paragraph.start, paragraph]));
  if (!kept.size) return [];
  const lineStart = new Int32Array(before.length + 1);
  for (let at = 1; at <= before.length; at += 1) lineStart[at] = before[at - 1] === '\n' ? at : lineStart[at - 1];
  const origins = new Int32Array(after.length + 1).fill(-1);
  const touched: { start: number; end: number; edit: Edit }[] = [];
  let position = 0;
  walkText(before, edits, (source, same, edit) => {
    if (same) origins[position] = source;
    else if (touched.at(-1)?.edit === edit) touched[touched.length - 1].end = position + 1;
    else touched.push({ start: position, end: position + 1, edit: edit! });
    position += 1;
  });
  origins[after.length] = after.endsWith('\n') || !after ? -1 : before.length;
  let start = 0;
  return after.split('\n').flatMap((line) => {
    const from = start;
    start += line.length + 1;
    let source = -1;
    for (let at = from; at < from + line.length && source < 0; at += 1) source = origins[at];
    if (source < 0 && !line) source = origins[from];
    if (source < 0) {
      const edit = touched.find((item) => item.start <= from && from <= item.end);
      if (edit) {
        source = edit.edit.from;
        const replaced = before.slice(edit.edit.from, edit.edit.to);
        for (let left = after.slice(edit.start, from).split('\n').length - 1; left > 0; left -= 1) {
          const next = before.indexOf('\n', source);
          if (next < 0 || next >= edit.edit.from + replaced.length) break;
          source = next + 1;
        }
      } else source = before.length;
    }
    const paragraph = kept.get(lineStart[source]);
    return paragraph ? [{ ...paragraph, start: from, text: line }] : [];
  });
}

export function movedTextRanges(element: SlideElement, before: string, after: string): TextRanges {
  if (before === after) return {};
  const edits = element.textMarks?.length || element.textParagraphs?.length ? editsBetween(before, after) : [];
  return {
    ...(element.textLinks?.length ? { textLinks: updateTextRanges(before, after, element.textLinks) } : {}),
    ...(element.textMarks?.length ? { textMarks: updateTextMarks(before, after, element.textMarks, edits) } : {}),
    ...(element.textParagraphs?.length ? { textParagraphs: updateTextParagraphs(before, after, element.textParagraphs, edits) } : {}),
  };
}

const sameFormat = (a: object, b: object) => {
  const entries = (value: object) => JSON.stringify(Object.entries(value).filter(([name, item]) => name !== 'start' && name !== 'text' && item !== undefined).sort(([x], [y]) => (x < y ? -1 : 1)));
  return entries(a) === entries(b);
};

export function addTextMark(marks: SlideTextMark[], mark: SlideTextMark) {
  const last = marks[marks.length - 1];
  if (last && !mark.equation && last.start + last.text.length === mark.start && sameFormat(last, mark)) last.text += mark.text;
  else marks.push({ ...mark });
}

const without = <T extends object>(value: T, keys: ReadonlySet<string>) => Object.fromEntries(Object.entries(value).filter(([key]) => !keys.has(key))) as T;
const formats = (value: object) => Object.entries(value).some(([key, item]) => key !== 'start' && key !== 'text' && item !== undefined);

const RUN_KEYS: Partial<Record<keyof SlideElement, (keyof SlideTextMark)[]>> = {
  fontFamily: ['fontFamily'], fontSize: ['fontSize'], fontWeight: ['bold'], fontStyle: ['italic'], textDecoration: ['underline'],
  strikethrough: ['strike'], color: ['color'], textGradient: ['color'], highlight: ['highlight'], textCaps: ['caps'],
};
const PARAGRAPH_KEYS: Partial<Record<keyof SlideElement, (keyof SlideTextParagraph)[]>> = {
  textAlign: ['textAlign'], lineHeight: ['lineHeight'], indentLevel: ['indentLevel'], isBullet: ['bullet', 'number'], bulletStyle: ['bullet', 'number'],
};

function overriddenRanges(element: SlideElement, changes: Partial<SlideElement>): TextRanges {
  const keys = Object.keys(changes) as (keyof SlideElement)[];
  const run = new Set<string>(keys.flatMap((key) => RUN_KEYS[key] ?? []));
  if ('textDecoration' in changes && [element.textDecoration, changes.textDecoration].includes('line-through')) run.add('strike');
  const lines = new Set<string>(keys.flatMap((key) => PARAGRAPH_KEYS[key] ?? []));
  const result: TextRanges = {};
  if (run.size && element.textMarks?.length && !('textMarks' in changes)) {
    const marks: SlideTextMark[] = [];
    for (const mark of listOf(element.textMarks)) {
      const rest = without(mark, run);
      if (formats(rest)) addTextMark(marks, rest);
    }
    result.textMarks = marks;
  }
  if (lines.size && element.textParagraphs?.length && !('textParagraphs' in changes)) {
    result.textParagraphs = listOf(element.textParagraphs).map((paragraph) => without(paragraph, lines)).filter(formats);
  }
  return result;
}

export function restyled(element: SlideElement, changes: Partial<SlideElement>): SlideElement {
  const moved = changes.text === undefined ? {} : movedTextRanges(element, element.text ?? '', changes.text);
  const current = { ...element, ...moved };
  return { ...current, ...overriddenRanges(current, changes), ...changes };
}

export const markBaseline = (mark: SlideTextMark | undefined) => {
  const value = Number(mark?.baseline);
  return Number.isFinite(value) ? Math.max(-MAX_BASELINE, Math.min(MAX_BASELINE, value)) : 0;
};

export type CapsStyle = { textTransform?: 'uppercase'; fontVariantCaps?: 'small-caps' };

export const capsStyle = (caps: SlideElement['textCaps']): CapsStyle =>
  caps === 'all' ? { textTransform: 'uppercase' } : caps === 'small' ? { fontVariantCaps: 'small-caps' } : {};

const underlined = (el: SlideElement) => el.textDecoration === 'underline';
const struck = (el: SlideElement) => Boolean(el.strikethrough || el.textDecoration === 'line-through');
const decoration = (underline: boolean, strike: boolean) => [underline ? 'underline' : '', strike ? 'line-through' : ''].filter(Boolean).join(' ') || 'none';

export const boxDecoration = (el: SlideElement) => decoration(underlined(el), struck(el));

export const decoratesRuns = (el: SlideElement) =>
  boxDecoration(el) !== 'none' && usableMarks(el).some((mark) => (mark.underline === false && underlined(el)) || (mark.strike === false && struck(el)));

export const highlightsRuns = (el: SlideElement) => Boolean(el.highlight) && usableMarks(el).some((mark) => runFormat(mark).highlight !== undefined);

export type PieceStyle = CapsStyle & {
  fontFamily?: string; fontSize?: string; lineHeight?: number; verticalAlign?: string; color?: string;
  background?: string; fontWeight?: 'bold' | 'normal'; fontStyle?: 'italic' | 'normal'; textDecoration?: string;
};

export function pieceStyler(el: SlideElement, unit = (value: number) => `${value}px`) {
  const ownDecoration = decoratesRuns(el);
  const ownHighlight = highlightsRuns(el);
  return ({ mark, link }: Pick<TextPiece, 'mark' | 'link'>): PieceStyle | undefined => {
    const format = runFormat(mark);
    const baseline = markBaseline(mark);
    const underline = link ? link.underline !== false : format.underline ?? (ownDecoration && underlined(el));
    const strike = format.strike ?? (ownDecoration && struck(el));
    const highlight = format.highlight ?? (ownHighlight ? el.highlight : undefined);
    const color = link ? link.color ?? format.color ?? '#0563C1' : format.color;
    const style: PieceStyle = {
      ...capsStyle(mark?.caps),
      ...(format.fontFamily ? { fontFamily: format.fontFamily } : {}),
      ...(format.fontSize ? { fontSize: unit(baseline ? Math.round(format.fontSize * RAISED_SIZE * 100) / 100 : format.fontSize) } : baseline ? { fontSize: `${RAISED_SIZE}em` } : {}),
      ...(baseline ? { lineHeight: 0, verticalAlign: `${Math.round(baseline / RAISED_SIZE) / 100}em` } : {}),
      ...(color ? { color } : {}),
      ...(highlight && highlight !== NO_HIGHLIGHT ? { background: highlight } : {}),
      ...(format.bold === undefined ? {} : { fontWeight: format.bold ? 'bold' : 'normal' }),
      ...(format.italic === undefined ? {} : { fontStyle: format.italic ? 'italic' : 'normal' }),
      ...(underline || strike || link ? { textDecoration: decoration(underline, strike) } : {}),
    };
    return Object.keys(style).length ? style : undefined;
  };
}

export const showsBullet = (line: string, format: ParagraphFormat | undefined) => {
  const at = format?.bullet ? line.search(/\S/) : -1;
  return at >= 0 && line[at] === '•' ? at : -1;
};

export function withBullet(piece: TextPiece, at: number, bullet: string | undefined): string {
  const index = at - piece.start;
  return at < 0 || !bullet || index < 0 || index >= piece.text.length ? piece.text : piece.text.slice(0, index) + bullet + piece.text.slice(index + 1);
}
