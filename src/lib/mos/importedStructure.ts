import type { DocContent, FileContent, SheetContent, SheetHeaderFooter, SlideContent } from '../storage';
import { masterForSlide } from '../slideHeaderFooter';
import { foldSlide } from './pptHelpers';

export type Expectation = { label: string; met: (content: FileContent) => boolean };

export const QUOTE = '(?:“([^“”\\n]+)”|"([^"\\n]+)"|‘([^‘’\\n]+)’)';

export function normaliseText(value: string): string {
  return value.normalize('NFC').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, ' ').trim().toLowerCase();
}

export function includesWords(text: string, token: string): boolean {
  const escaped = normaliseText(token).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'u').test(text);
}

type Zone = 'header' | 'footer';
type Position = keyof SheetHeaderFooter;
type BandRequest = {
  zone: Zone;
  position: Position | null;
  pageKind: 'first' | 'even' | 'odd' | null;
  differentFirst: boolean;
  differentOddEven: boolean;
  text: string | null;
  fields: Field[];
  everySlide: boolean;
  slideNumber: number | null;
  hiddenOnTitle: boolean;
};
type Field = 'number' | 'total' | 'sheet' | 'file' | 'date' | 'time';

const POSITIONS: [Position, RegExp][] = [
  ['left', /\b(?:left|ben trai|trai)\b/g],
  ['center', /\b(?:center|centre|middle|o giua|giua)\b/g],
  ['right', /\b(?:right|ben phai|phai)\b/g],
];
const FIELDS: [Field, RegExp][] = [
  ['total', /\b(?:total (?:number of )?pages|number of pages|tong so trang)\b/g],
  ['number', /\b(?:(?:current )?(?:page|slide) numbers?|so trang(?: chieu)?)\b/g],
  ['sheet', /\b(?:(?:work)?sheet name|ten trang tinh)\b/g],
  ['file', /\b(?:(?:file|workbook) name|ten tep)\b/g],
  ['time', /\b(?:current time|gio hien tai)\b/g],
  ['date', /\b(?:(?:current|today's) date|date|ngay hien tai)\b/g],
];
const SHEET_CODES: Record<Field, string> = { number: '&[page]', total: '&[pages]', sheet: '&[sheet]', file: '&[file]', date: '&[date]', time: '&[time]' };
const FIELD_LABELS: Record<Field, string> = { number: '#', total: '##', sheet: '&[Sheet]', file: '&[File]', date: '&[Date]', time: '&[Time]' };
const HIDE_ON_TITLE = /,?\s*(?:\b(?:and|but|va)\b\s*)?\b(?:(?:do not|don't|not) (?:show|display)(?: (?:it|them|this|the footer))? on|except(?: on| for)?|khong (?:hien|hien thi)(?: chan trang)?(?: tren| o)?|tru)\s+(?:the\s+)?(?:title slide|trang (?:chieu )?tieu de)\b/g;
const BAND_WORDS = words(`enter type add insert set change create display displays show shows place put write edit modify make include apply use using
  a an the text word words phrase value custom content contents default primary in into to as of on at for with that which and it is be
  containing contains contain reads reading says displaying section sections area part zone side
  page pages sheet worksheet active current document workbook presentation slide slides all every each entire whole
  nhap go ghi dien them chen dat thiet lap doi sua hien thi bat noi dung chu cum tu van ban gia tri o vao trong tai cho cua la thanh chua voi va mot phan khu vuc vi tri
  tat ca moi toan bo cac trang chieu tinh tai lieu bai thuyet trinh so lam viec hien`);
const TABLE_WORDS = words(`rename name change set give edit the a an table table's tables excel existing as to of in on at for from and with is it be new
  worksheet sheet active current range cell cells containing contains that
  doi dat ten bang cua la thanh tai trong vung o tren trang tinh hien moi tu`);

function words(list: string): Set<string> {
  return new Set(list.trim().split(/\s+/));
}

function onlyKnownWords(text: string, known: ReadonlySet<string>): boolean {
  return (text.match(/[\p{L}\p{N}'’&]+/gu) ?? []).every((word) => known.has(word.replaceAll('’', "'")));
}

function liftQuotes(instruction: string) {
  const quotes: string[] = [];
  const text = foldSlide(instruction.replace(new RegExp(QUOTE, 'gu'), (_, ...parts: (string | undefined)[]) => {
    quotes.push(parts.slice(0, 3).find((part) => part !== undefined)!.trim());
    return ` «${quotes.length - 1}» `;
  }));
  return { text, quotes };
}

function take(text: string, pattern: RegExp): [boolean, string] {
  const rest = text.replace(pattern, ' ');
  return [rest !== text, rest];
}

function parseBand(instruction: string): BandRequest | null {
  const { text: folded, quotes } = liftQuotes(instruction);
  let text = folded.replace(/\b(?:the\s+)?(?:worksheet|sheet|trang tinh)\s*«\d+»|«\d+»\s*(?:worksheet|sheet)\b/g, ' ');
  const [asHeader, withoutHeader] = take(text, /\b(?:headers?|dau trang)\b/g);
  const [asFooter, withoutFooter] = take(withoutHeader, /\b(?:footers?|chan trang)\b/g);
  if (asHeader === asFooter) return null;
  text = withoutFooter.replace(/\b(?:from|tu)\s*«\d+»\s*(?=to\b|as\b|thanh\b|sang\b)/g, ' ').replace(/\bsang\b/g, ' ');
  const [hiddenOnTitle, shown] = take(text, HIDE_ON_TITLE);
  const [differentFirst, noFirst] = take(shown, /\b(?:different first page|trang dau khac(?: biet)?)\b/g);
  const [differentOddEven, noOddEven] = take(noFirst, /\b(?:different odd (?:and|&) even(?: pages?)?|trang chan\s*\/?\s*le khac nhau)\b/g);
  text = noOddEven;
  const fields: Field[] = [];
  for (const [field, pattern] of FIELDS) {
    const [found, rest] = take(text, pattern);
    if (found) fields.push(field);
    text = rest;
  }
  const kinds: BandRequest['pageKind'][] = [];
  for (const [kind, pattern] of [['first', /\b(?:first page|trang dau(?: tien)?)\b/g], ['even', /\b(?:even pages?|trang chan)\b/g], ['odd', /\b(?:odd pages?|trang le)\b/g]] as const) {
    const [found, rest] = take(text, pattern);
    if (found) kinds.push(kind);
    text = rest;
  }
  const positions: Position[] = [];
  for (const [position, pattern] of POSITIONS) {
    const [found, rest] = take(text, pattern);
    if (found) positions.push(position);
    text = rest;
  }
  const slide = /\b(?:slide|trang chieu)\s+(\d{1,3})\b/.exec(text);
  if (slide) text = text.replace(slide[0], ' ');
  const everySlide = /\b(?:all|every|each|entire|whole|presentation|tat ca|moi|toan bo)\b/.test(text);
  const used = [...text.matchAll(/«(\d+)»/g)].map(([, index]) => quotes[Number(index)]);
  text = text.replace(/«\d+»/g, ' ');
  if (used.length > 1 || kinds.length > 1 || positions.length > 1 || (!used.length && !fields.length) || !onlyKnownWords(text, BAND_WORDS)) return null;
  return {
    zone: asHeader ? 'header' : 'footer', position: positions[0] ?? null, pageKind: kinds[0] ?? null, differentFirst, differentOddEven,
    text: used[0] ?? null, fields, everySlide, slideNumber: slide ? Number(slide[1]) : null, hiddenOnTitle,
  };
}

function sheetBand({ printSettings }: SheetContent, { zone, position, text, fields }: BandRequest): boolean {
  const band = printSettings?.[zone];
  const parts = band ? (position ? [band[position]] : [band.left, band.center, band.right]) : [];
  const values = parts.map((part) => normaliseText(part ?? ''));
  return (text === null || values.some((value) => includesWords(value, text))) && fields.every((field) => values.some((value) => value.includes(SHEET_CODES[field])));
}

function docBand({ page }: DocContent, request: BandRequest): boolean {
  const { zone, position, pageKind, text, fields } = request;
  if ((request.differentFirst || pageKind === 'first') && !page.differentFirstPage) return false;
  if ((request.differentOddEven || pageKind === 'even' || pageKind === 'odd') && !page.differentOddEven) return false;
  const value = (pageKind === 'first' ? (zone === 'header' ? page.headerFirst : page.footerFirst) : pageKind === 'even' ? (zone === 'header' ? page.headerEven : page.footerEven) : page[zone]) ?? '';
  const part = position ? value.split('\t')[['left', 'center', 'right'].indexOf(position)] ?? '' : value;
  const place = page.pageNumberPosition ?? 'bottom-right';
  const numbered = part.includes('{page}') || (pageKind !== 'first' && Boolean(page.pageNumbers) && place.startsWith(zone === 'header' ? 'top' : 'bottom') && (!position || place.endsWith(position)));
  return (text === null || includesWords(normaliseText(part), text)) && fields.every(() => numbered);
}

function slideFooter({ presentation }: SlideContent, { text, fields, everySlide, slideNumber, hiddenOnTitle }: BandRequest): boolean {
  const { slides } = presentation;
  const shows = (slide: SlideContent['presentation']['slides'][number]) => {
    const shown = masterForSlide(presentation, slide);
    return Boolean(shown) && (text === null || includesWords(normaliseText(shown!.footerText ?? ''), text))
      && fields.every((field) => (field === 'number' ? Boolean(shown!.showSlideNumber) : Boolean(shown!.dateText)));
  };
  if (slideNumber !== null) return Boolean(slides[slideNumber - 1]) && shows(slides[slideNumber - 1]);
  const isTitle = (slide: (typeof slides)[number], index: number) => slide.layout === 'title' || index === 0;
  const body = slides.filter((slide, index) => !(isTitle(slide, index) && !shows(slide)));
  if (hiddenOnTitle) return !slides.some((slide, index) => isTitle(slide, index) && shows(slide)) && body.length > 0 && body.every(shows);
  return everySlide ? slides.length > 0 && slides.every(shows) : slides.some(shows);
}

function bandExpectations(starter: FileContent, instruction: string): Expectation[] {
  const request = parseBand(instruction);
  if (!request) return [];
  const { zone, text, fields, pageKind, differentFirst, differentOddEven, everySlide, slideNumber, hiddenOnTitle, position } = request;
  const label = [text, ...fields.map((field) => FIELD_LABELS[field])].filter(Boolean).join(' + ');
  const aboutPages = pageKind !== null || differentFirst || differentOddEven;
  const aboutSlides = slideNumber !== null || hiddenOnTitle;
  if (starter.kind === 'sheet' && !aboutPages && !aboutSlides) return [{ label, met: (content) => content.kind === 'sheet' && sheetBand(content, request) }];
  if (starter.kind === 'doc' && !aboutSlides && fields.every((field) => field === 'number')) return [{ label, met: (content) => content.kind === 'doc' && docBand(content, request) }];
  if (starter.kind === 'slide' && zone === 'footer' && !aboutPages && !position && fields.every((field) => field === 'number' || field === 'date')) {
    return [{ label, met: (content) => content.kind === 'slide' && slideFooter(content, { ...request, everySlide }) }];
  }
  return [];
}

type Box = [top: number, left: number, bottom: number, right: number];

function readBox(range: string): Box | null {
  const match = /^\$?([a-z]{1,3})\$?(\d+)(?::\$?([a-z]{1,3})\$?(\d+))?$/i.exec(range.trim());
  if (!match) return null;
  const column = (letters: string) => [...letters.toUpperCase()].reduce((total, letter) => total * 26 + letter.charCodeAt(0) - 64, 0);
  const [, left, top, right = left, bottom = top] = match;
  return [Number(top), column(left), Number(bottom), column(right)];
}

function touches(range: string, wanted: string): boolean {
  const first = readBox(range);
  const second = readBox(wanted);
  return Boolean(first && second && first[0] <= second[2] && second[0] <= first[2] && first[1] <= second[3] && second[1] <= first[3]);
}

const tablesOf = (content: FileContent) => (content.kind === 'sheet' ? content.excel?.tables ?? content.workbook.tables ?? [] : []);

function quoteTableNames(instruction: string, known: readonly string[]) {
  const spoken = known.filter((name) => !TABLE_WORDS.has(name.toLowerCase())).map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const quoted = spoken.length === 0
    ? instruction
    : instruction.replace(new RegExp(`${QUOTE}|(?<![\\p{L}\\p{N}_])(?:${spoken.join('|')})(?![\\p{L}\\p{N}_])`, 'giu'), (match) => (/^[“"‘']/.test(match) ? match : `"${match}"`));
  return quoted.replace(/(?<![\p{L}\p{N}_])(to|as|thành|là)\s+(\p{Lu}[\p{L}\p{N}_.]*[\p{L}\p{N}_])(?=\s*\.?\s*$)/u, '$1 "$2"');
}

function tableExpectations(starter: FileContent, instruction: string): Expectation[] {
  if (starter.kind !== 'sheet') return [];
  const known = tablesOf(starter).map(({ name }) => name);
  const { text: folded, quotes } = liftQuotes(quoteTableNames(instruction, known));
  let sheetName: string | null = null;
  let text = folded.replace(/\b(?:worksheet|sheet|trang tinh)\s*«(\d+)»|«(\d+)»\s*(?:worksheet|sheet)\b/g, (_, after?: string, before?: string) => {
    sheetName = quotes[Number(after ?? before)];
    return ' ';
  });
  const mentionsTable = /\b(?:table|table's|bang)\b/.test(text)
    || [...text.matchAll(/«(\d+)»/g)].some(([, index]) => known.some((name) => name.toLowerCase() === quotes[Number(index)].trim().toLowerCase()));
  if (!mentionsTable || !/\b(?:rename|name|doi ten|dat ten)\b/.test(text)) return [];
  const ranges = [...text.matchAll(/(?<![\p{L}\p{N}])\$?[a-z]{1,3}\$?\d+(?::\$?[a-z]{1,3}\$?\d+)?(?![\p{L}\p{N}])/gu)].map(([range]) => range);
  for (const range of ranges) text = text.replace(range, ' ');
  const names = [...text.matchAll(/«(\d+)»/g)].map(([, index]) => quotes[Number(index)]);
  const renamedFrom = names.length === 2 && /«\d+»[^«]*\b(?:to|as|thanh|la)\s*«\d+»/.test(text) ? names[0] : null;
  text = text.replace(/«\d+»/g, ' ');
  if (ranges.length > 1 || names.length !== (renamedFrom === null ? 1 : 2) || !onlyKnownWords(text, TABLE_WORDS)) return [];
  const wanted = names.at(-1)!;
  const same = (first: string, second: string) => first.trim().toLowerCase() === second.trim().toLowerCase();
  return [{
    label: wanted,
    met: (content) => {
      const tables = tablesOf(content);
      const sheets = content.kind === 'sheet' ? content.workbook.sheets : {};
      return !(renamedFrom !== null && !same(renamedFrom, wanted) && tables.some((table) => same(table.name, renamedFrom)))
        && tables.some((table) => same(table.name, wanted) && (!ranges.length || touches(table.range, ranges[0])) && (sheetName === null || same(sheets[table.sheetId]?.name ?? '', sheetName)));
    },
  }];
}

export function structureExpectations(starter: FileContent, instruction: string): Expectation[] {
  const bands = bandExpectations(starter, instruction);
  return bands.length > 0 ? bands : tableExpectations(starter, instruction);
}
