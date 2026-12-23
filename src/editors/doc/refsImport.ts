import type { CitationSource } from '../../lib/storage';

type ParsedSource = Omit<CitationSource, 'id'>;

const LATEX_ACCENTS: Record<string, string> = { "'": '\u0301', '`': '\u0300', '^': '\u0302', '"': '\u0308', '~': '\u0303', '=': '\u0304', '.': '\u0307', u: '\u0306', v: '\u030c', H: '\u030b', c: '\u0327', k: '\u0328', r: '\u030a', d: '\u0323', h: '\u0309' };
const LATEX_LETTERS: Record<string, string> = { ss: 'ß', ae: 'æ', AE: 'Æ', oe: 'œ', OE: 'Œ', o: 'ø', O: 'Ø', aa: 'å', AA: 'Å', l: 'ł', L: 'Ł', dj: 'đ', DJ: 'Đ', i: 'i', j: 'j' };

const accented = (_: string, accent: string, letter: string) => `${letter.replace('\\', '')}${LATEX_ACCENTS[accent]}`;

const decodeLatex = (value: string) => {
  let text = value;
  for (let round = 0; round < 3; round++) {
    text = text
      .replace(/\\(['`^"~=.])\s*\{?(\\?\p{L}\p{M}*)\}?/gu, accented)
      .replace(/\\([uvHckrdh])\s*\{(\\?\p{L}\p{M}*)\}/gu, accented);
  }
  return text
    .replace(/\\(ss|ae|AE|oe|OE|aa|AA|dj|DJ|[oOlLij])(?![A-Za-z])\s?/g, (_, name: string) => LATEX_LETTERS[name])
    .replace(/\\([&%$#_])/g, '$1')
    .replace(/(^|[^\\/])~/g, '$1 ')
    .normalize('NFC');
};

const cleanBibValue = (value: string, name = '') => (name === 'url' || name === 'doi' ? value.replace(/\\([&%$#_~])/g, '$1') : decodeLatex(value)).replace(/[{}]/g, '').replace(/\s+/g, ' ').trim();

const doiUrl = (doi: string) => (doi ? `https://doi.org/${doi.replace(/^(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)/i, '')}` : '');

const readBibValue = (text: string, start: number) => {
  let i = start;
  while (i < text.length && /\s/.test(text[i])) i++;
  const open = text[i];
  if (open === '{') {
    let depth = 0;
    let j = i;
    for (; j < text.length; j++) {
      if (text[j] === '{') depth++;
      else if (text[j] === '}') {
        depth--;
        if (depth === 0) break;
      }
    }
    return { value: text.slice(i + 1, j), end: j + 1 };
  }
  if (open === '"') {
    let j = i + 1;
    let depth = 0;
    for (; j < text.length; j++) {
      if (text[j] === '{') depth++;
      else if (text[j] === '}') depth--;
      else if (text[j] === '"' && depth === 0) break;
    }
    return { value: text.slice(i + 1, j), end: j + 1 };
  }
  let j = i;
  while (j < text.length && !/[,}\n#]/.test(text[j])) j++;
  return { value: text.slice(i, j).trim(), end: j };
};

const bibType = (kind: string): CitationSource['type'] => {
  if (/book|inbook|incollection/.test(kind)) return 'book';
  if (/article|inproceedings|conference/.test(kind)) return 'article';
  if (/online|misc|electronic|www/.test(kind)) return 'web';
  if (/report|techreport|thesis/.test(kind)) return 'report';
  return 'other';
};

export function parseBibtex(text: string): ParsedSource[] {
  const list: ParsedSource[] = [];
  const entry = /@(\w+)\s*\{/g;
  let match: RegExpExecArray | null;
  while ((match = entry.exec(text))) {
    const kind = match[1].toLowerCase();
    if (kind === 'comment' || kind === 'string' || kind === 'preamble') continue;
    let i = match.index + match[0].length;
    const comma = text.indexOf(',', i);
    if (comma < 0) break;
    i = comma + 1;
    const fields: Record<string, string> = {};
    while (i < text.length) {
      while (i < text.length && /[\s,]/.test(text[i])) i++;
      if (text[i] === '}' || i >= text.length) break;
      const equal = text.indexOf('=', i);
      if (equal < 0) break;
      const name = text.slice(i, equal).trim().toLowerCase();
      let read = readBibValue(text, equal + 1);
      let value = read.value;
      while (/^\s*#/.test(text.slice(read.end, read.end + 40))) {
        read = readBibValue(text, text.indexOf('#', read.end) + 1);
        value += read.value;
      }
      fields[name] = cleanBibValue(value, name);
      i = read.end;
    }
    entry.lastIndex = i;
    if (!fields.title) continue;
    const type = bibType(kind);
    const container = fields.journal ?? fields.journaltitle ?? fields.booktitle;
    list.push({
      type,
      authors: (fields.author ?? fields.editor ?? '').split(/\s+and\s+/i).filter(Boolean).join('; '),
      title: fields.title,
      year: fields.year ?? (fields.date ?? '').slice(0, 4),
      publisher: (type === 'article' ? container ?? fields.publisher : fields.publisher ?? container) ?? fields.institution ?? fields.school ?? '',
      url: fields.url ?? doiUrl(fields.doi ?? ''),
      pages: fields.pages?.replace(/--/g, '-') ?? '',
    });
  }
  return list;
}

const risType = (kind: string): CitationSource['type'] => {
  if (['BOOK', 'CHAP', 'EBOOK', 'ECHAP'].includes(kind)) return 'book';
  if (['JOUR', 'JFULL', 'CONF', 'CPAPER', 'MGZN', 'NEWS'].includes(kind)) return 'article';
  if (['ELEC', 'WEB', 'BLOG'].includes(kind)) return 'web';
  if (['RPRT', 'THES', 'STAND'].includes(kind)) return 'report';
  return 'other';
};

export function parseRis(text: string): ParsedSource[] {
  const list: ParsedSource[] = [];
  let current: Record<string, string[]> | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const match = /^([A-Z][A-Z0-9])\s{1,2}-\s?(.*)$/.exec(raw.trimEnd());
    if (!match) continue;
    const [, tag, value] = match;
    if (tag === 'TY') {
      current = { TY: [value.trim()] };
      continue;
    }
    if (!current) continue;
    if (tag === 'ER') {
      const first = (...tags: string[]) => tags.map((t) => current?.[t]?.[0]).find(Boolean) ?? '';
      const title = first('TI', 'T1', 'CT', 'BT');
      if (title) {
        const startPage = first('SP');
        const endPage = first('EP');
        const type = risType(first('TY'));
        list.push({
          type,
          authors: [...(current.AU ?? []), ...(current.A1 ?? [])].join('; '),
          title,
          year: first('PY', 'Y1', 'DA').slice(0, 4),
          publisher: type === 'article' ? first('JF', 'T2', 'JO', 'PB') : first('PB', 'JF', 'T2', 'JO'),
          url: first('UR') || doiUrl(first('DO')),
          pages: startPage && endPage ? `${startPage}-${endPage}` : startPage,
        });
      }
      current = null;
      continue;
    }
    (current[tag] ??= []).push(value.trim());
  }
  return list;
}

const BIB_KIND: Record<CitationSource['type'], string> = { book: 'book', article: 'article', web: 'online', report: 'techreport', other: 'misc' };

export function exportBibtex(sources: CitationSource[]) {
  return sources.map((source, index) => {
    const fields = [
      ['title', source.title],
      ['author', source.authors.split(';').map((a) => a.trim()).filter(Boolean).join(' and ')],
      ['year', source.year],
      [source.type === 'article' ? 'journal' : source.type === 'report' ? 'institution' : 'publisher', source.publisher],
      ['pages', source.pages],
      ['url', source.url],
    ].filter(([, value]) => value);
    return `@${BIB_KIND[source.type]}{ref${index + 1},\n${fields.map(([name, value]) => `  ${name} = {${value}}`).join(',\n')}\n}`;
  }).join('\n\n');
}

export function parseSourcesFile(name: string, text: string) {
  const lower = name.toLowerCase();
  if (lower.endsWith('.ris')) return parseRis(text);
  if (lower.endsWith('.bib') || lower.endsWith('.bibtex')) return parseBibtex(text);
  return /^TY\s+-/m.test(text) ? parseRis(text) : parseBibtex(text);
}
