import { DEFAULT_FONT, defaultLook, emptyRow, rowOf, type BookLooks, type BorderSide, type Look, type LookAlignment, type LookBorder, type LookFormat, type SheetLook } from './bookLooks';
import { BUILT_IN } from './xlsxSystemFormats';
import { decodeXmlEntities } from './miniXml';
import { escapeXml, writeAttribute } from './xlsxRewrite';

const SPREADSHEET = 'urn:schemas-microsoft-com:office:spreadsheet';
export const EXCEL = 'urn:schemas-microsoft-com:office:excel';
const DIGIT_PIXELS = 7;
const POINTS_PER_PIXEL = 0.75;
const LAST_COLUMN = 255;
const LAST_ROW = 65_535;

const LINES: Record<string, [string, number]> = {
  thin: ['Continuous', 1], medium: ['Continuous', 2], thick: ['Continuous', 3], hair: ['Continuous', 0], dashed: ['Dash', 1], mediumDashed: ['Dash', 2], dotted: ['Dot', 1],
  dashDot: ['DashDot', 1], mediumDashDot: ['DashDot', 2], dashDotDot: ['DashDotDot', 1], mediumDashDotDot: ['DashDotDot', 2], slantDashDot: ['SlantDashDot', 2], double: ['Double', 3],
};
const PATTERNS: Record<string, string> = {
  solid: 'Solid', gray125: 'Gray125', gray0625: 'Gray0625', lightGray: 'Gray25', mediumGray: 'Gray50', darkGray: 'Gray75', darkHorizontal: 'HorzStripe', darkVertical: 'VertStripe',
  darkDown: 'ReverseDiagStripe', darkUp: 'DiagStripe', darkGrid: 'DiagCross', darkTrellis: 'ThickDiagCross', lightHorizontal: 'ThinHorzStripe', lightVertical: 'ThinVertStripe',
  lightDown: 'ThinReverseDiagStripe', lightUp: 'ThinDiagStripe', lightGrid: 'ThinHorzCross', lightTrellis: 'ThinDiagCross',
};
const HORIZONTAL: Record<string, string> = { left: 'Left', center: 'Center', right: 'Right', fill: 'Fill', justify: 'Justify', centerContinuous: 'CenterAcrossSelection', distributed: 'Distributed' };
const VERTICAL: Record<string, string> = { top: 'Top', center: 'Center', bottom: 'Bottom', justify: 'Justify', distributed: 'Distributed' };
const UNDERLINES: Record<string, string> = { single: 'Single', double: 'Double', singleAccounting: 'SingleAccounting', doubleAccounting: 'DoubleAccounting' };
const NAMED_FORMATS: Record<string, number> = { General: 0, 'Short Date': 14, 'Medium Date': 15, 'General Date': 22, 'Long Time': 19, 'Medium Time': 18, 'Short Time': 20, Fixed: 2, Standard: 4, Percent: 10, Scientific: 11 };
const BUILT_IN_CODES: Record<number, string> = {
  1: '0', 2: '0.00', 3: '#,##0', 4: '#,##0.00', 9: '0%', 10: '0.00%', 11: '0.00E+00', 12: '# ?/?', 13: '# ??/??', 15: 'd-mmm-yy', 16: 'd-mmm', 17: 'mmm-yy', 18: 'h:mm AM/PM', 19: 'h:mm:ss AM/PM', 20: 'h:mm', 21: 'h:mm:ss',
  45: 'mm:ss', 46: '[h]:mm:ss', 47: 'mm:ss.0', 48: '##0.0E+0', 49: '@',
};
const POSITIONS: [BorderSide, string][] = [['bottom', 'Bottom'], ['left', 'Left'], ['right', 'Right'], ['top', 'Top']];

const keyOf = (table: Record<string, string>, value: string | null) => Object.entries(table).find(([, name]) => name === value)?.[0];
const numberFormat = ({ id, code }: LookFormat) => code ?? (id === 14 ? 'Short Date' : id === 22 ? 'General Date' : BUILT_IN_CODES[id] ?? BUILT_IN[id]);
const rounded = (value: number) => Math.round(value * 100) / 100;
const attributes = (values: Record<string, string | number | undefined>) => Object.entries(values).filter(([, value]) => value !== undefined).map(([name, value]) => ` ${name}="${escapeXml(String(value))}"`).join('');

