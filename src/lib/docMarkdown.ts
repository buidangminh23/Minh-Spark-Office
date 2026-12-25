import type { JSONContent } from '@tiptap/react';
import { conversionTableGrid } from './officeConversionTables';
import { withoutDeletedText } from './docRevisions';

type Mark = { type: string; attrs?: Record<string, unknown> };

const INLINE = new Set(['text', 'hardBreak', 'image', 'equation', 'footnote', 'mergeField', 'mergeBlock']);
const WRAPS: Record<string, [string, string, string]> = { bold: ['**', '**', 'strong'], italic: ['*', '*', 'em'], strike: ['~~', '~~', 's'], underline: ['<u>', '</u>', 'u'], superscript: ['<sup>', '</sup>', 'sup'], subscript: ['<sub>', '</sub>', 'sub'] };
const WORD = /[\p{L}\p{N}]/u;
const PUNCTUATION = /[\p{P}\p{S}]/u;
const BLOCK_START = /^(?:(#{1,6})(?=\s|$)|(>)|([-+*])(?=\s|$)|(-{2,}|=+)\s*$|(\d{1,9})([.)])(?=\s|$)|(~~~|\|))/;

const escapeText = (text: string) => {
  const escaped = text
    .replace(/[\\`*[\]]/g, '\\$&')
    .replace(/_/g, (mark, at: number, whole: string) => (WORD.test(whole[at - 1] ?? '') && WORD.test(whole[at + 1] ?? '') ? mark : `\\${mark}`))
    .replace(/~(?=~)|(?<=~)~/g, '\\~')
    .replace(/<(?=[a-z/!?])/gi, '\\<')
    .replace(/&(?=#?\w+;)/g, '\\&');
  return (text.match(/\$/g)?.length ?? 0) > 1 ? escaped.replace(/\$/g, '\\$') : escaped;
};

const escapeLineStart = (line: string) => line.replace(/^[ \t]+/, '').replace(BLOCK_START, (whole, _hash, _quote, _bullet, _rule, digits?: string) => (digits ? `${digits}\\${whole.slice(digits.length)}` : `\\${whole}`));

const codeSpan = (text: string) => {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(longest + 1);
  const pad = /^`|`$|^ .* $/.test(text) ? ' ' : '';
  return `${fence}${pad}${text}${pad}${fence}`;
};

const linkTarget = (href: string) => href.replace(/[\s()<>\\]/g, (char) => encodeURIComponent(char).replace('(', '%28').replace(')', '%29'));

const sameMark = (a: Mark, b?: Mark) => Boolean(b) && a.type === b!.type && (a.type !== 'link' || a.attrs?.href === b!.attrs?.href);

const visibleMarks = (node: JSONContent) => ((node.marks ?? []) as Mark[]).filter((mark) => WRAPS[mark.type] || (mark.type === 'link' && mark.attrs?.href));

export function jsonToMarkdown(source?: JSONContent): string {
  if (!source) return '';
  const root = withoutDeletedText(source);
  const notes: string[] = [];
  let cellDepth = 0;

  const lineBreak = () => (cellDepth ? '<br>' : '  \n');

  const leaf = (node: JSONContent): string => {
    switch (node.type) {
      case 'text': {
        const text = String(node.text ?? '').replace(/\r\n?/g, '\n');
        if ((node.marks ?? []).some((mark) => mark.type === 'code')) return text.trim() ? codeSpan(text.replace(/\n/g, ' ')) : text;
        if (/^\$[^$\n]*\\[a-z][^$\n]*\$$/i.test(text)) return text;
        return text.split('\n').map(escapeText).join(lineBreak());
      }
      case 'hardBreak': return lineBreak();
      case 'image': return `![${escapeText(String(node.attrs?.alt || 'image')).replace(/\n/g, ' ')}](${linkTarget(String(node.attrs?.src ?? ''))})`;
      case 'equation': return node.attrs?.latex ? `$${String(node.attrs.latex).replace(/\s+/g, ' ').trim()}$` : '';
      case 'mergeField': return `«${escapeText(String(node.attrs?.name ?? ''))}»`;
      case 'footnote':
        notes.push(String(node.attrs?.text ?? ''));
        return `[^${notes.length}]`;
      default: return inline(node.content ?? []);
    }
  };

  const run = (entries: { node: JSONContent; marks: Mark[] }[]): string => {
    let out = '';
    for (let at = 0; at < entries.length;) {
      const { node, marks } = entries[at];
      if (!marks.length) {
        out += leaf(node);
        at += 1;
        continue;
      }
      const from = at;
      const reach = (mark: Mark) => {
        let end = from;
        while (end < entries.length && entries[end].marks.some((other) => sameMark(mark, other))) end += 1;
        return end;
      };
      const best = marks.map((mark) => ({ mark, end: reach(mark) })).reduce((a, b) => (b.end > a.end || (b.end === a.end && b.mark.type === 'link') ? b : a));
      const inner = run(entries.slice(from, best.end).map((entry) => ({ ...entry, marks: entry.marks.filter((mark) => !sameMark(best.mark, mark)) })));
      const lead = /^(?:\s|<br>)*/.exec(inner)![0];
      const tail = inner.length > lead.length ? /(?:\s|<br>)*$/.exec(inner.slice(lead.length))![0] : '';
      const body = inner.slice(lead.length, inner.length - tail.length);
      const after = entries[best.end]?.node.text?.[0] ?? '';
      at = best.end;
      if (!body) {
        out += inner;
        continue;
      }
      if (best.mark.type === 'link') {
        out += `${lead}[${body}](${linkTarget(String(best.mark.attrs?.href))})${tail}`;
        continue;
      }
      const [open, close, tag] = WRAPS[best.mark.type];
      const edge = (!lead && WORD.test(out.at(-1) ?? '') && PUNCTUATION.test(body[0])) || (!tail && WORD.test(after) && PUNCTUATION.test(body.at(-1) ?? ''));
      const touching = !lead && out.endsWith(open[0]);
      const lopsided = body.startsWith(open[0]) !== body.endsWith(open[0]);
      out += open[0] !== '<' && (edge || touching || lopsided) ? `${lead}<${tag}>${body}</${tag}>${tail}` : `${lead}${open}${body}${close}${tail}`;
    }
    return out;
  };

  const inline = (nodes: JSONContent[]): string => run(nodes.map((node) => ({ node, marks: visibleMarks(node) })));

  const paragraph = (nodes: JSONContent[]) => {
    const text = inline(nodes);
    return cellDepth ? text : text.split('\n').map(escapeLineStart).filter((line, index) => line.trim() || !index).join('\n').trim();
  };

  const indentLines = (text: string, width: number) => text.split('\n').map((line, index) => (index && line ? ' '.repeat(width) + line : line)).join('\n');

  const listItem = (item: JSONContent, marker: string, width = marker.length) => {
    const parts = childBlocks(item.content ?? []);
    const body = parts.map((part, index) => (index ? (part.list && !parts[index - 1].list && !/^(?!1[.)])\d/.test(part.text) ? '\n' : '\n\n') : '') + part.text).join('');
    return `${marker}${indentLines(body, width)}`.trimEnd();
  };

  const childBlocks = (nodes: JSONContent[]) => {
    const parts: { text: string; list: boolean }[] = [];
    let open: JSONContent[] = [];
    let lastList = '';
    let alternate = false;
    const flush = () => {
      const text = open.length ? paragraph(open) : '';
      if (text) {
        parts.push({ text, list: false });
        lastList = '';
      }
      open = [];
    };
    for (const node of nodes) {
      if (INLINE.has(node.type ?? '')) {
        open.push(node);
        continue;
      }
      flush();
      const list = ['bulletList', 'orderedList', 'taskList'].includes(node.type ?? '');
      const family = list ? (node.type === 'orderedList' ? 'ol' : 'ul') : '';
      const other: boolean = list && lastList === family ? !alternate : false;
      const text = block(node, other);
      if (!text) continue;
      alternate = other;
      lastList = family;
      parts.push({ text, list });
    }
    flush();
    return parts;
  };

  const joined = (nodes: JSONContent[]) => childBlocks(nodes).map((part) => part.text).join(cellDepth ? '\n' : '\n\n');

  const block = (node: JSONContent, alternate = false): string => {
    const items = (node.content ?? []).filter((item) => item.type === 'listItem' || item.type === 'taskItem');
    switch (node.type) {
      case 'heading': {
        const level = Math.min(6, Math.max(1, Number(node.attrs?.level) || 1));
        const text = inline(node.content ?? []).replace(/ *\n/g, '<br>').trim().replace(/(^|\s)(#+)$/, '$1\\$2');
        return cellDepth ? text : `${'#'.repeat(level)} ${text}`.trimEnd();
      }
      case 'paragraph': return paragraph(node.content ?? []);
      case 'blockquote': {
        const text = joined(node.content ?? []);
        return cellDepth || !text ? text : text.split('\n').map((line) => (line ? `> ${line}` : '>')).join('\n');
      }
      case 'codeBlock': {
        const text = (node.content ?? []).map((child) => child.text ?? '').join('');
        if (cellDepth) return text.split('\n').map((line) => (line.trim() ? codeSpan(line) : '')).join('\n');
        const fence = '`'.repeat(Math.max(3, ...(text.match(/`+/g) ?? []).map((ticks) => ticks.length + 1)));
        return `${fence}${String(node.attrs?.language || '').replace(/[`\s]/g, '')}\n${text}\n${fence}`;
      }
      case 'bulletList': return items.map((item) => listItem(item, alternate ? '* ' : '- ')).join('\n');
      case 'orderedList': {
        const start = Math.max(0, Math.floor(Number(node.attrs?.start ?? 1)) || 0);
        return items.map((item, index) => listItem(item, `${start + index}${alternate ? ')' : '.'} `)).join('\n');
      }
      case 'taskList': return items.map((item) => listItem(item, `${alternate ? '*' : '-'} [${item.attrs?.checked ? 'x' : ' '}] `, 2)).join('\n');
      case 'horizontalRule':
      case 'pageBreak': return cellDepth ? '' : '---';
      case 'table': {
        if (cellDepth) return conversionTableGrid(node, undefined, (cell) => joined(cell.content ?? []).replace(/ *\n/g, '<br>')).rows.map((row) => row.join(' ')).join('\n');
        cellDepth += 1;
        const { rows } = conversionTableGrid(node, undefined, (cell) => joined(cell.content ?? []).trim().replace(/\|/g, '\\|').replace(/ *\n/g, '<br>'));
        cellDepth -= 1;
        if (!rows[0]?.length) return '';
        const lines = rows.map((row) => `| ${row.join(' | ')} |`);
        lines.splice(1, 0, `| ${rows[0].map(() => '---').join(' | ')} |`);
        return lines.join('\n');
      }
      default: return joined(node.content ?? []);
    }
  };

  const body = INLINE.has(root.type ?? '') ? inline([root]) : block(root);
  if (!notes.length) return body;
  return `${body}\n\n${notes.map((text, index) => `[^${index + 1}]: ${escapeText(text.replace(/\s*\n\s*/g, ' '))}`).join('\n')}`;
}
