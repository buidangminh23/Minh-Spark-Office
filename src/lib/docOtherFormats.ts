import type PptxGenJS from 'pptxgenjs';
import JSZip from 'jszip';
import type { JSONContent } from '@tiptap/react';
import { PAGE_SIZES, type PageSettings } from './storage';
import { currentAuthorName } from './currentAuthor';
import { cleanPdfText } from './conversionTypes';
import { conversionNodeText, listMarker } from './officeConversionDocument';
import { conversionTableGrid } from './officeConversionTables';
import { placeTable } from './docExports';
import { imageToPng } from './imagePng';
import { linkedPictureTarget } from './linkedPictures';
import { withoutDeletedText } from './docRevisions';
import { frameLabel, listFrame, outlineFormat, withListMarkers, type ListFrame } from './listFrames';
import { listLabel } from './docxNumbering';

type Mark = { type: string; attrs?: Record<string, unknown> };

const nodeText = (node?: JSONContent): string => (node?.text ?? '') + (node?.content ?? []).map(nodeText).join('');

const blobToDataUrl = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result));
  reader.onerror = () => reject(reader.error ?? new Error('Không đọc được ảnh.'));
  reader.readAsDataURL(blob);
});

const pixelSize = (value: unknown) => (/^\d+(\.\d+)?(px)?$/.test(String(value ?? '')) ? Math.round(Number.parseFloat(String(value))) : 0);

export async function resolveImages(json: JSONContent): Promise<JSONContent> {
  if (json.type === 'image') {
    const src = String(json.attrs?.src ?? '');
    const width = pixelSize(json.attrs?.width);
    const height = pixelSize(json.attrs?.height);
    try {
      let data = src;
      if (/^https?:/i.test(src)) {
        const response = await fetch(src);
        if (response.ok) data = await blobToDataUrl(await response.blob());
      }
      if (/^data:image\/(?:svg|webp|avif)/i.test(data)) data = await imageToPng(data, width, height).catch(() => data);
      const linkedPicture = linkedPictureTarget(json.attrs);
      if (data !== src) return { ...json, attrs: { ...json.attrs, src: data, ...(linkedPicture ? { linkedPicture } : {}) } };
    } catch {
      return json;
    }
    return json;
  }
  if (!json.content) return json;
  return { ...json, content: await Promise.all(json.content.map(resolveImages)) };
}

const collect = (node: JSONContent | undefined, type: string, into: JSONContent[] = []) => {
  if (!node) return into;
  if (node.type === type) into.push(node);
  (node.content ?? []).forEach((child) => collect(child, type, into));
  return into;
};

export function jsonToText(source: JSONContent): string {
  const json = withListMarkers(withoutDeletedText(source));
  const notes: string[] = [];
  const inline = (nodes: JSONContent[] = []): string => nodes.map((node) => {
    if (node.type === 'hardBreak') return '\n';
    if (node.type === 'image') return node.attrs?.alt ? `[Ảnh: ${node.attrs.alt}]` : '[Ảnh]';
    if (node.type === 'footnote') {
      notes.push(String(node.attrs?.text ?? ''));
      return `[${notes.length}]`;
    }
    if (node.type === 'equation') return String(node.attrs?.latex ?? '');
    if (node.type === 'mergeField') return `«${String(node.attrs?.name ?? '')}»`;
    return node.text ?? inline(node.content);
  }).join('');
  const block = (node: JSONContent, indent = ''): string[] => {
    switch (node.type) {
      case 'bulletList': return (node.content ?? []).flatMap((item) => listItem(item, `${indent}• `, `${indent}  `));
      case 'orderedList': return (node.content ?? []).flatMap((item, i) => listItem(item, `${indent}${`${listMarker(node, i)} `.trimStart()}`, `${indent}   `));
      case 'taskList': return (node.content ?? []).flatMap((item) => listItem(item, `${indent}${item.attrs?.checked ? '[x]' : '[ ]'} `, `${indent}    `));
      case 'table': return (node.content ?? []).map((row) => (row.content ?? []).map((cell) => (cell.content ?? []).map((child) => block(child).join('\n')).join('\n').trim()).join('\t'));
      case 'codeBlock': return nodeText(node).split('\n').map((line) => `${indent}${line}`);
      case 'image':
      case 'equation': return [`${indent}${inline([node])}`];
      case 'horizontalRule': return ['----------'];
      case 'pageBreak': return ['\f'];
      case 'paragraph':
      case 'heading': return [`${indent}${inline(node.content)}`];
      default: return (node.content ?? []).flatMap((child) => block(child, indent));
    }
  };
  const listItem = (item: JSONContent, first: string, rest: string) => (item.content ?? []).flatMap((child, i) => {
    const lines = block(child, rest);
    return i === 0 && lines.length ? [`${first}${lines[0].startsWith(rest) ? lines[0].slice(rest.length) : lines[0]}`, ...lines.slice(1)] : lines;
  });
  const body = (json.content ?? []).flatMap((node) => block(node)).join('\n');
  return notes.length ? `${body}\n\n----------\n${notes.map((text, i) => `[${i + 1}] ${text}`).join('\n')}\n` : `${body}\n`;
}

