export type DelimitedTable = { rows: string[][]; delimiter: string; encoding: string; columns: number };

const CANDIDATE_DELIMITERS = [',', ';', '\t', '|'] as const;
const SAMPLE_LINES = 50;

export const DELIMITER_NAME: Record<string, string> = { ',': 'dấu phẩy', ';': 'dấu chấm phẩy', '\t': 'tab', '|': 'dấu gạch đứng' };

function unmarkedUtf16(bytes: Uint8Array): 'utf-16le' | 'utf-16be' | null {
  const length = Math.min(bytes.length, 4096) & ~1;
  if (length < 4 || bytes.length % 2) return null;
  const zeros = [0, 0];
  for (let index = 0; index < length; index += 1) if (bytes[index] === 0) zeros[index % 2] += 1;
  const threshold = length * 0.2;
  if (zeros[1] > threshold && !zeros[0]) return 'utf-16le';
  return zeros[0] > threshold && !zeros[1] ? 'utf-16be' : null;
}

export function decodeDelimitedBytes(buffer: ArrayBuffer): { text: string; encoding: string } {
  const bytes = new Uint8Array(buffer);
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return { text: new TextDecoder('utf-8').decode(bytes.subarray(3)), encoding: 'UTF-8' };
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return { text: new TextDecoder('utf-16le').decode(bytes.subarray(2)), encoding: 'UTF-16' };
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return { text: new TextDecoder('utf-16be').decode(bytes.subarray(2)), encoding: 'UTF-16' };
  const wide = unmarkedUtf16(bytes);
  if (wide) return { text: new TextDecoder(wide).decode(bytes), encoding: 'UTF-16' };
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), encoding: 'UTF-8' };
  } catch {
    return { text: new TextDecoder('windows-1258').decode(bytes), encoding: 'Windows-1258' };
  }
}

export function parseDelimited(text: string, delimiter: string, maxRows = Number.POSITIVE_INFINITY): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  let index = 0;
  const pushRow = () => { row.push(field); rows.push(row); row = []; field = ''; };
  while (index < text.length && rows.length < maxRows) {
    const char = text[index];
    if (quoted) {
      if (char === '"' && text[index + 1] === '"') { field += '"'; index += 2; continue; }
      if (char === '"') { quoted = false; index += 1; continue; }
      field += char;
      index += 1;
      continue;
    }
    if (char === '"' && field === '') { quoted = true; index += 1; continue; }
    if (char === delimiter) { row.push(field); field = ''; index += 1; continue; }
    if (char === '\r' || char === '\n') {
      pushRow();
      index += char === '\r' && text[index + 1] === '\n' ? 2 : 1;
      continue;
    }
    field += char;
    index += 1;
  }
  if (rows.length < maxRows && (field !== '' || row.length)) pushRow();
  return rows;
}

function delimiterScore(text: string, delimiter: string) {
  const counts = parseDelimited(text, delimiter, SAMPLE_LINES).filter((row) => row.some((cell) => cell.trim())).map((row) => row.length);
  if (!counts.length) return 0;
  const frequency = new Map<number, number>();
  for (const count of counts) frequency.set(count, (frequency.get(count) ?? 0) + 1);
  const [mode, hits] = [...frequency.entries()].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0];
  return mode > 1 ? (hits / counts.length) * 1000 + mode : 0;
}

export function detectDelimiter(text: string, extension: string) {
  if (extension === 'tsv') return '\t';
  const scored = CANDIDATE_DELIMITERS.map((delimiter) => ({ delimiter, score: delimiterScore(text, delimiter) }));
  const best = scored.sort((a, b) => b.score - a.score)[0];
  return best.score > 0 ? best.delimiter : extension === 'csv' ? ',' : '\t';
}

export function readDelimitedTable(buffer: ArrayBuffer, extension: string): DelimitedTable {
  const decoded = decodeDelimitedBytes(buffer);
  let text = decoded.text.normalize('NFC');
  let delimiter = '';
  const directive = /^sep=(.)\r?\n/i.exec(text);
  if (directive) { delimiter = directive[1]; text = text.slice(directive[0].length); }
  delimiter ||= detectDelimiter(text, extension);
  const rows = parseDelimited(text, delimiter);
  while (rows.length && rows[rows.length - 1].every((cell) => cell === '')) rows.pop();
  const columns = rows.reduce((max, row) => Math.max(max, row.length), 0);
  return { rows, delimiter, encoding: decoded.encoding, columns };
}

