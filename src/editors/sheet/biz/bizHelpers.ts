import { coerceImportedCell } from '../excelParity';
import { fuzzyMatch, removeVietnameseAccents } from '../../../lib/vietnamUtils';

export type BizCell = string | number | boolean | null;

export const dedupKey = (row: readonly BizCell[], columns: readonly boolean[]): string =>
  JSON.stringify(columns.map((picked, i) => (picked ? String(row[i] ?? '').normalize('NFC') : '')));

export const cleanTitleCase = (text: string): string =>
  text.toLowerCase().replace(/(^|\s)([^\p{L}\p{N}\s]*)(\p{L})/gu, (_match, lead: string, marks: string, letter: string) => `${lead}${marks}${letter.toUpperCase()}`);

export const splitColumn = (
  headers: readonly string[],
  rows: readonly (readonly BizCell[])[],
  column: number,
  separator: string
): { headers: string[]; rows: BizCell[][]; sources: number[] } | null => {
  if (!separator) return null;
  const pieces = rows.map((row): BizCell[] => {
    const value = row[column] ?? null;
    const text = String(value ?? '');
    const parts = separator === ' ' ? text.trim().split(/\s+/) : text.split(separator).map((part) => part.trim());
    return parts.length > 1 ? parts.map(coerceImportedCell) : [value];
  });
  const width = maxLength(pieces);
  if (width < 2) return null;
  const base = headers[column] ?? 'Col';
  const names = Array.from({ length: width }, (_, i) => `${base}_${i + 1}`);
  return {
    headers: [...headers.slice(0, column), ...names, ...headers.slice(column + 1)],
    rows: rows.map((row, r) => [...row.slice(0, column), ...names.map((_, i) => pieces[r][i] ?? ''), ...row.slice(column + 1)]),
    sources: headers.flatMap((_, i) => (i === column ? names.map((_name, part) => (part === 0 ? column : -1)) : [i])),
  };
};

const maxLength = (lists: readonly (readonly unknown[])[]) => lists.reduce((most, list) => Math.max(most, list.length), 0);

export type ReconcileRow = { valA: string; bestMatch: string; score: number };

const foldText = (text: string) => removeVietnameseAccents(text).toLowerCase().trim();

export const createReconciler = (rows: readonly (readonly BizCell[])[], columnA: number, columnB: number): ReconcileRow[] => {
  const targets = new Map<string, string>();
  for (const row of rows) {
    const text = String(row[columnB] ?? '');
    const folded = foldText(text);
    if (text.trim() && !targets.has(folded)) targets.set(folded, text);
  }
  const candidates = [...targets];
  const known = new Map<string, { bestMatch: string; score: number }>();
  const search = (folded: string) => {
    const exact = targets.get(folded);
    if (exact !== undefined) return { bestMatch: exact, score: 1 };
    let bestMatch = '';
    let score = 0;
    for (const [target, original] of candidates) {
      const shorter = Math.min(target.length, folded.length);
      if (shorter / Math.max(target.length, folded.length, 1) <= score) continue;
      const next = fuzzyMatch(folded, target, false);
      if (next > score) {
        score = next;
        bestMatch = original;
      }
    }
    return { bestMatch, score };
  };
  return rows.map((row) => {
    const valA = String(row[columnA] ?? '').trim();
    if (!valA) return { valA, bestMatch: '', score: 0 };
    const folded = foldText(valA);
    const found = known.get(folded) ?? search(folded);
    known.set(folded, found);
    return { valA, ...found };
  });
};

export const reconcileStatus = (score: number, thresholdPercent: number): 'exact' | 'partial' | 'missing' =>
  score === 1 ? 'exact' : score > 0 && score >= thresholdPercent / 100 ? 'partial' : 'missing';

export const matchPercent = (score: number): number => (score === 1 ? 100 : Math.min(99, Math.round(score * 100)));

export const quoteSqlColumn = (header: string): string => {
  if (!header.includes('"')) return `"${header}"`;
  if (!header.includes('`')) return `\`${header}\``;
  return header.includes(']') ? `"${header}"` : `[${header}]`;
};

const pad = (n: number | string) => String(n).padStart(2, '0');

export const marketTimeText = (raw: string | null | undefined): string => {
  if (!raw) return '';
  const text = raw.trim();
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (day) return `${day[3]}/${day[2]}/${day[1]}`;
  const local = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2})(?::\d{2})?\s*([AP]M)?)?$/i.exec(text);
  if (local) {
    const half = local[6]?.toUpperCase();
    const [date, month] = half ? [local[2], local[1]] : [local[1], local[2]];
    const hour = half ? (Number(local[4]) % 12) + (half === 'PM' ? 12 : 0) : local[4];
    const clock = local[4] === undefined ? '' : ` ${pad(hour)}:${local[5]}`;
    return `${pad(date)}/${pad(month)}/${local[3]}${clock}`;
  }
  const parsed = new Date(text);
  if (Number.isNaN(parsed.getTime())) return raw;
  return `${pad(parsed.getDate())}/${pad(parsed.getMonth() + 1)}/${parsed.getFullYear()} ${pad(parsed.getHours())}:${pad(parsed.getMinutes())}`;
};

export const refreshedSelection = (previousIds: readonly string[], selected: ReadonlySet<string>, nextIds: readonly string[]): Set<string> => {
  const known = new Set(previousIds);
  return new Set(nextIds.filter((id) => !known.has(id) || selected.has(id)));
};

export const formulaAsText = (formula: string | null | undefined): string => (formula ? ` ${formula}` : '');

export const percentText = (part: number, total: number): string =>
  total ? `${((part / total) * 100).toLocaleString('vi-VN', { maximumFractionDigits: 1 })}%` : '0%';
