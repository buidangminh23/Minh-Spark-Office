export function parseJsonBlock<T>(text: string): T | null {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(text);
  const body = (fenced ? fenced[1] : text).trim();
  let start = body.search(/[[{]/);
  while (start >= 0 && start < body.length) {
    const close = body[start] === '[' ? ']' : '}';
    for (let end = body.lastIndexOf(close); end > start; end = body.lastIndexOf(close, end - 1)) {
      try {
        return JSON.parse(body.slice(start, end + 1)) as T;
      } catch {
        continue;
      }
    }
    const next = body.slice(start + 1).search(/[[{]/);
    if (next < 0) break;
    start += next + 1;
  }
  return null;
}

export function asStringList(value: unknown, limit = 50): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.trim() !== '').slice(0, limit);
}

export function parseTranslationRows(value: unknown, count: number): Map<number, string> {
  const rows = new Map<number, string>();
  if (!Array.isArray(value)) return rows;
  for (const row of value) {
    if (!row || typeof row !== 'object') continue;
    const { i, text } = row as { i?: unknown; text?: unknown };
    if (typeof i !== 'number' || !Number.isInteger(i) || i < 0 || i >= count || typeof text !== 'string') continue;
    rows.set(i, text);
  }
  return rows;
}