export type DelimitedCell =
  | { kind: 'text'; value: string }
  | { kind: 'number'; value: number; format?: string }
  | { kind: 'boolean'; value: boolean }
  | { kind: 'date'; value: Date; format: string };

export type DecimalMark = '.' | ',';
export type DateOrder = 'dayFirst' | 'monthFirst' | 'mixed';
export type ColumnConvention = { decimal?: DecimalMark; grouped?: DecimalMark; spaced?: boolean; identifiers?: boolean; dottedCodes?: boolean; fixedDecimals?: boolean; dates?: DateOrder };

const MAX_SAFE_DIGITS = 15;
const FIRST_SUPPORTED_DATE = Date.UTC(1900, 2, 1);
const WIDEST_GENERAL = 11;
const MAX_FORMAT_DECIMALS = 30;
const NUMERIC_TEXT = /^(-?)([\d., \u00a0\u202f]*\d)(\s?%)?$/;
const SPACED = /^[1-9]\d{0,2}([ \u00a0\u202f])\d{3}((?:\1\d{3})*)(?:[.,](\d+))?$/;
const PRICE_GROUPS = /^-?[1-9]\d{0,2}(?:\.\d{3})+$/;
const DONG_MARK = /(?:^|[\s\d(/.,:])(?:đ|₫|vnđ|vnd|đồng)(?:$|[\s)/.,:])/iu;
const DONG_HEADER = /(?<!\p{L})(?:(?<!đánh )giá(?! trị)|tiền|don gia|thanh tien|so tien|gia ban)(?!\p{L})/iu;
const COPPER_OR_CONTRACT = /(?:hợp|dây|lõi|cáp|ống|thanh|kim loại) đồng/giu;
const DOLLAR_MARK = /\$|(?<!\p{L})usd(?!\p{L})/iu;
const ENGLISH_MONEY_HEADER = /(?<!\p{L})(?:price|amount|cost|revenue|salary|payment|subtotal|balance)s?(?!\p{L})/iu;
const IDENTIFIER_HEADER = /(?<!\p{L})(?:mã|sđt|điện thoại|tài khoản|số thẻ|cccd|cmnd|mst|code|id|phone|tel|fax|account|serial|sku)(?!\p{L})/iu;
const MAX_NAMED_COLUMNS = 5;
const GROUPED = /^[1-9]\d{0,2}(?:([.,])\d{3})(?:\1\d{3})*(?:(?!\1)[.,](\d+))?$/;
const SINGLE_MARK = /^(\d*)([.,])(\d+)$/;
const EITHER_READING = /^[1-9]\d{0,2}[.,]\d{3}$/;
const LEADING_ZERO = /^0\d/;
const SCIENTIFIC = /^-?\d(?:[.,](\d+))?E[+-]\d{2,3}$/;
const DOTTED_CODE = /^\d+(?:\.\d+){2,}$/;
export const IP_ADDRESS = /^(?:(?:1\d\d|2[0-4]\d|25[0-5])(?:\.(?=\d)|$)){4}$/;
const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/;
const SLASH_DATE = /^(?=\d+(?:\/\d+\/|\.\d+\.|-\d+-))(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})(?: (\d{1,2}):(\d{2})(?::(\d{2}))?)?$/;

type NumericText = { negative: boolean; percent: string; whole: string; fraction: string; grouped: boolean; decimal?: DecimalMark; mark?: DecimalMark; space?: string; loneSpace?: boolean };

const significantDigits = (text: string) => text.replace(/\D/g, '').replace(/^0+/, '').length;
const otherMark = (mark: DecimalMark): DecimalMark => (mark === '.' ? ',' : '.');
const decimalsFormat = (base: string, decimals: number) => (decimals ? `${base}.${'0'.repeat(decimals)}` : base);