function styleXml(look: Look, id: string) {
  const { font, fill, border, alignment } = look;
  const lines = POSITIONS.flatMap(([side, name]) => (border?.[side] ? [[name, border[side]] as const] : []));
  if (border?.diagonal && border.down) lines.push(['DiagonalLeft', border.diagonal]);
  if (border?.diagonal && border.up) lines.push(['DiagonalRight', border.diagonal]);
  const rotation = alignment?.rotation;
  const format = numberFormat(look.format);
  return `<Style ss:ID="${id}"${id === 'Default' ? ' ss:Name="Normal"' : ''}>${[
    `<Alignment${attributes({
      'ss:Horizontal': HORIZONTAL[alignment?.horizontal ?? ''], 'ss:Vertical': VERTICAL[alignment?.vertical ?? 'bottom'] ?? 'Bottom', 'ss:Indent': alignment?.indent,
      'ss:Rotate': rotation && rotation !== 255 ? (rotation > 90 ? 90 - rotation : rotation) : undefined, 'ss:VerticalText': rotation === 255 ? 1 : undefined,
      'ss:ReadingOrder': alignment?.readingOrder === 1 ? 'LeftToRight' : alignment?.readingOrder === 2 ? 'RightToLeft' : undefined,
      'ss:ShrinkToFit': alignment?.shrink ? 1 : undefined, 'ss:WrapText': alignment?.wrap ? 1 : undefined,
    })}/>`,
    `<Borders>${lines.map(([position, line]) => `<Border${attributes({ 'ss:Position': position, 'ss:LineStyle': (LINES[line.style] ?? LINES.thin)[0], 'ss:Weight': (LINES[line.style] ?? LINES.thin)[1], 'ss:Color': line.color })}/>`).join('')}</Borders>`,
    `<Font${attributes({
      'ss:FontName': font.name, 'ss:Size': font.size, 'ss:Color': font.color, 'ss:Bold': font.bold ? 1 : undefined, 'ss:Italic': font.italic ? 1 : undefined, 'ss:StrikeThrough': font.strike ? 1 : undefined,
      'ss:Underline': font.underline && (UNDERLINES[font.underline] ?? 'Single'), 'ss:VerticalAlign': font.script === 'superscript' ? 'Superscript' : font.script === 'subscript' ? 'Subscript' : undefined,
    })}/>`,
    fill ? `<Interior${attributes(fill.pattern === 'solid' ? { 'ss:Color': fill.front ?? '#000000', 'ss:Pattern': 'Solid' } : { 'ss:Color': fill.back, 'ss:Pattern': PATTERNS[fill.pattern] ?? 'Gray50', 'ss:PatternColor': fill.front })}/>` : '<Interior/>',
    format ? `<NumberFormat ss:Format="${escapeXml(format)}"/>` : '<NumberFormat/>',
    `<Protection${attributes({ 'ss:Protected': look.unlocked ? 0 : undefined, 'x:HideFormula': look.hidden ? 1 : undefined })}/>`,
  ].join('')}</Style>`;
}

const styleName = (style: number) => (style ? `s${61 + style}` : 'Default');

