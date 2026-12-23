const escapeHtml = (text: string) => text.replace(/[&<>"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char] ?? char);
const PUNCTUATION = /[\p{P}\p{S}]/u;
const INLINE_TAGS = new Set(['u', 'sup', 'sub', 'strong', 'b', 'em', 'i', 's', 'del', 'mark', 'code']);
const UNSAFE_URL = /^(?:javascript|vbscript|data:(?!image\/))/i;
const MAX_DEPTH = 40;
const MAX_LABEL = 5_000;

type Notes = Map<string, string>;
type Token = { html: string; mark?: string; size?: number; count?: number; opens?: boolean; closes?: boolean; before?: string; after?: string };

const unescape = (text: string) => text.replace(/\\([!-/:-@[-`{-~])/g, '$1');
const safeUrl = (url: string) => (UNSAFE_URL.test(Array.from(url).filter((char) => char > ' ').join('')) ? '' : url);

function closingBracket(text: string, start: number) {
  let depth = 0;
  for (let at = start; at < Math.min(text.length, start + MAX_LABEL); at += 1) {
    if (text[at] === '\\') at += 1;
    else if (text[at] === '[') depth += 1;
    else if (text[at] === ']') {
      depth -= 1;
      if (!depth) return at;
    }
  }
  return -1;
}

function destination(text: string, start: number): { url: string; end: number } | null {
  if (text[start] !== '(') return null;
  let at = start + 1;
  while (/\s/.test(text[at] ?? '')) at += 1;
  let url = '';
  if (text[at] === '<') {
    const end = text.indexOf('>', at);
    if (end < 0) return null;
    url = text.slice(at + 1, end);
    at = end + 1;
  } else {
    const from = at;
    let depth = 0;
    for (; at < text.length && !/\s/.test(text[at]); at += 1) {
      if (text[at] === '\\') at += 1;
      else if (text[at] === '(') depth += 1;
      else if (text[at] === ')') {
        if (!depth) break;
        depth -= 1;
      }
    }
    url = text.slice(from, at);
  }
  const rest = /(?:\s+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'))?\s*\)/y;
  rest.lastIndex = at;
  return rest.test(text) ? { url: unescape(url), end: rest.lastIndex } : null;
}

function pairMarks(tokens: Token[]) {
  let openers: number[] = [];
  tokens.forEach((closer, at) => {
    if (!closer.mark) return;
    while (closer.closes && closer.count) {
      const found = openers.findLastIndex((index) => {
        const opener = tokens[index];
        if (opener.mark !== closer.mark || !opener.count) return false;
        if (closer.mark === '~') return opener.count >= 2 && closer.count! >= 2;
        const joint = (opener.closes || closer.opens) && (opener.size! + closer.size!) % 3 === 0;
        return !(joint && (opener.size! % 3 !== 0 || closer.size! % 3 !== 0));
      });
      if (found < 0) break;
      const opener = tokens[openers[found]];
      openers = openers.slice(0, found + 1);
      const size = opener.count! >= 2 && closer.count >= 2 ? 2 : 1;
      const tag = closer.mark === '~' ? 's' : size === 2 ? 'strong' : 'em';
      opener.count! -= size;
      closer.count -= size;
      opener.after = `<${tag}>${opener.after ?? ''}`;
      closer.before = `${closer.before ?? ''}</${tag}>`;
      if (!opener.count) openers.pop();
    }
    if (closer.opens && closer.count) openers.push(at);
  });
  return tokens.map((token) => (token.mark ? `${token.before ?? ''}${token.mark.repeat(token.count ?? 0)}${token.after ?? ''}` : token.html)).join('');
}

function codeEnd(source: string, start: number, size: number) {
  const pattern = /`+/g;
  pattern.lastIndex = start;
  for (let match = pattern.exec(source); match; match = pattern.exec(source)) if (match[0].length === size) return match.index;
  return -1;
}

function inlineHtml(source: string, notes: Notes, depth = 0): string {
  const tokens: Token[] = [];
  const open: string[] = [];
  let text = '';
  const push = (html: string) => {
    if (text) tokens.push({ html: escapeHtml(text) });
    text = '';
    if (html) tokens.push({ html });
  };
  const nested = (value: string) => (depth > 8 ? escapeHtml(value) : inlineHtml(value, notes, depth + 1));
  for (let at = 0; at < source.length;) {
    const char = source[at];
    const rest = (pattern: RegExp) => {
      pattern.lastIndex = at;
      return pattern.exec(source);
    };
    if (char === '\\') {
      if (source[at + 1] === '\n') {
        push('<br>');
        at += 2;
        continue;
      }
      if (/[!-/:-@[-`{-~]/.test(source[at + 1] ?? '')) {
        text += source[at + 1];
        at += 2;
        continue;
      }
    } else if (char === '\n') {
      const hard = / {2,}$/.test(text);
      text = text.replace(/ +$/, '');
      push(hard ? '<br>' : ' ');
      at += 1;
      while (source[at] === ' ') at += 1;
      continue;
    } else if (char === '`') {
      const ticks = rest(/`+/y)![0];
      const end = codeEnd(source, at + ticks.length, ticks.length);
      if (end < 0) {
        text += ticks;
        at += ticks.length;
        continue;
      }
      const code = source.slice(at + ticks.length, end).replace(/\n/g, ' ');
      push(`<code>${escapeHtml(/^ .* $/.test(code) && code.trim() ? code.slice(1, -1) : code)}</code>`);
      at = end + ticks.length;
      continue;
    } else if (char === '!' && source[at + 1] === '[') {
      const close = closingBracket(source, at + 1);
      const target = close > 0 ? destination(source, close + 1) : null;
      if (target) {
        push(`<img src="${escapeHtml(safeUrl(target.url))}" alt="${escapeHtml(unescape(source.slice(at + 2, close)))}">`);
        at = target.end;
        continue;
      }
    } else if (char === '[') {
      const note = rest(/\[\^([^\]\s]+)\]/y);
      if (note && notes.has(note[1])) {
        push(`<sup data-footnote="${escapeHtml(notes.get(note[1])!)}" data-kind="foot"></sup>`);
        at += note[0].length;
        continue;
      }
      const close = closingBracket(source, at);
      const target = close > at + 1 ? destination(source, close + 1) : null;
      if (target) {
        const url = safeUrl(target.url);
        const label = nested(source.slice(at + 1, close));
        push(url ? `<a href="${escapeHtml(url)}">${label}</a>` : label);
        at = target.end;
        continue;
      }
    } else if (char === '<') {
      const link = rest(/<((?:https?:\/\/|mailto:)[^\s<>]+)>/iy);
      if (link) {
        push(`<a href="${escapeHtml(link[1])}">${escapeHtml(link[1])}</a>`);
        at += link[0].length;
        continue;
      }
      if (source.startsWith('<!--', at)) {
        const end = source.indexOf('-->', at + 4);
        if (end > 0) {
          at = end + 3;
          continue;
        }
      }
      const tag = rest(/<(\/?)([a-z][a-z0-9]*)\s*\/?>/iy);
      const name = tag?.[2].toLowerCase() ?? '';
      if (tag && name === 'br') {
        push('<br>');
        at += tag[0].length;
        continue;
      }
      if (tag && INLINE_TAGS.has(name) && (tag[1] ? open.at(-1) === name : new RegExp(`</${name}>`, 'i').test(source.slice(at)))) {
        if (tag[1]) open.pop();
        else open.push(name);
        push(`<${tag[1]}${name}>`);
        at += tag[0].length;
        continue;
      }
    } else if (char === '&') {
      const entity = rest(/&(?:#\d{1,7}|#x[\da-f]{1,6}|[a-z][a-z\d]{1,31});/iy);
      if (entity) {
        push(entity[0]);
        at += entity[0].length;
        continue;
      }
    } else if (char === '$') {
      const math = rest(/(\$\$?)(?=[^\s$])((?:\\.|[^\\$\n])+)\1(?!\d)/y);
      if (math && !/\s$/.test(math[2]) && (math[1] === '$$' || /[\\^_{}]/.test(math[2]))) {
        push(`<span data-latex="${escapeHtml(math[2])}" data-display="${math[1] === '$$'}">${escapeHtml(math[2])}</span>`);
        at += math[0].length;
        continue;
      }
    } else if (char === '*' || char === '_' || char === '~') {
      const size = rest(char === '*' ? /\*+/y : char === '_' ? /_+/y : /~+/y)![0].length;
      const before = source[at - 1] ?? ' ';
      const after = source[at + size] ?? ' ';
      const [spaceBefore, spaceAfter, punctBefore, punctAfter] = [/\s/.test(before), /\s/.test(after), PUNCTUATION.test(before), PUNCTUATION.test(after)];
      const left = !spaceAfter && (!punctAfter || spaceBefore || punctBefore);
      const right = !spaceBefore && (!punctBefore || spaceAfter || punctAfter);
      push('');
      tokens.push({ html: '', mark: char, size, count: size, opens: left && (char !== '_' || !right || punctBefore), closes: right && (char !== '_' || !left || punctAfter) });
      at += size;
      continue;
    }
    text += char;
    at += 1;
  }
  push('');
  return pairMarks(tokens) + open.reverse().map((name) => `</${name}>`).join('');
}

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)[^`]*$/;
const HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/;
const QUOTE = /^ {0,3}>/;
const ITEM = /^( *)([-*+]|\d{1,9}[.)])(?:( +)(.*))?$/;
const NOTE = /^ {0,3}\[\^([^\]\s]+)\]:\s*(.*)$/;
const isRule = (line: string) => /^ {0,3}[-*_]/.test(line) && /^([-*_])\1{2,}$/.test(line.replace(/\s+/g, ''));
const indentOf = (line: string) => line.length - line.trimStart().length;

const splitCells = (row: string) => {
  const cells: string[] = [];
  let cell = '';
  const text = row.trim().replace(/^\|/, '');
  for (let at = 0; at < text.length; at += 1) {
    if (text[at] === '\\' && at + 1 < text.length) {
      cell += text[at + 1] === '|' ? '|' : text[at] + text[at + 1];
      at += 1;
    } else if (text[at] === '|') {
      cells.push(cell.trim());
      cell = '';
    } else cell += text[at];
  }
  if (cell.trim()) cells.push(cell.trim());
  return cells;
};

const isTable = (lines: string[], at: number) => {
  if (!lines[at].includes('|') || !lines[at + 1]?.includes('|')) return false;
  const rules = splitCells(lines[at + 1]);
  return rules.length > 0 && rules.every((rule) => /^:?-+:?$/.test(rule)) && splitCells(lines[at]).length === rules.length;
};

function startsBlock(lines: string[], at: number) {
  const line = lines[at];
  return FENCE.test(line) || HEADING.test(line) || QUOTE.test(line) || isRule(line) || Boolean(ITEM.exec(line)?.[4]?.trim()) || isTable(lines, at);
}

function blocksHtml(lines: string[], notes: Notes, depth: number): string {
  if (depth > MAX_DEPTH) return `<p>${escapeHtml(lines.join(' ').trim())}</p>`;
  const out: string[] = [];
  for (let at = 0; at < lines.length;) {
    const line = lines[at];
    if (!line.trim()) {
      at += 1;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      const code: string[] = [];
      const pad = indentOf(line);
      const end = new RegExp(`^ {0,3}${fence[1][0]}{${fence[1].length},}\\s*$`);
      at += 1;
      while (at < lines.length && !end.test(lines[at])) {
        code.push(lines[at].slice(Math.min(pad, indentOf(lines[at]))));
        at += 1;
      }
      at += 1;
      out.push(`<pre><code${/^[\w+#.-]+$/.test(fence[2]) ? ` class="language-${fence[2]}"` : ''}>${escapeHtml(code.join('\n'))}</code></pre>`);
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      const label = (heading[2] ?? '').trim().replace(/(^|\s)#+$/, '');
      out.push(`<h${heading[1].length}>${inlineHtml(label.trim(), notes)}</h${heading[1].length}>`);
      at += 1;
      continue;
    }
    if (isRule(line)) {
      out.push('<hr>');
      at += 1;
      continue;
    }
    if (/^ {0,3}<!--/.test(line)) {
      let end = at;
      while (end < lines.length && !lines[end].includes('-->')) end += 1;
      if (lines[end]?.trim().endsWith('-->')) {
        at = end + 1;
        continue;
      }
    }
    if (QUOTE.test(line)) {
      const quote: string[] = [];
      while (at < lines.length && lines[at].trim() && (QUOTE.test(lines[at]) || !startsBlock(lines, at))) {
        quote.push(lines[at].replace(/^ {0,3}> ?/, ''));
        at += 1;
      }
      out.push(`<blockquote>${blocksHtml(quote, notes, depth + 1) || '<p></p>'}</blockquote>`);
      continue;
    }
    if (isTable(lines, at)) {
      const head = splitCells(line);
      const aligns = splitCells(lines[at + 1]).map((rule) => (/^:.*:$/.test(rule) ? 'center' : rule.endsWith(':') ? 'right' : ''));
      const rowHtml = (cells: string[], tag: string) => `<tr>${head.map((_, index) => `<${tag}><p${aligns[index] ? ` style="text-align: ${aligns[index]}"` : ''}>${inlineHtml(cells[index] ?? '', notes)}</p></${tag}>`).join('')}</tr>`;
      const rows = [rowHtml(head, 'th')];
      at += 2;
      while (at < lines.length && lines[at].trim() && lines[at].includes('|')) {
        rows.push(rowHtml(splitCells(lines[at]), 'td'));
        at += 1;
      }
      out.push(`<table><tbody>${rows.join('')}</tbody></table>`);
      continue;
    }
    const first = ITEM.exec(line);
    if (first) {
      const { items, next } = collectItems(lines, at, first);
      at = next;
      const ordered = /\d/.test(first[2]);
      const start = ordered ? Number(first[2].slice(0, -1)) : 1;
      const task = /^\[([ xX])\](?:\s+|$)/;
      const isTask = !ordered && items.every((body) => task.test(body[0]));
      const html = items.map((body) => {
        const content = blocksHtml(isTask ? [body[0].replace(task, ''), ...body.slice(1)] : body, notes, depth + 1);
        const wrapped = /^<(?:p|h[1-6])\b/.test(content) ? content : `<p></p>${content}`;
        return isTask ? `<li data-type="taskItem" data-checked="${/^\[x/i.test(body[0])}">${wrapped}</li>` : `<li>${wrapped}</li>`;
      }).join('');
      out.push(isTask ? `<ul data-type="taskList">${html}</ul>` : ordered ? `<ol${start !== 1 ? ` start="${start}"` : ''}>${html}</ol>` : `<ul>${html}</ul>`);
      continue;
    }
    if (line.startsWith('    ')) {
      const code: string[] = [];
      while (at < lines.length && (lines[at].startsWith('    ') || !lines[at].trim())) {
        code.push(lines[at].slice(4));
        at += 1;
      }
      out.push(`<pre><code>${escapeHtml(code.join('\n').trimEnd())}</code></pre>`);
      continue;
    }
    const paragraph: string[] = [];
    let level = 0;
    while (at < lines.length && lines[at].trim()) {
      const setext = paragraph.length ? /^ {0,3}(=+|-+)\s*$/.exec(lines[at]) : null;
      if (setext) {
        level = setext[1][0] === '=' ? 1 : 2;
        at += 1;
        break;
      }
      if (paragraph.length && startsBlock(lines, at)) break;
      paragraph.push(lines[at].trimStart());
      at += 1;
    }
    const html = inlineHtml(paragraph.join('\n').trimEnd(), notes);
    out.push(level ? `<h${level}>${html}</h${level}>` : `<p>${html}</p>`);
  }
  return out.join('');
}

function collectItems(lines: string[], from: number, first: RegExpExecArray) {
  const kind = first[2].slice(-1);
  const base = first[1].length;
  const items: string[][] = [];
  let at = from;
  while (at < lines.length) {
    const item = ITEM.exec(lines[at]);
    if (!item || item[1].length >= base + 2 || item[2].slice(-1) !== kind || isRule(lines[at])) break;
    const gap = item[3]?.length ?? 1;
    const marker = item[1].length + item[2].length;
    const width = marker + (gap > 4 ? 1 : gap);
    const nestedFrom = Math.min(width, item[1].length + 2);
    const body = [(gap > 4 ? ' '.repeat(gap - 1) : '') + (item[4] ?? '')];
    let fenced = FENCE.exec(body[0])?.[1] ?? '';
    at += 1;
    while (at < lines.length) {
      const next = lines[at];
      if (!next.trim()) {
        const ahead = lines.findIndex((value, index) => index > at && value.trim());
        if (ahead < 0 || indentOf(lines[ahead]) < nestedFrom) break;
        body.push('');
        at += 1;
        continue;
      }
      if (indentOf(next) < nestedFrom && (fenced || !body.at(-1)?.trim() || startsBlock(lines, at) || ITEM.test(next))) break;
      const content = next.slice(Math.min(indentOf(next), width));
      const mark = FENCE.exec(content)?.[1] ?? '';
      if (!fenced) fenced = mark;
      else if (mark.startsWith(fenced)) fenced = '';
      body.push(content);
      at += 1;
    }
    items.push(body);
    let ahead = at;
    while (ahead < lines.length && !lines[ahead].trim()) ahead += 1;
    if (ahead < lines.length && ITEM.test(lines[ahead])) at = ahead;
  }
  return { items, next: at };
}

export function markdownToHtml(source: string): string {
  const notes: Notes = new Map();
  const lines: string[] = [];
  let fenced = '';
  for (const raw of source.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.replace(/^[ \t]+/, (space) => space.replace(/\t/g, '    ')).replace(/^( *(?:[-*+]|\d{1,9}[.)]))\t/, '$1 ');
    const fence = FENCE.exec(line.trimStart())?.[1] ?? '';
    if (!fenced) fenced = fence;
    else if (fence.startsWith(fenced)) fenced = '';
    const note = fenced || fence ? null : NOTE.exec(line);
    if (note) notes.set(note[1], unescape(note[2]));
    else lines.push(line);
  }
  return blocksHtml(lines, notes, 0) || '<p></p>';
}
