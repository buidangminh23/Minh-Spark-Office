import type { SSF } from 'xlsx';

const MONTHS = ['Tháng Giêng', 'Tháng Hai', 'Tháng Ba', 'Tháng Tư', 'Tháng Năm', 'Tháng Sáu', 'Tháng Bảy', 'Tháng Tám', 'Tháng Chín', 'Tháng Mười', 'Tháng Mười Một', 'Tháng Mười Hai'];
const DAYS = ['Chủ Nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'];
const SHORT_DAYS = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
const VIETNAMESE = /\[\$[^\]]*-(?:[\da-f]*42a|vi(?:-vn)?)\]/i;
const HALF_DAY = '\ue000';
const NAMED_PARTS = /"[^"]*"|\\.|\[[^\]]*\]|[_*].|am\/pm|m{3,}|d{3,}/gi;

export function vietnameseDate(pattern: string, serial: number, ssf: typeof SSF, date1904: boolean): string | undefined {
  if (!VIETNAMESE.test(pattern) || serial < 0 || !ssf.is_date(pattern)) return undefined;
  const date = ssf.parse_date_code(serial, { date1904 });
  if (!date) return undefined;
  let renamed = false;
  const named = pattern.replace(NAMED_PARTS, (part) => {
    if (part.startsWith('[$-')) return '';
    renamed ||= /^[amd]/i.test(part);
    if (/^a/i.test(part)) return `"${HALF_DAY}"AM/PM`;
    if (/^m/i.test(part)) return `"${part.length === 3 ? `Thg${date.m}` : part.length === 5 ? 'T' : MONTHS[date.m - 1]}"`;
    if (/^d/i.test(part)) return `"${part.length === 3 ? SHORT_DAYS[date.q] : DAYS[date.q]}"`;
    return part;
  });
  return renamed ? ssf.format(named, serial, { date1904 }).replaceAll(`${HALF_DAY}AM`, 'SA').replaceAll(`${HALF_DAY}PM`, 'CH') : undefined;
}