function numericText(text: string): NumericText | null {
  const [, sign, digits, percent = ''] = NUMERIC_TEXT.exec(text) ?? [];
  if (!digits || LEADING_ZERO.test(digits) || IP_ADDRESS.test(digits)) return null;
  const shared = { negative: sign === '-', percent };
  if (/^\d+$/.test(digits)) return { ...shared, whole: digits, fraction: '', grouped: false };
  const spaced = SPACED.exec(digits);
  if (spaced) {
    const [, space, more, fraction = ''] = spaced;
    const whole = (fraction ? digits.slice(0, -fraction.length - 1) : digits).replaceAll(space, '');
    return { ...shared, whole, fraction, grouped: true, space, loneSpace: !more && !fraction, ...(fraction && { decimal: digits.at(-fraction.length - 1) as DecimalMark }) };
  }
  const single = SINGLE_MARK.exec(digits);
  if (single) {
    const mark = single[2] as DecimalMark;
    return { ...shared, whole: single[1], fraction: single[3], grouped: false, mark, ...(!EITHER_READING.test(digits) && { decimal: mark }) };
  }
  const grouped = GROUPED.exec(digits);
  if (!grouped) return null;
  const fraction = grouped[2] ?? '';
  const whole = fraction ? digits.slice(0, -fraction.length - 1) : digits;
  return { ...shared, whole: whole.replace(/[.,]/g, ''), fraction, grouped: true, decimal: otherMark(grouped[1] as DecimalMark) };
}

const isItemNumberShape = (value: NumericText) => value.mark === '.' && !value.negative && !value.percent && /^[1-9]\d{0,2}$/.test(value.whole);

const isUnresolved = (value: NumericText) => Boolean(value.mark && !value.decimal || value.loneSpace);
const isDottedCode = (text: string) => DOTTED_CODE.test(text) && !numericText(text) && !SLASH_DATE.test(text) && !IP_ADDRESS.test(text);

function columnHeader(values: readonly string[]) {
  const first = values.findIndex((value) => numericText(value.trim()));
  return values.slice(0, first < 0 ? 1 : first).join(' ').normalize('NFC').replace(/[_\s-]+/g, ' ').replace(COPPER_OR_CONTRACT, ' ');
}

function moneyGrouping(values: readonly string[], header: string): DecimalMark | undefined {
  const texts = values.map((value) => value.trim());
  const numbers = texts.flatMap((text) => { const value = numericText(text); return value ? [{ text, value }] : []; });
  const marks = new Set(numbers.flatMap(({ value }) => (value.mark ? [value.mark] : [])));
  if (marks.size !== 1 || numbers.some(({ value }) => value.percent)) return undefined;
  const [mark] = marks;
  const amounts = texts.filter((text) => /\d/.test(text) && !numericText(text));
  const dollars = DOLLAR_MARK.test(header) || amounts.some((text) => /^-?\$|\d\s?(?:\$|usd)$/i.test(text));
  if (mark === ',') return dollars || ENGLISH_MONEY_HEADER.test(header) ? ',' : undefined;
  if (dollars) return undefined;
  if (DONG_HEADER.test(header) || DONG_MARK.test(header) || amounts.some((text) => /\d\s?(?:đ|₫|vnđ|vnd|đồng)$/iu.test(text))) return '.';
  const prices = numbers.every(({ text }) => PRICE_GROUPS.test(text))
    && numbers.filter(({ text }) => text.endsWith('000')).length * 2 >= numbers.length
    && numbers.some(({ text }) => /^-?\d{2}/.test(text));
  return prices ? '.' : undefined;
}