const tableRows = (table: JSONContent) => conversionTableGrid(table, undefined, (cell) => conversionNodeText(cell).trim()).rows;

export const tablesOf = (json: JSONContent) => collect(json, 'table').map(tableRows);

const csvCell = (value: string) => (/[",\n\r]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value);
export const tableToCsv = (rows: string[][]) => new Blob([`\uFEFF${rows.map((row) => row.map(csvCell).join(',')).join('\r\n')}\r\n`], { type: 'text/csv;charset=utf-8' });

export async function tablesToXlsx(tables: string[][][]): Promise<Blob> {
  const [XLSX, { typedTextSheet }] = await Promise.all([import('xlsx'), import('./sheetJsReader')]);
  const book = XLSX.utils.book_new();
  tables.forEach((rows, i) => {
    const sheet = typedTextSheet(XLSX, rows);
    const count = Math.max(1, ...rows.map((row) => row.length));
    sheet['!cols'] = Array.from({ length: count }, (_, c) => ({ wch: Math.min(48, Math.max(8, ...rows.map((row) => String(row[c] ?? '').length + 2))) }));
    XLSX.utils.book_append_sheet(book, sheet, `Bảng ${i + 1}`);
  });
  const data = XLSX.write(book, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
  return new Blob([data], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

const TEX_SPECIAL: Record<string, string> = { '\\': '\\textbackslash{}', '{': '\\{', '}': '\\}', $: '\\$', '&': '\\&', '#': '\\#', _: '\\_', '%': '\\%', '~': '\\textasciitilde{}', '^': '\\textasciicircum{}', '[': '{[}', ']': '{]}' };
const texUrl = (url: string) => url.replace(/[\\{}^\s]/g, (c) => encodeURIComponent(c)).replace(/[%#&_]/g, '\\$&');
const texEscape = (text: string) => text.replace(/([-<>'`,])(?=\1)|[?!](?=`)|[\\{}$&#_%~^[\]]/g, (c) => TEX_SPECIAL[c] ?? `${c}{}`);
const texJoin = (parts: string[]) => parts.reduce((text, part) => (/([-<>'`,])\n\1/.test(`${text.slice(-1)}\n${part.slice(0, 1)}`) || (/[?!]$/.test(text) && part.startsWith('`')) || (text.endsWith('\\\\\n') && part.startsWith('*')) ? `${text}{}${part}` : text + part), '');
const SECTIONS = ['section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph', 'subparagraph'];
const PX_PER_CM = 96 / 2.54;

const TEX_NUMBERS: Record<string, string> = { 'lower-alpha': 'alph', 'upper-alpha': 'Alph', 'lower-roman': 'roman', 'upper-roman': 'Roman' };
const TEX_LETTERS = 26;
const texNumber = (format: string, counter: string) => (format === 'none' ? '' : `${format === 'decimal-leading-zero' ? `\\ifnum\\value{${counter}}<10 0\\fi` : ''}\\${TEX_NUMBERS[format] ?? 'arabic'}{${counter}}`);

function enumLabel({ style, from }: ListFrame, depth: number, counters: string[]): string {
  const path = (names: string[]) => names.map((name) => texNumber('decimal', name)).join('.');
  const own = counters.at(-1)!;
  const label = listLabel(style);
  if (label) return label.text.split(/(%[NL])/).map((part) => (part === '%N' ? texNumber(label.format, own) : part === '%L' ? path(counters) : texEscape(part))).join('');
  if (style === 'multi-legal') return `${path(counters.slice(from - depth - 1))}.`;
  return `${texNumber(style === 'multi-outline' ? outlineFormat(depth - from) : style, own)}.`;
}

function itemHead(item: JSONContent, list: ListFrame, depth: number, counter: string): string {
  if (item.attrs?.marker !== undefined) return `\\item[{${texEscape(String(item.attrs.marker))}}]`;
  const format = listLabel(list.style)?.format ?? (list.style === 'multi-outline' ? outlineFormat(depth - list.from) : list.style);
  if (list.path.at(-1)! <= TEX_LETTERS || !/-alpha$/.test(format)) return '\\item';
  return `\\stepcounter{${counter}}\\item[{${texEscape(frameLabel(list, depth))}}]`;
}

export async function exportLatex(source: JSONContent, page: PageSettings, title: string): Promise<{ blob: Blob; extension: 'tex' | 'zip' }> {
  const json = withoutDeletedText(source);
  const images: { path: string; base64: string }[] = [];
  let cellDepth = 0;
  let enumDepth = 0;
  let enumFrame: { list: ListFrame; counters: string[] } | null = null;
  const wrap = (mark: Mark, text: string) => {
    switch (mark.type) {
      case 'bold': return `\\textbf{${text}}`;
      case 'italic': return `\\textit{${text}}`;
      case 'underline': return `\\uline{${text}}`;
      case 'strike': return `\\sout{${text}}`;
      case 'superscript': return `\\textsuperscript{${text}}`;
      case 'subscript': return `\\textsubscript{${text}}`;
      case 'code': return `\\texttt{${text}}`;
      case 'link': return `\\href{${texUrl(String(mark.attrs?.href ?? ''))}}{${text}}`;
      default: return text;
    }
  };
  const inline = (nodes: JSONContent[] = []): string => texJoin(nodes.map((node) => {
    if (node.type === 'hardBreak') return cellDepth ? '\\newline\n' : '\\\\\n';
    if (node.type === 'footnote') return `\\footnote{${texEscape(String(node.attrs?.text ?? ''))}}`;
    if (node.type === 'equation') return node.attrs?.display ? `\\[${node.attrs?.latex ?? ''}\\]` : `$${node.attrs?.latex ?? ''}$`;
    if (node.type === 'image') {
      const match = /^data:image\/(png|jpe?g);base64,(.*)$/s.exec(String(node.attrs?.src ?? ''));
      if (!match) return `% ${texEscape(String(node.attrs?.alt ?? 'Ảnh'))}\n`;
      const path = `images/anh-${images.length + 1}.${match[1].replace('jpeg', 'jpg')}`;
      images.push({ path, base64: match[2] });
      const width = typeof node.attrs?.width === 'number' ? `width=${(node.attrs.width / PX_PER_CM).toFixed(2)}cm` : 'width=\\linewidth';
      return `\\includegraphics[${width}]{${path}}`;
    }
    if (node.type === 'mergeField') return texEscape(`«${String(node.attrs?.name ?? '')}»`);
    if (node.type !== 'text') return inline(node.content);
    return ((node.marks ?? []) as Mark[]).reduce((text, mark) => wrap(mark, text), texEscape(node.text ?? ''));
  }));
  const unordered = (write: () => string) => {
    const outer = enumFrame;
    enumFrame = null;
    const written = write();
    enumFrame = outer;
    return written;
  };
  const environment = (name: string, items: string) => `\\begin{${name}}\n${items}\\end{${name}}\n\n`;
  const block = (node: JSONContent): string => {
    switch (node.type) {
      case 'heading': return `\\${SECTIONS[Math.min(5, (Number(node.attrs?.level) || 1) - 1)]}{${inline(node.content)}}\n\n`;
      case 'paragraph': {
        const text = inline(node.content);
        const align = String(node.attrs?.textAlign ?? '');
        if (!text) return '\n';
        if (align === 'center') return environment('center', `${text}\n`);
        if (align === 'right') return environment('flushright', `${text}\n`);
        return `${text}\n\n`;
      }
      case 'bulletList': return unordered(() => environment('itemize', (node.content ?? []).map((item) => `\\item ${(item.content ?? []).map(block).join('').trim()}\n`).join('')));
      case 'orderedList': {
        const start = Math.floor(Number(node.attrs?.start ?? 1)) || 0;
        const counter = ['enumi', 'enumii', 'enumiii', 'enumiv'][Math.min(3, enumDepth)];
        const outer: typeof enumFrame = enumFrame;
        const list = listFrame(node, enumDepth, outer?.list ?? null);
        const counters = [...outer?.counters ?? [], counter];
        const label = enumLabel(list, enumDepth, counters);
        enumFrame = { list, counters };
        enumDepth += 1;
        const items = (node.content ?? []).map((item, index) => {
          list.path[list.path.length - 1] = start + index;
          return `${itemHead(item, list, enumDepth - 1, counter)} ${(item.content ?? []).map(block).join('').trim()}\n`;
        }).join('');
        enumDepth -= 1;
        enumFrame = outer;
        return environment('enumerate', `${enumDepth || label !== '\\arabic{enumi}.' ? `\\renewcommand{\\label${counter}}{${label}}\n` : ''}${start !== 1 ? `\\setcounter{${counter}}{${start - 1}}\n` : ''}${items}`);
      }
      case 'taskList': return unordered(() => environment('itemize', (node.content ?? []).map((item) => `\\item[${item.attrs?.checked ? '$\\boxtimes$' : '$\\square$'}] ${(item.content ?? []).map(block).join('').trim()}\n`).join('')));
      case 'blockquote': return environment('quote', (node.content ?? []).map(block).join(''));
      case 'image':
      case 'equation': return `${inline([node])}\n\n`;
      case 'codeBlock':
        if (cellDepth || nodeText(node).includes('\\end{verbatim}')) return `${nodeText(node).split('\n').map((line) => `\\texttt{${texEscape(line)}}`).join(cellDepth ? '\\newline\n' : '\\\\\n')}\n\n`;
        return environment('verbatim', `${nodeText(node)}\n`);
      case 'horizontalRule': return '\\noindent\\rule{\\linewidth}{0.4pt}\n\n';
      case 'pageBreak': return '\\newpage\n\n';
      case 'table': {
        const grid = placeTable(node);
        cellDepth += 1;
        const body = Array.from({ length: grid.rowCount }, (_, r) => {
          const entries: string[] = [];
          for (let c = 0; c < grid.columns; c += 1) {
            const hit = grid.at(r, c);
            if (hit && !hit.left) continue;
            const text = hit?.top ? (hit.placed.node.content ?? []).map(block).join('').trim() : '';
            entries.push(hit && hit.placed.width > 1 ? `\\multicolumn{${hit.placed.width}}{|X|}{${text}}` : text);
          }
          return `${entries.join(' & ')} \\\\ \\hline\n`;
        }).join('');
        cellDepth -= 1;
        const nested = cellDepth > 0;
        if (nested) return `{\\begin{tabularx}{\\linewidth}{|${'X|'.repeat(grid.columns)}}\n\\hline\n${body}\\end{tabularx}}\n\n`;
        return `\\begin{center}\n\\begin{tabularx}{\\linewidth}{|${'X|'.repeat(grid.columns)}}\n\\hline\n${body}\\end{tabularx}\n\\end{center}\n\n`;
      }
      default: return (node.content ?? []).map(block).join('');
    }
  };
  const body = (json.content ?? []).map(block).join('');
  const size = PAGE_SIZES[page.size];
  const landscape = page.orientation === 'landscape';
  const cm = (px: number) => `${(px / PX_PER_CM).toFixed(2)}cm`;
  const tex = `\\documentclass[${Math.min(12, Math.max(10, Math.round(page.fontSize ?? 12)))}pt]{article}
\\usepackage[T5]{fontenc}
\\usepackage[utf8]{inputenc}
\\usepackage[vietnamese]{babel}
\\usepackage{amsmath,amssymb,graphicx,tabularx,hyperref}
\\usepackage[normalem]{ulem}
\\usepackage[paperwidth=${cm(landscape ? size.height : size.width)},paperheight=${cm(landscape ? size.width : size.height)},top=${cm(page.margins.top)},bottom=${cm(page.margins.bottom)},left=${cm(page.margins.left)},right=${cm(page.margins.right)}]{geometry}
\\title{${texEscape(title)}}
\\author{${texEscape(page.properties?.author ?? '')}}
\\date{}
\\begin{document}

${body}\\end{document}
`;
  if (!images.length) return { blob: new Blob([tex], { type: 'application/x-tex;charset=utf-8' }), extension: 'tex' };
  const zip = new JSZip();
  zip.file('tai-lieu.tex', tex);
  images.forEach((image) => zip.file(image.path, image.base64, { base64: true }));
  return { blob: await zip.generateAsync({ type: 'blob', mimeType: 'application/zip', compression: 'DEFLATE' }), extension: 'zip' };
}

const SLIDE_WIDTH = 13.333;
const SLIDE_HEIGHT = 7.5;
const SLIDE_MARGIN = 0.6;
const TITLE_HEIGHT = 1;
const BODY_TOP = 1.5;
const LINES_PER_SLIDE = 8;
const CHARS_PER_SLIDE = 620;
const BRAND = '2B579A';
const INK = '1E2430';
const PX_PER_INCH = 96;

type SlideRun = { text: string; href?: string };
type SlidePiece = SlideRun & { afterBreak: boolean };
type SlideLine = { runs: SlideRun[]; level: number; bullet: boolean; bold: boolean; anchors: string[] };
type SlideBlock = { kind: 'text'; lines: SlideLine[] } | { kind: 'table'; rows: SlideRun[][][]; anchors: string[] } | { kind: 'image'; src: string; width: number; height: number };
type SlideSection = { title: SlideRun[]; blocks: SlideBlock[]; anchors: string[] };

const anchorSlug = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/gi, 'd').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');
const nodeAnchors = (node: JSONContent) => [
  ...collect(node, 'bookmark').flatMap(({ attrs }) => (attrs?.name ? [`bm-${attrs.name}`, String(attrs.name)] : [])),
  ...(node.type === 'heading' && anchorSlug(conversionNodeText(node)) ? [`~${anchorSlug(conversionNodeText(node))}`] : []),
];
const linkAnchor = (href: string) => {
  const anchor = href.slice(1);
  try { return decodeURIComponent(anchor); } catch { return anchor; }
};

const addLines = (section: SlideSection, lines: SlideLine[]) => {
  const last = section.blocks.at(-1);
  if (last?.kind === 'text') last.lines.push(...lines);
  else section.blocks.push({ kind: 'text', lines });
};

const imageBlocks = (node: JSONContent): SlideBlock[] => collect(node, 'image').flatMap((img) => {
  const src = String(img.attrs?.src ?? '');
  if (!src.startsWith('data:image/')) return [];
  return [{ kind: 'image' as const, src, width: Number(img.attrs?.width) || 0, height: Number(img.attrs?.height) || 0 }];
});

const slideHref = (node: JSONContent) => {
  const href = String(node.marks?.find((mark) => mark.type === 'link')?.attrs?.href ?? '').trim();
  return /^(?:(?:https?|mailto|tel):|#.)/i.test(href) ? cleanPdfText(href) : undefined;
};

const inlineRuns = (node: JSONContent): SlideRun[] => (node.type === 'text' || !node.content?.length
  ? [{ text: conversionNodeText(node), href: slideHref(node) }]
  : node.content.filter((child) => child.type !== 'image').flatMap(inlineRuns));

const joinedRuns = (parts: SlideRun[][], separator: string): SlideRun[] => parts.filter((runs) => runs.some((run) => run.text)).flatMap((runs, index) => (index ? [{ text: separator }, ...runs] : runs));

const blockRuns = (node: JSONContent): SlideRun[] => {
  if (node.type === 'image') return [];
  if (['paragraph', 'heading', 'codeBlock'].includes(node.type ?? '') || !node.content?.length) return inlineRuns(node);
  return joinedRuns(node.content.map(blockRuns), node.type === 'tableRow' ? '\t' : '\n');
};

const slideRuns = (node: JSONContent): SlideRun[] => {
  const runs: SlideRun[] = [];
  for (const { text, href } of blockRuns(node)) {
    const clean = cleanPdfText(text);
    const last = runs.at(-1);
    if (last && last.href === href) last.text += clean;
    else if (clean) runs.push({ text: clean, ...(href && { href }) });
  }
  while (runs.length && !runs[0].text.trim()) runs.shift();
  while (runs.length && !runs.at(-1)!.text.trim()) runs.pop();
  if (runs.length) {
    runs[0].text = runs[0].text.trimStart();
    runs.at(-1)!.text = runs.at(-1)!.text.trimEnd();
  }
  return runs;
};

const listLines = (node: JSONContent, level: number): SlideLine[] => (node.content ?? []).flatMap((item, index) => (item.content ?? []).flatMap((child, position) => {
  if (child.type === 'bulletList' || child.type === 'orderedList' || child.type === 'taskList') return listLines(child, level + 1);
  const runs = slideRuns(child);
  const marker = node.type === 'orderedList' && !position && listMarker(node, index) ? [{ text: `${cleanPdfText(listMarker(node, index))} ` }] : [];
  return runs.length ? [{ runs: [...marker, ...runs], level, bullet: !marker.length, bold: false, anchors: nodeAnchors(child) }] : [];
}));

const toSections = (json: JSONContent, title: string): SlideSection[] => {
  const sections: SlideSection[] = [];
  const current = () => {
    if (!sections.length) sections.push({ title: [{ text: title }], blocks: [], anchors: [] });
    return sections[sections.length - 1];
  };
  for (const node of json.content ?? []) {
    const runs = node.type === 'table' ? [] : slideRuns(node);
    const level = Number(node.attrs?.level) || 0;
    if (node.type === 'heading' && level <= 2) {
      if (runs.length) sections.push({ title: runs.map((run) => ({ ...run, text: run.text.replace(/\s*\n\s*/g, ' ') })), blocks: [], anchors: nodeAnchors(node) });
    } else if (node.type === 'heading') {
      if (runs.length) addLines(current(), [{ runs, level: 0, bullet: false, bold: true, anchors: nodeAnchors(node) }]);
    } else if (node.type === 'bulletList' || node.type === 'orderedList' || node.type === 'taskList') {
      addLines(current(), listLines(node, 0));
    } else if (node.type === 'table') {
      const cells = new Map<string, SlideRun[]>();
      const { rows } = conversionTableGrid(node, (cell, row, column) => cells.set(`${row}:${column}`, slideRuns(cell)), () => '');
      current().blocks.push({ kind: 'table', rows: rows.map((row, r) => row.map((_, c) => cells.get(`${r}:${c}`) ?? [])), anchors: nodeAnchors(node) });
    } else {
      if (runs.length) addLines(current(), [{ runs, level: 0, bullet: true, bold: false, anchors: nodeAnchors(node) }]);
      current().blocks.push(...imageBlocks(node));
    }
  }
  return sections;
};

const chunkLines = (lines: SlideLine[]) => {
  const chunks: SlideLine[][] = [[]];
  let chars = 0;
  for (const line of lines) {
    const length = line.runs.reduce((sum, run) => sum + run.text.length, 0);
    const full = chunks[chunks.length - 1].length >= LINES_PER_SLIDE || chars + length > CHARS_PER_SLIDE;
    if (full && chunks[chunks.length - 1].length) {
      chunks.push([]);
      chars = 0;
    }
    chunks[chunks.length - 1].push(line);
    chars += length;
  }
  return chunks;
};

const fitImage = (width: number, height: number) => {
  const maxWidth = SLIDE_WIDTH - SLIDE_MARGIN * 2;
  const maxHeight = SLIDE_HEIGHT - BODY_TOP - SLIDE_MARGIN;
  const w = (width || 640) / PX_PER_INCH;
  const h = (height || 400) / PX_PER_INCH;
  const ratio = Math.min(maxWidth / w, maxHeight / h, 1);
  return { w: w * ratio, h: h * ratio, x: (SLIDE_WIDTH - w * ratio) / 2, y: BODY_TOP };
};

const EDGE_SPACE = '\ue0ff';
const keptEdges = (text: string) => text.replace(/^(?=\s)|(?<=\s)$/g, EDGE_SPACE);

async function withoutEdgeMarks(deck: Blob): Promise<Blob> {
  const zip = await JSZip.loadAsync(await deck.arrayBuffer());
  for (const file of zip.file(/^ppt\/slides\/slide\d+\.xml$/)) {
    const xml = await file.async('string');
    if (xml.includes(EDGE_SPACE)) zip.file(file.name, xml.replaceAll(EDGE_SPACE, ''));
  }
  return zip.generateAsync({ type: 'blob', mimeType: deck.type, compression: 'DEFLATE' });
}

const slidePieces = (runs: SlideRun[]): SlidePiece[] => {
  const pieces: SlidePiece[] = [];
  let afterBreak = false;
  for (const run of runs) run.text.split('\n').forEach((text, index) => {
    if (index && afterBreak) pieces.push({ ...run, text: '', href: undefined, afterBreak });
    afterBreak ||= index > 0;
    if (!text) return;
    pieces.push({ ...run, text, afterBreak });
    afterBreak = false;
  });
  return pieces;
};

function buildDeck(deck: PptxGenJS, sections: SlideSection[], page: PageSettings, title: string, slideFor: (anchor: string) => number | undefined, onAnchor: (anchor: string, slide: number) => void) {
  const font = page.fontFamily ?? 'Arial';
  deck.layout = 'LAYOUT_WIDE';
  deck.title = title;
  deck.author = page.properties?.author || currentAuthorName();
  deck.company = page.properties?.company || '';
  deck.subject = page.properties?.subject || '';
  deck.defineSlideMaster({ title: 'MINH', background: { color: 'FFFFFF' }, slideNumber: { x: SLIDE_WIDTH - 1.2, y: SLIDE_HEIGHT - 0.5, w: 0.8, h: 0.3, fontFace: font, fontSize: 11, color: '798394', align: 'right' } });
  const cover = deck.addSlide({ masterName: 'MINH' });
  cover.addText(title, { x: SLIDE_MARGIN, y: 2.6, w: SLIDE_WIDTH - SLIDE_MARGIN * 2, h: 1.4, fontFace: font, fontSize: 40, bold: true, color: BRAND, align: 'center' });
  if (page.properties?.author) cover.addText(page.properties.author, { x: SLIDE_MARGIN, y: 4.1, w: SLIDE_WIDTH - SLIDE_MARGIN * 2, h: 0.6, fontFace: font, fontSize: 18, color: '586071', align: 'center' });
  const newSlide = (heading: SlideRun[]) => {
    const slide = deck.addSlide({ masterName: 'MINH' });
    slide.addText(heading.map((run) => ({ text: run.text, options: linked(run) })), { x: SLIDE_MARGIN, y: 0.4, w: SLIDE_WIDTH - SLIDE_MARGIN * 2, h: TITLE_HEIGHT, fontFace: font, fontSize: 30, bold: true, color: BRAND, fit: 'shrink' });
    return slide;
  };
  const linked = ({ href }: SlideRun) => {
    if (!href?.startsWith('#')) return href ? { hyperlink: { url: href } } : {};
    const slide = slideFor(linkAnchor(href));
    return slide ? { hyperlink: { slide } } : {};
  };
  for (const section of sections) {
    const place = (slide: PptxGenJS.Slide, anchors: string[]) => anchors.forEach((anchor) => onAnchor(anchor, Number(Reflect.get(slide, '_slideNum'))));
    if (!section.blocks.length) place(newSlide(section.title), section.anchors);
    let continued = false;
    const sectionSlide = () => {
      const slide = newSlide(continued ? [...section.title, { text: ' (tiếp)' }] : section.title);
      if (!continued) place(slide, section.anchors);
      continued = true;
      return slide;
    };
    for (const block of section.blocks) {
      if (block.kind === 'text') {
        for (const lines of chunkLines(block.lines)) {
          const slide = sectionSlide();
          lines.forEach((line) => place(slide, line.anchors));
          slide.addText(lines.flatMap((line) => slidePieces(line.runs).map((run, index, pieces) => ({ text: run.text, options: { ...(index ? {} : { bullet: line.bullet ? { indent: 18 } : false }), indentLevel: line.level, bold: line.bold, breakLine: index === pieces.length - 1, softBreakBefore: run.afterBreak, ...linked(run) } }))), { x: SLIDE_MARGIN, y: BODY_TOP, w: SLIDE_WIDTH - SLIDE_MARGIN * 2, h: SLIDE_HEIGHT - BODY_TOP - SLIDE_MARGIN, fontFace: font, fontSize: 20, color: INK, valign: 'top', paraSpaceAfter: 8 });
        }
      } else if (block.kind === 'table') {
        const slide = sectionSlide();
        place(slide, block.anchors);
        slide.addTable(block.rows.map((row, r) => row.map((cell) => ({ text: cell.some((run) => run.href) ? slidePieces(cell).map((run, index, pieces) => ({ text: keptEdges(run.text), options: { breakLine: Boolean(pieces[index + 1]?.afterBreak), ...linked(run) } })) : cell.map((run) => run.text).join(''), options: { bold: r === 0, fill: { color: r === 0 ? 'E8EEF9' : 'FFFFFF' } } }))), { x: SLIDE_MARGIN, y: BODY_TOP, w: SLIDE_WIDTH - SLIDE_MARGIN * 2, fontFace: font, fontSize: 14, color: INK, border: { type: 'solid', pt: 1, color: 'C8CED8' }, autoPage: true, autoPageRepeatHeader: true });
      } else {
        const slide = sectionSlide();
        slide.addImage({ data: block.src, ...fitImage(block.width, block.height) });
      }
    }
  }
  return deck;
}

export async function exportPptx(source: JSONContent, page: PageSettings, title: string): Promise<Blob> {
  const json = withListMarkers(withoutDeletedText(source));
  const { default: PptxGenJS } = await import('pptxgenjs');
  const sections = toSections(json, title);
  const slideOf = new Map<string, number>();
  const jumps = collect(json, 'text').some((node) => slideHref(node)?.startsWith('#'));
  if (jumps) buildDeck(new PptxGenJS(), sections, page, title, () => undefined, (anchor, slide) => { if (!slideOf.has(anchor)) slideOf.set(anchor, slide); });
  const deck = buildDeck(new PptxGenJS(), sections, page, title, (anchor) => slideOf.get(anchor) ?? slideOf.get(`~${anchorSlug(anchor)}`), () => undefined);
  const linkedTables = sections.some(({ blocks }) => blocks.some((block) => block.kind === 'table' && block.rows.some((row) => row.some((cell) => cell.some((run) => run.href)))));
  const written = (await deck.write({ outputType: 'blob' })) as Blob;
  return (await import('./ooxmlOrder')).orderOfficeFile(linkedTables ? await withoutEdgeMarks(written) : written);
}