function tableXml(body: string, look: SheetLook) {
  const written = new Map<number, Map<number, string>>();
  const covered = new Map<number, [number, number][]>();
  const cover = (row: number, first: number, last: number) => {
    const spans = covered.get(row);
    if (spans) spans.push([first, last]);
    else covered.set(row, [[first, last]]);
  };
  const read = (tag: string, name: string) => Number(new RegExp(`\\bss:${name}="(\\d+)"`).exec(tag)?.[1] ?? 0);
  for (const [, tag, content] of body.matchAll(/<Row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/Row>)/g)) {
    const row = read(tag, 'Index') - 1;
    const cells = new Map<number, string>();
    for (const [cell, open] of (content ?? '').matchAll(/<Cell\b([^>]*?)(?:\/>|>[\s\S]*?<\/Cell>)/g)) {
      const column = read(open, 'Index') - 1;
      const across = read(open, 'MergeAcross');
      const down = read(open, 'MergeDown');
      cells.set(column, cell);
      if (across || down) for (let at = row; at <= row + down; at += 1) cover(at, column, column + across);
    }
    written.set(row, cells);
  }
  const columns = [...look.columns].sort((a, b) => a.first - b.first).filter(({ first }) => first <= LAST_COLUMN).map((column) => {
    const span = Math.min(column.last, LAST_COLUMN) - column.first;
    return `<Column${attributes({ 'ss:Index': column.first + 1, 'ss:StyleID': column.style ? styleName(column.style) : undefined, 'ss:Hidden': column.hidden ? 1 : undefined, 'ss:AutoFitWidth': 0, 'ss:Width': column.width === undefined ? undefined : rounded(column.width * DIGIT_PIXELS * POINTS_PER_PIXEL), 'ss:Span': span || undefined })}/>`;
  });
  const rows = [...new Set([...written.keys(), ...look.rows.keys()])].filter((index) => index <= LAST_ROW).sort((a, b) => a - b).map((index) => {
    const row = look.rows.get(index) ?? emptyRow();
    const cells = new Map(written.get(index));
    for (const [column, cell] of cells) cells.set(column, writeAttribute(cell, 'ss:StyleID', styleName(row.cells.get(column) ?? row.style)));
    const spans = covered.get(index) ?? [];
    for (const [column, style] of row.cells) {
      if (!style || column > LAST_COLUMN || cells.has(column) || spans.some(([first, last]) => column >= first && column <= last)) continue;
      cells.set(column, `<Cell ss:Index="${column + 1}" ss:StyleID="${styleName(style)}"/>`);
    }
    const open = attributes({ 'ss:Index': index + 1, 'ss:StyleID': row.style ? styleName(row.style) : undefined, 'ss:AutoFitHeight': row.custom ? 0 : undefined, 'ss:Height': row.height, 'ss:Hidden': row.hidden ? 1 : undefined });
    return `<Row${open}>${[...cells].sort(([a], [b]) => a - b).map(([, cell]) => cell).join('')}</Row>`;
  });
  if (!columns.length && !rows.length) return '';
  return `<Table${attributes({ 'ss:DefaultColumnWidth': look.defaultWidth && rounded(look.defaultWidth * DIGIT_PIXELS * POINTS_PER_PIXEL), 'ss:DefaultRowHeight': look.defaultHeight })}>${columns.join('')}${rows.join('')}</Table>`;
}

export function withSpreadsheetMlLooks(xml: string, looks: BookLooks) {
  const styled = xml.replace(/<Styles>[\s\S]*?<\/Styles>/, () => `<Styles>${looks.styles.map((look, index) => styleXml(look, styleName(index))).join('')}</Styles>`);
  return styled.replace(/(<Worksheet\b[^>]*\bss:Name="([^"]*)"[^>]*>)([\s\S]*?)<\/Worksheet>/g, (_, open: string, name: string, body: string) => {
    const table = /<Table\b[^>]*?(?:\/>|>([\s\S]*?)<\/Table>)/.exec(body);
    const content = tableXml(table?.[1] ?? '', looks.sheets.get(decodeXmlEntities(name)) ?? { columns: [], rows: new Map() });
    if (table) return `${open}${body.slice(0, table.index)}${content}${body.slice(table.index + table[0].length)}</Worksheet>`;
    const names = /^<Names>[\s\S]*?<\/Names>/.exec(body)?.[0] ?? '';
    return `${open}${names}${content}${body.slice(names.length)}</Worksheet>`;
  });
}