export function columnConvention(values: readonly string[]): ColumnConvention {
  const header = columnHeader(values);
  const identifiers = IDENTIFIER_HEADER.test(header);
  const marks = new Set<DecimalMark>();
  const candidates: NumericText[] = [];
  let hierarchical = false;
  let measured = false;
  let spaced = false;
  for (const raw of values) {
    const text = raw.trim();
    const value = numericText(text);
    if (!value) {
      hierarchical ||= isDottedCode(text);
      continue;
    }
    spaced ||= Boolean(value.space && !value.loneSpace);
    if (value.decimal) marks.add(value.decimal);
    if (isItemNumberShape(value)) candidates.push(value);
    else if (value.mark === '.' || value.grouped && value.decimal === '.') measured = true;
  }
  const decimal = marks.size === 1 ? [...marks][0] : undefined;
  const grouped = marks.size || hierarchical || identifiers ? undefined : moneyGrouping(values, header);
  const dotted = decimal === ',' || grouped ? [] : candidates;
  const padded = dotted.some(({ fraction }) => fraction.endsWith('0'));
  const uniform = dotted.length > 1 && dotted.every(({ fraction }) => fraction.length === dotted[0].fraction.length);
  const counted = dotted.some((value, index) => index > 0 && value.whole === dotted[index - 1].whole && Number(value.fraction) - Number(dotted[index - 1].fraction) === 1);
  const fixedDecimals = measured || uniform && !counted;
  const dates = columnDateOrder(values);
  return {
    ...(decimal && { decimal }),
    ...(grouped && { grouped }),
    ...(identifiers ? { identifiers } : spaced && { spaced }),
    ...((hierarchical || padded && !fixedDecimals) && { dottedCodes: true }),
    ...(fixedDecimals && { fixedDecimals }),
    ...(dates && { dates }),
  };
}

function inferNumber(text: string, column: ColumnConvention): DelimitedCell | null {
  const scientific = SCIENTIFIC.exec(text);
  if (scientific) {
    const value = Number(text.replace(',', '.'));
    const canonical = /^-?[1-9]/.test(text) && Number.isFinite(value) && value !== 0 && significantDigits(text.replace(/E.*/, '')) <= MAX_SAFE_DIGITS;
    return canonical ? { kind: 'number', value, format: `${decimalsFormat('0', scientific[1]?.length ?? 0)}E+00` } : null;
  }
  const source = numericText(text);
  if (!source || source.space && (column.identifiers || source.loneSpace && !column.spaced)) return null;
  const decimal = column.decimal ?? (column.grouped && otherMark(column.grouped));
  if (isItemNumberShape(source) && (source.decimal || decimal !== ',') && (column.dottedCodes || source.fraction.endsWith('0') && !column.fixedDecimals)) return null;
  let { whole, fraction, grouped } = source;
  if (source.mark && !source.decimal) {
    if (!decimal) return null;
    if (source.mark !== decimal) [whole, fraction, grouped] = [whole + fraction, '', true];
  }
  const plain = `${source.negative ? '-' : ''}${whole || '0'}${fraction && `.${fraction}`}`;
  const value = Number(plain);
  if (source.negative && value === 0) return null;
  if (significantDigits(whole + fraction) > MAX_SAFE_DIGITS || fraction.length > MAX_FORMAT_DECIMALS) {
    const lossless = !grouped && !source.percent && whole.length <= MAX_SAFE_DIGITS && String(value) === plain;
    return lossless ? { kind: 'number', value } : null;
  }
  const general = !grouped && !source.percent && source.mark !== ',' && whole !== '' && !fraction.endsWith('0') && plain.replace('-', '').length <= WIDEST_GENERAL && String(value) === plain;
  if (general) return { kind: 'number', value };
  const digitGroups = source.space ? whole.replace(/\d/g, '0').replace(/\B(?=(?:0{3})+$)/g, `"${source.space}"`) : '#,##0';
  const format = decimalsFormat(grouped ? digitGroups : whole ? '0' : '#', fraction.length) + source.percent;
  return { kind: 'number', value: source.percent ? Number(`${plain}e-2`) : value, format };
}

