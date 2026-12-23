type ExcelFormat = number | string;
type SystemNumberFormat = { pattern: string; excel?: ExcelFormat };
type NumberFormatIndex = { reconcile: (model: { styles?: { index?: { numFmt?: (string | undefined)[] } } }, options: unknown) => void };

const SHORT_DATE = 'dd/mm/yyyy';
const LONG_DATE = 'dd mmmm yyyy';
const TIME = 'h:mm:ss';
const LONG_TIME = 'h:mm:ss AM/PM';

export const BUILT_IN: Record<number, string> = {
  5: '#,##0 "₫";-#,##0 "₫"',
  6: '#,##0 "₫";[Red]-#,##0 "₫"',
  7: '#,##0.00 "₫";-#,##0.00 "₫"',
  8: '#,##0.00 "₫";[Red]-#,##0.00 "₫"',
  14: SHORT_DATE,
  15: 'dd-mmm-yy',
  16: 'dd-mmm',
  22: `${SHORT_DATE} h:mm`,
  ...Object.fromEntries([27, 28, 29, 30, 31, 36, 50, 51, 52, 53, 54, 55, 56, 57, 58].map((id) => [id, SHORT_DATE])),
  ...Object.fromEntries([32, 33, 34, 35].map((id) => [id, TIME])),
  37: '#,##0;-#,##0',
  38: '#,##0;[Red]-#,##0',
  39: '#,##0.00;-#,##0.00',
  40: '#,##0.00;[Red]-#,##0.00',
  41: '_-* #,##0_-;-* #,##0_-;_-* "-"_-;_-@_-',
  42: '_-* #,##0 "₫"_-;-* #,##0 "₫"_-;_-* "-" "₫"_-;_-@_-',
  43: '_-* #,##0.00_-;-* #,##0.00_-;_-* "-"??_-;_-@_-',
  44: '_-* #,##0.00 "₫"_-;-* #,##0.00 "₫"_-;_-* "-"?? "₫"_-;_-@_-',
  47: 'mm:ss.0',
};

const BINARY_READER_IDS: Record<string, number> = {
  'm/d/yy': 14,
  'd-mmm-yy': 15,
  'd-mmm': 16,
  'm/d/yy h:mm': 22,
  '#,##0 ;(#,##0)': 37,
  '#,##0 ;[Red](#,##0)': 38,
  '#,##0.00;(#,##0.00)': 39,
  '#,##0.00;[Red](#,##0.00)': 40,
  'mmss.0': 47,
};

const MARKER = /^\[office23:(\d+)\]/;
const SYSTEM_DATE = /^\[\$-(?:F800|x-sysdate)\]/i;
const SYSTEM_TIME = /^\[\$-(?:F400|x-systime)\]/i;

const systemPattern = (excel: ExcelFormat) => {
  if (typeof excel === 'number') return BUILT_IN[excel];
  if (SYSTEM_DATE.test(excel)) return LONG_DATE;
  return SYSTEM_TIME.test(excel) ? LONG_TIME : undefined;
};

export function nameBuiltInFormats(reader: unknown) {
  const target = reader as NumberFormatIndex;
  const reconcile = target.reconcile;
  if (typeof reconcile !== 'function') return;
  target.reconcile = function named(model, options) {
    const index = model.styles?.index?.numFmt;
    if (index) for (const [id, pattern] of Object.entries(BUILT_IN)) index[Number(id)] ??= `[office23:${id}]${pattern}`;
    return reconcile.call(this, model, options);
  };
}

export function importedNumberFormat(code: string): SystemNumberFormat {
  const id = MARKER.exec(code)?.[1];
  if (id) return { pattern: BUILT_IN[Number(id)], excel: Number(id) };
  const pattern = systemPattern(code);
  return pattern ? { pattern, excel: code } : { pattern: code };
}

export function binaryNumberFormat(code: string): SystemNumberFormat {
  const excel = BINARY_READER_IDS[code];
  return excel ? { pattern: BUILT_IN[excel], excel } : importedNumberFormat(code);
}

export function exportedNumberFormat(format: SystemNumberFormat): string {
  if (format.excel === undefined || systemPattern(format.excel) !== format.pattern) return format.pattern;
  return typeof format.excel === 'number' ? `[office23:${format.excel}]${format.pattern}` : format.excel;
}

export function restoreBuiltInFormats(styles: string): string {
  const ids = new Map<string, string>();
  const kept = styles.replace(/<numFmt\b[^>]*?\/>/g, (element) => {
    const builtIn = /\bformatCode="\[office23:(\d+)\]/.exec(element)?.[1];
    const id = /\bnumFmtId="(\d+)"/.exec(element)?.[1];
    if (!builtIn || !id) return element;
    ids.set(id, builtIn);
    return '';
  });
  if (!ids.size) return styles;
  return kept
    .replace(/(<numFmts\b[^>]*?)\s+count="\d+"([^>]*>)([\s\S]*?)<\/numFmts>/, (_, before: string, after: string, body: string) => {
      const count = body.match(/<numFmt\b/g)?.length ?? 0;
      return count ? `${before} count="${count}"${after}${body}</numFmts>` : '';
    })
    .replace(/(<xf\b[^>]*?\bnumFmtId=")(\d+)"/g, (whole, before: string, id: string) => (ids.has(id) ? `${before}${ids.get(id)}"` : whole));
}