export const elements = (parent: Element | undefined, name: string) => (parent ? Array.from(parent.childNodes).filter((node): node is Element => node.nodeType === 1 && (node as Element).localName === name) : []);
export const value = (element: Element | undefined, name: string, namespace = SPREADSHEET) => element?.getAttributeNS(namespace, name) || null;
const enabled = (text: string | null) => text === '1' || text?.toLowerCase() === 'true';
const color = (text: string | null) => (text && /^#[0-9a-f]{6}$/i.test(text) ? text.toUpperCase() : undefined);

function readFormat(text: string | null): LookFormat {
  if (!text) return { id: 0 };
  if (Object.hasOwn(NAMED_FORMATS, text)) return { id: NAMED_FORMATS[text] };
  const known = Object.entries(BUILT_IN_CODES).find(([, code]) => code === text)?.[0];
  if (known) return { id: Number(known) };
  if (text === 'Long Date') return { id: 164, code: '[$-F800]dddd, mmmm dd, yyyy' };
  if (text === 'Currency') return { id: 8 };
  if (text === 'Euro Currency') return { id: 164, code: '[$€-2] #,##0.00' };
  if (text === 'Yes/No') return { id: 164, code: '"Yes";"Yes";"No"' };
  if (text === 'True/False') return { id: 164, code: '"True";"True";"False"' };
  if (text === 'On/Off') return { id: 164, code: '"On";"On";"Off"' };
  return { id: 164, code: text };
}

function readLook(style: Element, base: Look): Look {
  const look: Look = { ...base, font: { ...base.font } };
  const font = elements(style, 'Font')[0];
  if (font) {
    const underline = keyOf(UNDERLINES, value(font, 'Underline'));
    const script = value(font, 'VerticalAlign')?.toLowerCase();
    const front = color(value(font, 'Color'));
    look.font = {
      name: value(font, 'FontName') ?? base.font.name,
      size: Number(value(font, 'Size')) || base.font.size,
      ...(enabled(value(font, 'Bold')) && { bold: true }),
      ...(enabled(value(font, 'Italic')) && { italic: true }),
      ...(enabled(value(font, 'StrikeThrough')) && { strike: true }),
      ...(underline && { underline }),
      ...((script === 'superscript' || script === 'subscript') && { script }),
      ...(front && { color: front }),
    };
  }
  const interior = elements(style, 'Interior')[0];
  if (interior) {
    const pattern = keyOf(PATTERNS, value(interior, 'Pattern'));
    const main = color(value(interior, 'Color'));
    const other = color(value(interior, 'PatternColor'));
    if (!pattern) delete look.fill;
    else look.fill = pattern === 'solid' ? { pattern, ...(main && { front: main }) } : { pattern, ...(other && { front: other }), ...(main && { back: main }) };
  }
  const borders = elements(style, 'Borders')[0];
  if (borders) {
    const border: LookBorder = {};
    for (const line of elements(borders, 'Border')) {
      const kind = value(line, 'LineStyle');
      const weight = Number(value(line, 'Weight') ?? 0);
      const matches = Object.entries(LINES).filter(([, [name]]) => name === kind);
      const name = (matches.find(([, entry]) => entry[1] === weight) ?? matches[0])?.[0];
      const position = value(line, 'Position') ?? '';
      if (!name) continue;
      const front = color(value(line, 'Color'));
      const side = position.startsWith('Diagonal') ? 'diagonal' : position.toLowerCase() as BorderSide;
      border[side] = { style: name, ...(front && { color: front }) };
      if (position === 'DiagonalLeft') border.down = true;
      if (position === 'DiagonalRight') border.up = true;
    }
    if (Object.keys(border).length) look.border = border;
    else delete look.border;
  }
  const alignment = elements(style, 'Alignment')[0];
  if (alignment) {
    const horizontal = keyOf(HORIZONTAL, value(alignment, 'Horizontal'));
    const vertical = keyOf(VERTICAL, value(alignment, 'Vertical'));
    const rotate = Number(value(alignment, 'Rotate') ?? 0);
    const order = value(alignment, 'ReadingOrder');
    const next: LookAlignment = {
      ...(horizontal && { horizontal }),
      ...(vertical && vertical !== 'bottom' && { vertical }),
      ...(enabled(value(alignment, 'WrapText')) && { wrap: true }),
      ...(enabled(value(alignment, 'ShrinkToFit')) && { shrink: true }),
      ...(Number(value(alignment, 'Indent')) > 0 && { indent: Number(value(alignment, 'Indent')) }),
      ...(enabled(value(alignment, 'VerticalText')) ? { rotation: 255 } : rotate ? { rotation: rotate < 0 ? 90 - rotate : rotate } : {}),
      ...((order === 'LeftToRight' || order === 'RightToLeft') && { readingOrder: order === 'LeftToRight' ? 1 : 2 }),
    };
    if (Object.keys(next).length) look.alignment = next;
    else delete look.alignment;
  }
  const format = elements(style, 'NumberFormat')[0];
  if (format) look.format = readFormat(value(format, 'Format'));
  const protection = elements(style, 'Protection')[0];
  if (protection) {
    delete look.unlocked;
    delete look.hidden;
    if (value(protection, 'Protected') === '0') look.unlocked = true;
    if (enabled(value(protection, 'HideFormula', EXCEL))) look.hidden = true;
  }
  return look;
}

function readStyles(root: Element) {
  const source = new Map(elements(elements(root, 'Styles')[0], 'Style').map((style) => [value(style, 'ID') ?? '', style]));
  const resolved = new Map<string, Look>();
  const normal = source.get('Default') ? readLook(source.get('Default')!, { ...defaultLook(), font: { ...DEFAULT_FONT, name: 'Arial', size: 10 } }) : { ...defaultLook(), font: { ...DEFAULT_FONT, name: 'Arial', size: 10 } };
  resolved.set('Default', normal);
  const resolve = (id: string, seen: Set<string>): Look => {
    const known = resolved.get(id);
    const style = source.get(id);
    if (known || !style || seen.has(id)) return known ?? normal;
    seen.add(id);
    const parent = value(style, 'Parent');
    const look = readLook(style, parent ? resolve(parent, seen) : normal);
    resolved.set(id, look);
    return look;
  };
  for (const id of source.keys()) resolve(id, new Set());
  const ids = [...resolved.keys()];
  return { styles: ids.map((id) => resolved.get(id)!), indexOf: (id: string | null) => (id ? Math.max(0, ids.indexOf(id)) : 0) };
}

export function readSpreadsheetMlLooks(root: Element): BookLooks {
  const { styles, indexOf } = readStyles(root);
  const cache = new Map<string | null, number>();
  const styleOf = (element: Element) => {
    const id = value(element, 'StyleID');
    let index = cache.get(id);
    if (index === undefined) cache.set(id, index = indexOf(id));
    return index;
  };
  const sheets = new Map<string, SheetLook>();
  for (const worksheet of elements(root, 'Worksheet')) {
    const sheet: SheetLook = { columns: [], rows: new Map() };
    const table = elements(worksheet, 'Table')[0];
    const width = Number(value(table, 'DefaultColumnWidth') ?? 0);
    const height = Number(value(table, 'DefaultRowHeight') ?? 0);
    if (width > 0) sheet.defaultWidth = width / POINTS_PER_PIXEL / DIGIT_PIXELS;
    if (height > 0) sheet.defaultHeight = height;
    let column = 0;
    for (const entry of elements(table, 'Column')) {
      const first = Number(value(entry, 'Index') ?? column + 1) - 1;
      const last = first + Number(value(entry, 'Span') ?? 0);
      const points = Number(value(entry, 'Width') ?? 0);
      column = last + 1;
      if (last > LAST_COLUMN * 64) continue;
      sheet.columns.push({ first, last, style: styleOf(entry), ...(points > 0 && { width: points / POINTS_PER_PIXEL / DIGIT_PIXELS }), ...(enabled(value(entry, 'Hidden')) && { hidden: true }) });
    }
    let index = 0;
    for (const entry of elements(table, 'Row')) {
      index = Number(value(entry, 'Index') ?? index + 1);
      const span = Math.min(Number(value(entry, 'Span') ?? 0), LAST_ROW);
      const points = Number(value(entry, 'Height') ?? 0);
      const style = styleOf(entry);
      for (let at = index - 1; at < index + span; at += 1) {
        const row = rowOf(sheet, at);
        row.style = style;
        if (points > 0) row.height = points;
        if (points > 0 && value(entry, 'AutoFitHeight') === '0') row.custom = true;
        if (enabled(value(entry, 'Hidden'))) row.hidden = true;
      }
      let at = 0;
      for (const cell of elements(entry, 'Cell')) {
        const first = Number(value(cell, 'Index') ?? at + 1);
        at = first + Number(value(cell, 'MergeAcross') ?? 0);
        const down = Number(value(cell, 'MergeDown') ?? 0);
        const own = value(cell, 'StyleID') ? styleOf(cell) : style || (sheet.columns.find((item) => first - 1 >= item.first && first - 1 <= item.last)?.style ?? 0);
        for (let line = index - 1; line < index + down; line += 1) for (let place = first - 1; place < at; place += 1) rowOf(sheet, line).cells.set(place, own);
      }
      index += span;
    }
    sheets.set(value(worksheet, 'Name') ?? '', sheet);
  }
  return { styles, sheets };
}