function validDate(year: number, month: number, day: number, hour = 0, minute = 0, second = 0) {
  if (year < 1900 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return null;
  const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day && date.getTime() >= FIRST_SUPPORTED_DATE ? date : null;
}

export function columnDateOrder(values: readonly string[]): DateOrder | undefined {
  let dayFirst = false;
  let monthFirst = false;
  for (const value of values) {
    const slash = SLASH_DATE.exec(value.trim());
    if (!slash) continue;
    if (+slash[1] > 12 && +slash[2] <= 12) dayFirst = true;
    else if (+slash[2] > 12 && +slash[1] <= 12) monthFirst = true;
  }
  if (dayFirst && monthFirst) return 'mixed';
  return monthFirst ? 'monthFirst' : dayFirst ? 'dayFirst' : undefined;
}

export function dateTextSerial(text: string): { serial: number; dayOnly: boolean } | null {
  const cell = inferDate(text.trim());
  return cell?.kind === 'date' ? { serial: (cell.value.getTime() - Date.UTC(1899, 11, 30)) / 86400000, dayOnly: !cell.format.includes('h') } : null;
}

function inferDate(text: string, order?: DateOrder): DelimitedCell | null {
  const iso = ISO_DATE.exec(text);
  if (iso) {
    const [, y, m, d, hh, mm, ss] = iso;
    const date = validDate(+y, +m, +d, +(hh ?? 0), +(mm ?? 0), +(ss ?? 0));
    return date ? { kind: 'date', value: date, format: hh ? `yyyy-mm-dd${text[10] === 'T' ? '"T"' : ' '}hh:mm${ss ? ':ss' : ''}` : 'yyyy-mm-dd' } : null;
  }
  const slash = SLASH_DATE.exec(text);
  if (!slash) return null;
  const [, a, b, y, hh, mm, ss] = slash;
  const separator = text[a.length];
  const ambiguous = +a <= 12 && +b <= 12;
  if (ambiguous && order === 'mixed' && +a !== +b) return null;
  const monthFirst = ambiguous ? order === 'monthFirst' : +a <= 12 && +b > 12;
  const date = monthFirst ? validDate(+y, +a, +b, +(hh ?? 0), +(mm ?? 0), +(ss ?? 0)) : validDate(+y, +b, +a, +(hh ?? 0), +(mm ?? 0), +(ss ?? 0));
  if (!date) return null;
  const pattern = [(monthFirst ? 'm' : 'd').repeat(a.length), (monthFirst ? 'd' : 'm').repeat(b.length), 'yyyy'].join(separator);
  return { kind: 'date', value: date, format: hh ? `${pattern} ${'h'.repeat(hh.length)}:mm${ss ? ':ss' : ''}` : pattern };
}

export function inferDelimitedCell(raw: string, column: ColumnConvention = {}): DelimitedCell {
  const text = raw.trim();
  if (!text) return { kind: 'text', value: raw };
  const upper = text.toUpperCase();
  if (upper === 'TRUE' || upper === 'FALSE') return { kind: 'boolean', value: upper === 'TRUE' };
  return inferNumber(text, column) ?? inferDate(text, column.dates) ?? { kind: 'text', value: raw };
}

export function inferDelimitedRows(rows: readonly string[][], columns: number): DelimitedCell[][] {
  const conventions = Array.from({ length: columns }, (_, column) => columnConvention(rows.map((row) => row[column] ?? '')));
  return rows.map((row) => conventions.map((convention, column) => inferDelimitedCell(row[column] ?? '', convention)));
}

export function ambiguousColumnsNotice(rows: readonly string[][]): string | undefined {
  const columns = rows.reduce((max, row) => Math.max(max, row.length), 0);
  const typed = inferDelimitedRows(rows, columns);
  const names = Array.from({ length: columns }, (_, column) => column).flatMap((column) => {
    const texts = rows.map((row) => (row[column] ?? '').trim());
    const values = texts.map(numericText);
    const first = values.findIndex(Boolean);
    if (first < 0 || IDENTIFIER_HEADER.test(columnHeader(texts)) || texts.some(isDottedCode)) return [];
    const unresolved = values.some((value, row) => value && isUnresolved(value) && typed[row][column].kind === 'text');
    const filled = texts.slice(first).filter(Boolean).length;
    if (!unresolved || values.filter(Boolean).length * 2 < filled) return [];
    return [`“${texts.slice(0, first).find(Boolean)?.replace(/\s+/g, ' ').slice(0, 60) ?? column + 1}”`];
  });
  if (!names.length) return undefined;
  const shown = names.slice(0, MAX_NAMED_COLUMNS).join(', ') + (names.length > MAX_NAMED_COLUMNS ? '…' : '');
  return `Cột ${shown} được giữ dạng chữ vì số có thể đọc theo hai cách (ví dụ 1,500 là 1500 hay 1,5). Hãy kiểm tra trước khi tính tổng.`;
}
