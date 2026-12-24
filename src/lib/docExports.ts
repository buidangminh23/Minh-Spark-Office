import JSZip from 'jszip';
import type { JSONContent } from '@tiptap/react';
import { fieldZones } from '../editors/doc/pageFormat';
import { resolveStyles } from '../editors/doc/docStyles';
import { PAGE_SIZES, type DocStyleDef, type PageSettings } from './storage';
import { conversionTableGrid } from './officeConversionTables';
import { listMarkerAttributes } from './officeConversionDocument';
import { colorHex } from './docColors';
import { isLegalLabel, listLabel, numberText } from './docxNumbering';
import { frameLabel, listFrame, listStart, outlineFormat, type ListFrame } from './listFrames';
import { withoutDeletedText } from './docRevisions';

type Mark = { type: string; attrs?: Record<string, unknown> };

const TWIP = 15;
const escapeXml = (text: string) => text.replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c] ?? c);
const nodeText = (node?: JSONContent): string => (node?.text ?? '') + (node?.content ?? []).map(nodeText).join('');
const equationText = (node: JSONContent) => String(node.attrs?.latex ?? '');

export function placeTable(table: JSONContent) {
  const placed: { node: JSONContent; row: number; column: number; width: number; height: number }[] = [];
  const { rows } = conversionTableGrid(table, (node, row, column) => {
    placed.push({ node, row, column, width: Math.min(100, Math.max(1, Math.floor(Number(node.attrs?.colspan) || 1))), height: Math.min(1000, Math.max(1, Math.floor(Number(node.attrs?.rowspan) || 1))) });
  }, () => '');
  const at = new Map<string, { placed: (typeof placed)[number]; top: boolean; left: boolean }>();
  for (const item of placed) {
    for (let r = item.row; r < item.row + item.height; r += 1) {
      for (let c = item.column; c < item.column + item.width; c += 1) at.set(`${r}:${c}`, { placed: item, top: r === item.row, left: c === item.column });
    }
  }
  return { rowCount: rows.length, columns: Math.max(1, rows[0]?.length ?? 0), at: (row: number, column: number) => at.get(`${row}:${column}`) };
}
const pointSize = (size: unknown) => {
  const value = parseFloat(String(size ?? ''));
  if (!value) return null;
  return String(size).endsWith('px') ? value * 0.75 : value;
};

const rtfEscape = (text: string) => {
  let out = '';
  for (const char of text) {
    const code = char.codePointAt(0) ?? 0;
    if (char === '\\' || char === '{' || char === '}') out += `\\${char}`;
    else if (char === '\t') out += '\\tab ';
    else if (char === '\n') out += '\\line ';
    else if (code < 128) out += char;
    else if (code <= 0xffff) out += `\\u${code > 32767 ? code - 65536 : code}?`;
    else {
      const units = char.split('');
      for (const unit of units) {
        const value = unit.charCodeAt(0);
        out += `\\u${value > 32767 ? value - 65536 : value}?`;
      }
    }
  }
  return out;
};

const odtText = (text: string) => escapeXml(text).replace(/ {2,}|^ | $|\t|\n/g, (run) => {
  if (run === '\t') return '<text:tab/>';
  if (run === '\n') return '<text:line-break/>';
  return `<text:s${run.length > 1 ? ` text:c="${run.length}"` : ''}/>`;
});

const RTF_IMAGE_KIND: Record<string, string> = { png: '\\pngblip', jpeg: '\\jpegblip', jpg: '\\jpegblip' };

export function rasterSize(bytes: Uint8Array): { width: number; height: number } | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let size: { width: number; height: number } | null = null;
  if (bytes.length > 24 && bytes[0] === 0x89 && bytes[1] === 0x50) size = { width: view.getUint32(16), height: view.getUint32(20) };
  else if (bytes.length > 10 && bytes[0] === 0x47 && bytes[1] === 0x49) size = { width: view.getUint16(6, true), height: view.getUint16(8, true) };
  else if (bytes.length > 26 && bytes[0] === 0x42 && bytes[1] === 0x4d) size = { width: Math.abs(view.getInt32(18, true)), height: Math.abs(view.getInt32(22, true)) };
  else if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let at = 2;
    while (at + 9 < bytes.length && bytes[at] === 0xff) {
      const marker = bytes[at + 1];
      if (marker === 0xff) { at += 1; continue; }
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
        size = { width: view.getUint16(at + 7), height: view.getUint16(at + 5) };
        break;
      }
      at += 2 + view.getUint16(at + 2);
    }
  }
  return size && size.width > 0 && size.height > 0 ? size : null;
}

const naturalSize = (base64: string | null) => {
  if (!base64) return null;
  try {
    return rasterSize(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)));
  } catch {
    return null;
  }
};

const imageBox = (node: JSONContent, base64: string | null, maxWidth: number) => {
  const natural = naturalSize(base64);
  const ratio = natural ? natural.height / natural.width : 0.6;
  const raw = String(node.attrs?.width ?? '').trim();
  const given = parseFloat(raw);
  const percent = given > 0 && raw.endsWith('%');
  const fixedHeight = percent ? 0 : Number(node.attrs?.height) || 0;
  let width = percent ? (maxWidth * given) / 100 : given > 0 ? given : fixedHeight > 0 ? fixedHeight / ratio : natural?.width ?? 400;
  let height = fixedHeight > 0 ? fixedHeight : width * ratio;
  if (width > maxWidth) {
    height *= maxWidth / width;
    width = maxWidth;
  }
  return { width, height };
};

const rtfImage = (node: JSONContent, maxWidth: number) => {
  const match = /^data:image\/(png|jpe?g);base64,(.*)$/s.exec(String(node.attrs?.src ?? ''));
  if (!match) return rtfEscape(`[${String(node.attrs?.alt || 'Ảnh')}]`);
  const bytes = Uint8Array.from(atob(match[2]), (c) => c.charCodeAt(0));
  const { width, height } = imageBox(node, match[2], maxWidth);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `{\\pict${RTF_IMAGE_KIND[match[1]]}\\picwgoal${Math.round(width * TWIP)}\\pichgoal${Math.round(height * TWIP)} ${hex}}`;
};

const ORDERED_FORMATS: Record<string, string> = { decimal: '1', 'decimal-leading-zero': '1', 'lower-alpha': 'a', 'upper-alpha': 'A', 'lower-roman': 'i', 'upper-roman': 'I', 'multi-legal': '1' };
const BULLETS: Record<string, string> = { disc: '●', circle: '○', square: '■' };
const orderedFormat = (style: string, depth: number) => ORDERED_FORMATS[style === 'multi-outline' ? outlineFormat(depth) : style] ?? '1';
const regionVariants = (page: PageSettings) => ({
  first: page.differentFirstPage ? { ...page, header: page.headerFirst ?? '', footer: page.footerFirst ?? '', pageNumbers: false } : null,
  even: page.differentOddEven ? { ...page, header: page.headerEven ?? '', footer: page.footerEven ?? '' } : null,
});

export function tableColumnWidths(table: JSONContent, columns: number, available: number): number[] {
  const known = Array.from({ length: columns }, () => 0);
  conversionTableGrid(table, (cell, _row, column) => {
    const widths = Array.isArray(cell.attrs?.colwidth) ? (cell.attrs.colwidth as unknown[]) : [];
    widths.forEach((value, index) => {
      if (Number(value) > 0 && column + index < columns && !known[column + index]) known[column + index] = Number(value);
    });
  }, () => '');
  const given = known.filter(Boolean);
  const fallback = given.length ? given.reduce((sum, value) => sum + value, 0) / given.length : 1;
  const filled = known.map((value) => value || fallback);
  const total = filled.reduce((sum, value) => sum + value, 0);
  const percent = Number(table.attrs?.tableWidth);
  const width = available * (percent > 0 && percent <= 100 ? percent / 100 : 1);
  return filled.map((value) => (value / total) * width);
}

const rtfRegion = (page: PageSettings, zone: 'header' | 'footer', contentWidth: number, title: string, keyword: string = zone, keepEmpty = false) => {
  const zones = fieldZones(page, zone, title);
  if (!zones.some(Boolean) && !keepEmpty) return '';
  const part = (text: string) => text.split(/(\{pages?\})/).map((piece) => {
    if (piece === '{page}') return '{\\field{\\*\\fldinst PAGE}}';
    if (piece === '{pages}') return '{\\field{\\*\\fldinst NUMPAGES}}';
    return rtfEscape(piece);
  }).join('');
  const center = Math.round((contentWidth * TWIP) / 2);
  const right = Math.round(contentWidth * TWIP);
  return `{\\${keyword}\\pard\\tqc\\tx${center}\\tqr\\tx${right}\\fs18 ${part(zones[0])}\\tab ${part(zones[1])}\\tab ${part(zones[2])}\\par}\n`;
};

const bareFont = (family: unknown) => String(family ?? '').split(',')[0].replaceAll(/["';{}\\]/g, '').trim();
const effectiveAlign = (node?: JSONContent) => String(node?.attrs?.textAlign || (node?.content?.length === 1 && node.content[0].type === 'image' ? node.content[0].attrs?.align ?? '' : ''));
const cellFill = (cell?: JSONContent) => colorHex(cell?.attrs?.backgroundColor);
const styleOf = (styles: Record<string, DocStyleDef>, node: JSONContent) => styles[node.type === 'heading' ? `h${Math.min(6, Math.max(1, Number(node.attrs?.level) || 1))}` : String(node.attrs?.styleId || 'normal')] ?? styles.normal;
const boldText = (node: JSONContent): JSONContent => (node.type === 'text'
  ? { ...node, marks: [...(node.marks ?? []), { type: 'bold' }] }
  : node.content ? { ...node, content: node.content.map(boldText) } : node);
const INLINE_NODES = new Set(['text', 'hardBreak', 'footnote', 'mergeField']);
const wrapInline = (nodes: JSONContent[] = []): JSONContent[] => nodes.reduce<{ blocks: JSONContent[]; open: JSONContent | null }>((state, node) => {
  if (!INLINE_NODES.has(node.type ?? '')) return { blocks: [...state.blocks, node], open: null };
  if (state.open) {
    state.open.content!.push(node);
    return state;
  }
  const open: JSONContent = { type: 'paragraph', content: [node] };
  return { blocks: [...state.blocks, open], open };
}, { blocks: [], open: null }).blocks;

export function exportRtf(source: JSONContent, page: PageSettings, title = ''): Blob {
  const json = withoutDeletedText(source);
  const size = PAGE_SIZES[page.size];
  const landscape = page.orientation === 'landscape';
  const contentWidth = Math.max(200, (landscape ? size.height : size.width) - page.margins.left - page.margins.right);
  const fonts: string[] = [bareFont(page.fontFamily) || 'Arial'];
  const colors: string[] = [];
  const fontIndex = (name: string) => {
    if (!fonts.includes(name)) fonts.push(name);
    return fonts.indexOf(name);
  };
  const colorIndex = (hex: string) => {
    if (!colors.includes(hex)) colors.push(hex);
    return colors.indexOf(hex) + 1;
  };
  const inline = (nodes: JSONContent[] = []): string => nodes.map((node) => {
    if (node.type === 'hardBreak') return '\\line ';
    if (node.type === 'footnote') return `{\\super\\chftn{\\footnote${node.attrs?.kind === 'end' ? '\\ftnalt' : ''}\\pard\\plain\\fs20{\\super\\chftn} ${rtfEscape(String(node.attrs?.text ?? ''))}}}`;
    if (node.type === 'image') return rtfImage(node, contentWidth);
    if (node.type === 'equation') return rtfEscape(equationText(node));
    if (node.type === 'mergeField') return rtfEscape(`«${String(node.attrs?.name ?? '')}»`);
    if (node.type !== 'text') return inline(node.content);
    const marks = (node.marks ?? []) as Mark[];
    let open = '';
    for (const mark of marks) {
      if (mark.type === 'bold') open += '\\b ';
      if (mark.type === 'italic') open += '\\i ';
      if (mark.type === 'underline') open += '\\ul ';
      if (mark.type === 'strike') open += '\\strike ';
      if (mark.type === 'superscript') open += '\\super ';
      if (mark.type === 'subscript') open += '\\sub ';
      if (mark.type === 'code') open += `\\f${fontIndex('Consolas')} `;
      const shade = mark.type === 'highlight' ? colorHex(mark.attrs?.color) ?? 'fff59d' : mark.type === 'textStyle' ? colorHex(mark.attrs?.backgroundColor) : null;
      if (shade) open += `\\chshdng0\\chcbpat${colorIndex(shade)} `;
      if (mark.type === 'textStyle') {
        const color = colorHex(mark.attrs?.color);
        if (color) open += `\\cf${colorIndex(color)} `;
        const size = pointSize(mark.attrs?.fontSize);
        if (size) open += `\\fs${Math.round(size * 2)} `;
        const font = bareFont(mark.attrs?.fontFamily);
        if (font) open += `\\f${fontIndex(font)} `;
      }
    }
    const run = `{${open}${rtfEscape(node.text ?? '')}}`;
    const link = marks.find((mark) => mark.type === 'link');
    return link ? `{\\field{\\*\\fldinst HYPERLINK "${rtfEscape(String(link.attrs?.href ?? ''))}"}{\\fldrslt{\\ul\\cf${colorIndex('0563c1')} ${run}}}}` : run;
  }).join('');
  const alignOf = (node?: JSONContent) => ({ center: '\\qc', right: '\\qr', justify: '\\qj' })[effectiveAlign(node)] ?? '\\ql';
  const styles = resolveStyles(page);
  const styleRun = (def: DocStyleDef) => {
    const color = colorHex(def.color);
    return `${def.bold ? '\\b' : ''}${def.italic ? '\\i' : ''}${def.underline ? '\\ul' : ''}${def.caps ? '\\caps' : ''}${def.size ? `\\fs${Math.round(def.size * 2)}` : ''}${def.font ? `\\f${fontIndex(bareFont(def.font))}` : ''}${color ? `\\cf${colorIndex(color)}` : ''}`;
  };
  let frame: ListFrame | null = null;
  let inCell = false;
  const cellFlag = () => (inCell ? '\\intbl' : '');
  const paragraph = (node: JSONContent, prefix = '', extra = '', left = 0) => {
    const attrs = node.attrs ?? {};
    const indent = left + Math.round((Number(attrs.indent) || 0) * 720);
    const right = Math.round((Number(attrs.indentRight) || 0) * TWIP);
    const first = Math.round((Number(attrs.firstLine) || 0) * TWIP);
    const def = styleOf(styles, node);
    const line = Number(attrs.lineHeight) || Number(def.line) || 0;
    const run = def === styles.normal ? '' : styleRun(def);
    const spacing = (value: unknown, word: string, fallback: string) => (value !== null && value !== undefined && Number.isFinite(Number(value)) ? `${word}${Math.round(Number(value) * 20)}` : fallback);
    const shade = colorHex(attrs.shading);
    return `{\\pard${cellFlag()}${alignOf({ ...node, attrs: { ...attrs, textAlign: attrs.textAlign || def.align } })}${indent ? `\\li${indent}` : ''}${right ? `\\ri${right}` : ''}${first && !extra.includes('\\fi') ? `\\fi${first}` : ''}${line > 0 ? `\\sl${Math.round(line * 240)}\\slmult1` : ''}${attrs.keepNext ? '\\keepn' : ''}${attrs.pageBreakBefore ? '\\pagebb' : ''}${shade ? `\\cbpat${colorIndex(shade)}` : ''}${extra}${spacing(attrs.spaceBefore ?? def.before, '\\sb', '')}${spacing(attrs.spaceAfter ?? def.after, '\\sa', '\\sa120')}${run} ${prefix}${inline(node.content)}\\par}\n`;
  };
  const listItems = (node: JSONContent, depth: number, label: (index: number, item: JSONContent) => string): string => (node.content ?? []).map((item, n) => wrapInline(item.content).map((child, i) => {
    const left = 360 * (depth + 1);
    if (i === 0) return child.type === 'paragraph' || child.type === 'heading' ? paragraph(child, `${label(n, item)}\\tab `, '\\fi-360', left) : `${paragraph({}, `${label(n, item)}\\tab `, '\\fi-360', left)}${block(child, depth + 1)}`;
    return child.type === 'paragraph' ? paragraph(child, '', '', left) : block(child, depth + 1);
  }).join('')).join('');
  const framed = (own: ListFrame | null, write: () => string) => {
    const outer = frame;
    frame = own;
    const written = write();
    frame = outer;
    return written;
  };
  const cellText = (cell: JSONContent): string => {
    const outer = inCell;
    inCell = true;
    const text = framed(null, () => wrapInline(cell.content).map((child) => block(child)).join(''));
    inCell = outer;
    const last = text.lastIndexOf('\\par}\n');
    return last < 0 ? '{\\pard\\intbl \\cell}' : `${text.slice(0, last)}\\cell}`;
  };
  const nestedTable = (node: JSONContent) => {
    const grid = placeTable(node);
    return Array.from({ length: grid.rowCount }, (_, r) => paragraph({ type: 'paragraph', content: Array.from({ length: grid.columns }, (_, c) => {
      const hit = grid.at(r, c);
      const cell = hit?.top && hit.left ? hit.placed.node : null;
      const parts = (cell?.content ?? []).flatMap((child, i) => [...(i ? [{ type: 'hardBreak' }] : []), child]);
      return [...(c ? [{ type: 'text', text: '\t' }] : []), ...parts];
    }).flat() })).join('');
  };
  const block = (node: JSONContent, depth = 0): string => {
    switch (node.type) {
      case 'heading': return paragraph(node, '', '\\keepn');
      case 'bulletList': return framed(null, () => listItems(node, depth, () => (BULLETS[String(node.attrs?.listStyle ?? '')] ? rtfEscape(BULLETS[String(node.attrs?.listStyle)]) : '\\bullet')));
      case 'orderedList': {
        const own = listFrame(node, depth, frame);
        return framed(own, () => listItems(node, depth, (index) => {
          own.path[own.path.length - 1] = listStart(node) + index;
          return rtfEscape(frameLabel(own, depth));
        }));
      }
      case 'taskList': return framed(null, () => listItems(node, depth, (_, item) => rtfEscape(item.attrs?.checked ? '☑' : '☐')));
      case 'blockquote': return wrapInline(node.content).map((child) => (child.type === 'paragraph' ? paragraph(child, '', '', 567 + 360 * depth) : block(child, depth))).join('');
      case 'pageBreak': return inCell ? '' : '\\page\n';
      case 'horizontalRule': return `{\\pard${cellFlag()}\\brdrb\\brdrs\\brdrw10\\sa120\\par}\n`;
      case 'codeBlock': return nodeText(node).split('\n').map((line) => `{\\pard${cellFlag()}\\sa0\\f${fontIndex('Consolas')}\\fs20 ${rtfEscape(line)}\\par}\n`).join('');
      case 'image':
      case 'equation': return paragraph({ type: 'paragraph', attrs: { textAlign: node.attrs?.align ?? (node.type === 'equation' ? 'center' : '') }, content: [node] });
      case 'table': {
        if (inCell) return nestedTable(node);
        const grid = placeTable(node);
        let edge = 0;
        const edgesAt = tableColumnWidths(node, grid.columns, contentWidth).map((width) => {
          edge += width * TWIP;
          return Math.round(edge);
        });
        const rows = Array.from({ length: grid.rowCount }, (_, r) => {
          let edges = '';
          let cells = '';
          let header = r === 0;
          for (let c = 0; c < grid.columns; c += 1) {
            const hit = grid.at(r, c);
            if (hit && !hit.left) continue;
            const span = hit?.placed.width ?? 1;
            const merge = hit && hit.placed.height > 1 ? (hit.top ? '\\clvmgf' : '\\clvmrg') : '';
            const source = hit?.placed.node;
            const fill = cellFill(source);
            const vertical = { middle: '\\clvertalc', bottom: '\\clvertalb' }[String(source?.attrs?.vAlign ?? '')] ?? '';
            edges += `${merge}${vertical}\\clbrdrt\\brdrs\\clbrdrl\\brdrs\\clbrdrb\\brdrs\\clbrdrr\\brdrs${fill ? `\\clcbpat${colorIndex(fill)}` : ''}\\cellx${edgesAt[c + span - 1]}`;
            const item = hit?.top ? hit.placed.node : null;
            if (item?.type !== 'tableHeader') header = false;
            cells += item ? cellText(item.type === 'tableHeader' ? boldText(item) : item) : '{\\pard\\intbl \\cell}';
          }
          return `{\\trowd\\trgaph108${header ? '\\trhdr' : ''}${edges}\n${cells}\\row}\n`;
        }).join('');
        return `${rows}{\\pard\\sa0\\fs8\\par}\n`;
      }
      case 'paragraph': return paragraph(node);
      default: return (node.content ?? []).map((child) => block(child, depth)).join('');
    }
  };
  const body = (json.content ?? []).map((node) => block(node)).join('');
  const variants = regionVariants(page);
  const fontTable = fonts.map((name, i) => `{\\f${i} ${rtfEscape(name)};}`).join('');
  const colorTable = `;${colors.map((hex) => `\\red${parseInt(hex.slice(0, 2), 16)}\\green${parseInt(hex.slice(2, 4), 16)}\\blue${parseInt(hex.slice(4, 6), 16)};`).join('')}`;
  const header = `{\\rtf1\\ansi\\ansicpg1252\\deff0\\uc1{\\fonttbl${fontTable}}{\\colortbl${colorTable}}\\ftnbj\\aenddoc\\fet2\\paperw${(landscape ? size.height : size.width) * TWIP}\\paperh${(landscape ? size.width : size.height) * TWIP}\\margl${page.margins.left * TWIP}\\margr${page.margins.right * TWIP}\\margt${page.margins.top * TWIP}\\margb${page.margins.bottom * TWIP}${landscape ? '\\landscape' : ''}${(page.pageNumberStart ?? 1) > 1 ? `\\pgnstart${page.pageNumberStart}\\pgnstarts${page.pageNumberStart}\\pgnrestart` : ''}${page.pageNumberFormat === 'roman' ? '\\pgnucrm' : ''}${variants.even ? '\\facingp' : ''}${variants.first ? '\\titlepg' : ''}${(page.columns ?? 1) > 1 ? `\\cols${page.columns}\\colsx${Math.round((page.columnGap || 32) * TWIP)}${page.columnLine ? '\\linebetcol' : ''}` : ''}\\fs${Math.round((page.fontSize ?? 12) * 2)}\n`;
  const regions = (['header', 'footer'] as const).map((zone) => {
    const odd = rtfRegion(page, zone, contentWidth, title, variants.even ? `${zone}r` : zone);
    const even = variants.even ? rtfRegion(variants.even, zone, contentWidth, title, `${zone}l`, true) : '';
    const first = variants.first ? rtfRegion(variants.first, zone, contentWidth, title, `${zone}f`, true) : '';
    return odd + even + first;
  }).join('');
  return new Blob([`${header}${regions}${body}}`], { type: 'application/rtf' });
}

const dataUrlParts = (src: string) => {
  const match = /^data:([^;,]+)(;base64)?,(.*)$/s.exec(src);
  if (!match) return null;
  const extension = match[1].split('/')[1]?.replace('jpeg', 'jpg').replace('svg+xml', 'svg') ?? 'png';
  return { mime: match[1], extension, base64: Boolean(match[2]), data: match[3] };
};

const addDataFile = (zip: JSZip, path: string, parts: NonNullable<ReturnType<typeof dataUrlParts>>) => {
  if (parts.base64) zip.file(path, parts.data, { base64: true });
  else zip.file(path, decodeURIComponent(parts.data));
};

const odtRegion = (page: PageSettings, zone: 'header' | 'footer', title: string, variant = '') => {
  const zones = fieldZones(page, zone, title);
  if (!zones.some(Boolean) && !variant) return '';
  const part = (text: string) => text.split(/(\{pages?\})/).map((piece) => {
    if (piece === '{page}') return `<text:page-number${page.pageNumberFormat === 'roman' ? ' style:num-format="I"' : ''} text:select-page="current">1</text:page-number>`;
    if (piece === '{pages}') return '<text:page-count>1</text:page-count>';
    return odtText(piece);
  }).join('');
  return `<style:${zone}${variant}><text:p text:style-name="Region">${part(zones[0])}<text:tab/>${part(zones[1])}<text:tab/>${part(zones[2])}</text:p></style:${zone}${variant}>`;
};

export async function exportOdt(source: JSONContent, page: PageSettings, title: string): Promise<Blob> {
  const json = withoutDeletedText(source);
  const zip = new JSZip();
  zip.file('mimetype', 'application/vnd.oasis.opendocument.text', { compression: 'STORE' });
  const styles = new Map<string, string>();
  const manifestImages: string[] = [];
  let imageCount = 0;
  let noteCount = 0;
  const size = PAGE_SIZES[page.size];
  const landscape = page.orientation === 'landscape';
  const contentWidth = Math.max(200, (landscape ? size.height : size.width) - page.margins.left - page.margins.right);
  const cm = (px: number) => `${(px / 37.8).toFixed(2)}cm`;
  const register = (key: string, prefix: string) => {
    if (!styles.has(key)) styles.set(key, `${prefix}${styles.size + 1}`);
    return styles.get(key) ?? '';
  };
  const textStyle = (marks: Mark[]) => {
    const props = new Map<string, string>();
    for (const mark of marks) {
      if (mark.type === 'bold') props.set('fo:font-weight', 'bold');
      if (mark.type === 'italic') props.set('fo:font-style', 'italic');
      if (mark.type === 'underline') props.set('style:text-underline-style', 'solid').set('style:text-underline-width', 'auto');
      if (mark.type === 'strike') props.set('style:text-line-through-style', 'solid');
      if (mark.type === 'superscript') props.set('style:text-position', 'super 58%');
      if (mark.type === 'subscript') props.set('style:text-position', 'sub 58%');
      if (mark.type === 'link') props.set('style:text-underline-style', 'solid').set('style:text-underline-width', 'auto').set('fo:color', props.get('fo:color') ?? '#0563c1');
      if (mark.type === 'code') props.set('style:font-name', 'Consolas').set('fo:font-family', 'Consolas');
      if (mark.type === 'highlight') props.set('fo:background-color', `#${colorHex(mark.attrs?.color) ?? 'fff59d'}`);
      if (mark.type === 'textStyle') {
        const color = colorHex(mark.attrs?.color);
        if (color) props.set('fo:color', `#${color}`);
        const background = colorHex(mark.attrs?.backgroundColor);
        if (background) props.set('fo:background-color', `#${background}`);
        const size = pointSize(mark.attrs?.fontSize);
        if (size) props.set('fo:font-size', `${size}pt`);
        const font = bareFont(mark.attrs?.fontFamily);
        if (font) props.set('style:font-name', escapeXml(font)).set('fo:font-family', escapeXml(font));
      }
    }
    return props.size ? register(`text:${[...props].map(([name, value]) => `${name}="${value}"`).join(' ')}`, 'T') : '';
  };
  const definitions = resolveStyles(page);
  const customStyles = new Map<string, string>();
  const parentStyle = (node: JSONContent) => {
    const id = String(node.attrs?.styleId ?? '');
    if (!id || id === 'normal' || !definitions[id]) return 'Standard';
    if (/^h[1-6]$/.test(id)) return `Heading_20_${id.slice(1)}`;
    if (!customStyles.has(id)) customStyles.set(id, `Custom${customStyles.size + 1}`);
    return customStyles.get(id) ?? 'Standard';
  };
  const paragraphStyle = (node: JSONContent, parent = parentStyle(node), left = 0) => {
    const attrs = node.attrs ?? {};
    const props: string[] = [];
    const align = effectiveAlign(node);
    if (['left', 'right', 'center', 'justify'].includes(align)) props.push(`fo:text-align="${align === 'left' ? 'start' : align === 'right' ? 'end' : align}"`);
    const indent = (Number(attrs.indent) || 0) * 1.27 + left;
    if (indent) props.push(`fo:margin-left="${indent.toFixed(2)}cm"`);
    if (Number(attrs.indentRight)) props.push(`fo:margin-right="${cm(Number(attrs.indentRight))}"`);
    if (Number(attrs.firstLine)) props.push(`fo:text-indent="${cm(Number(attrs.firstLine))}"`);
    if (Number(attrs.lineHeight) > 0) props.push(`fo:line-height="${Math.round(Number(attrs.lineHeight) * 100)}%"`);
    for (const [key, name] of [['spaceBefore', 'top'], ['spaceAfter', 'bottom']]) {
      const value = attrs[key];
      if (value !== null && value !== undefined && Number.isFinite(Number(value))) props.push(`fo:margin-${name}="${Number(value)}pt"`);
    }
    if (attrs.keepNext) props.push('fo:keep-with-next="always"');
    if (attrs.pageBreakBefore) props.push('fo:break-before="page"');
    const shade = colorHex(attrs.shading);
    if (shade) props.push(`fo:background-color="#${shade}"`);
    return props.length ? register(`para:${parent}:${props.join(' ')}`, 'P') : parent;
  };
  const inline = (nodes: JSONContent[] = []): string => nodes.map((node) => {
    if (node.type === 'hardBreak') return '<text:line-break/>';
    if (node.type === 'image') {
      const parts = dataUrlParts(String(node.attrs?.src ?? ''));
      if (!parts) return odtText(`[${String(node.attrs?.alt || 'Ảnh')}]`);
      imageCount++;
      const path = `Pictures/image${imageCount}.${parts.extension}`;
      addDataFile(zip, path, parts);
      manifestImages.push(`<manifest:file-entry manifest:full-path="${path}" manifest:media-type="${parts.mime}"/>`);
      const { width, height } = imageBox(node, parts.base64 ? parts.data : null, contentWidth);
      const alt = String(node.attrs?.alt ?? '');
      return `<draw:frame text:anchor-type="as-char" svg:width="${cm(width)}" svg:height="${cm(height)}"><draw:image xlink:href="${path}" xlink:type="simple" xlink:show="embed" xlink:actuate="onLoad"/>${alt ? `<svg:desc>${escapeXml(alt)}</svg:desc>` : ''}</draw:frame>`;
    }
    if (node.type === 'equation') return odtText(equationText(node));
    if (node.type === 'mergeField') return odtText(`«${String(node.attrs?.name ?? '')}»`);
    if (node.type === 'footnote') {
      noteCount += 1;
      return `<text:note text:id="note${noteCount}" text:note-class="${node.attrs?.kind === 'end' ? 'endnote' : 'footnote'}"><text:note-citation>${noteCount}</text:note-citation><text:note-body><text:p>${odtText(String(node.attrs?.text ?? ''))}</text:p></text:note-body></text:note>`;
    }
    if (node.type !== 'text') return inline(node.content);
    const marks = (node.marks ?? []) as Mark[];
    const body = odtText(node.text ?? '');
    const link = marks.find((mark) => mark.type === 'link');
    const name = textStyle(marks);
    const span = name ? `<text:span text:style-name="${name}">${body}</text:span>` : body;
    return link ? `<text:a xlink:type="simple" xlink:href="${escapeXml(String(link.attrs?.href ?? ''))}">${span}</text:a>` : span;
  }).join('');
  const paragraph = (node: JSONContent, prefix = '', left = 0) => {
    return `<text:p text:style-name="${paragraphStyle(node, parentStyle(node), left)}">${prefix}${inline(node.content)}</text:p>`;
  };
  const block = (node: JSONContent, depth = 0, available = contentWidth, frame: ListFrame | null = null): string => {
    switch (node.type) {
      case 'heading': {
        const level = Math.min(6, Number(node.attrs?.level) || 1);
        return `<text:h text:style-name="${paragraphStyle(node, `Heading_20_${level}`)}" text:outline-level="${level}">${inline(node.content)}</text:h>`;
      }
      case 'paragraph': return paragraph(node);
      case 'bulletList':
      case 'orderedList': {
        const ordered = node.type === 'orderedList';
        const start = ordered ? listStart(node) : 1;
        const own = ordered ? listFrame(node, depth, frame) : null;
        const style = own ? own.style : String(node.attrs?.listStyle ?? '');
        const name = style ? register(`list:${own ? `ol:${isLegalLabel(style) ? own.ordered : own.from}` : 'ul:0'}:${style}`, 'L') : ordered ? 'ListNumber' : 'ListBullet';
        return `<text:list text:style-name="${name}">${(node.content ?? []).map((item, index) => `<text:list-item${!index && start > 1 ? ` text:start-value="${start}"` : ''}>${wrapInline(item.content).map((child) => block(child, depth + 1, available, own)).join('') || '<text:p text:style-name="Standard"/>'}</text:list-item>`).join('')}</text:list>`;
      }
      case 'taskList':
        return (node.content ?? []).map((item) => wrapInline(item.content).map((child, index) => {
          const prefix = index ? '' : `${item.attrs?.checked ? '☑' : '☐'} `;
          return child.type === 'paragraph' ? paragraph(child, prefix, 0.63 * depth) : `${prefix ? `<text:p>${prefix}</text:p>` : ''}${block(child, depth + 1, available)}`;
        }).join('')).join('');
      case 'blockquote': return wrapInline(node.content).map((child) => (child.type === 'paragraph' ? paragraph(child, '', 1) : block(child, depth, available))).join('');
      case 'codeBlock': return nodeText(node).split('\n').map((line) => `<text:p text:style-name="Code">${odtText(line)}</text:p>`).join('');
      case 'horizontalRule': return '<text:p text:style-name="Rule"/>';
      case 'pageBreak': return '<text:p text:style-name="BreakAfter"/>';
      case 'image':
      case 'equation': return paragraph({ type: 'paragraph', attrs: { textAlign: node.attrs?.align ?? (node.type === 'equation' ? 'center' : '') }, content: [node] });
      case 'table': {
        const grid = placeTable(node);
        const widths = tableColumnWidths(node, grid.columns, available);
        const columns = widths.map((width) => `<table:table-column table:style-name="${register(`column:style:column-width="${cm(width)}"`, 'C')}"/>`).join('');
        const rows = Array.from({ length: grid.rowCount }, (_, r) => {
          let header = r === 0;
          const cells = Array.from({ length: grid.columns }, (_, c) => {
            const hit = grid.at(r, c);
            if (hit && !(hit.top && hit.left)) return '<table:covered-table-cell/>';
            const cell = hit?.placed.node;
            if (cell?.type !== 'tableHeader' || (hit?.placed.height ?? 1) > 1) header = false;
            const spans = hit ? `${hit.placed.width > 1 ? ` table:number-columns-spanned="${hit.placed.width}"` : ''}${hit.placed.height > 1 ? ` table:number-rows-spanned="${hit.placed.height}"` : ''}` : '';
            const fill = cellFill(cell);
            const vertical = { middle: 'middle', bottom: 'bottom' }[String(cell?.attrs?.vAlign ?? '')];
            const style = fill || vertical ? register(`cell:fo:padding="0.1cm" fo:border="0.5pt solid #c8ced8"${fill ? ` fo:background-color="#${fill}"` : ''}${vertical ? ` style:vertical-align="${vertical}"` : ''}`, 'D') : 'Cell';
            const inner = widths.slice(c, c + (hit?.placed.width ?? 1)).reduce((sum, width) => sum + width, 0) - 10;
            const source = cell?.type === 'tableHeader' ? boldText(cell) : cell;
            return `<table:table-cell table:style-name="${style}" office:value-type="string"${spans}>${wrapInline(source?.content).map((child) => block(child, 0, Math.max(20, inner))).join('') || '<text:p text:style-name="Standard"/>'}</table:table-cell>`;
          }).join('');
          const row = `<table:table-row>${cells}</table:table-row>`;
          return header ? `<table:table-header-rows>${row}</table:table-header-rows>` : row;
        }).join('');
        const total = widths.reduce((sum, width) => sum + width, 0);
        const align = { center: 'center', right: 'right' }[String(node.attrs?.tableAlign ?? '')] ?? 'left';
        return `<table:table table:style-name="${register(`table:style:width="${cm(total)}" table:align="${align}"`, 'B')}">${columns}${rows}</table:table>`;
      }
      default: return (node.content ?? []).map((child) => block(child, depth, available)).join('');
    }
  };
  const start = Math.floor(Number(page.pageNumberStart)) || 1;
  const body = (json.content ?? []).map((node) => block(node)).join('').replace(/^<text:(p|h) text:style-name="([^"]*)"/, (whole, tag: string, name: string) => {
    if (start < 2) return whole;
    const known = [...styles].find(([, value]) => value === name)?.[0];
    return `<text:${tag} text:style-name="${register(`first:${known ?? `para:${name}:`}`, 'P')}"`;
  });
  const styleXml = (name: string, display: string, def: DocStyleDef, extra = '') => {
    const color = colorHex(def.color);
    const paragraphProps = [def.align ? `fo:text-align="${{ left: 'start', right: 'end' }[def.align as string] ?? def.align}"` : '', def.line ? `fo:line-height="${Math.round(def.line * 100)}%"` : '', def.before !== undefined ? `fo:margin-top="${def.before}pt"` : '', def.after !== undefined ? `fo:margin-bottom="${def.after}pt"` : '', /^h\d$/.test(extra) ? 'fo:keep-with-next="always"' : ''].filter(Boolean).join(' ');
    const family = bareFont(def.font);
    const textProps = [family ? `style:font-name="${escapeXml(family)}" fo:font-family="${escapeXml(family)}"` : '', def.size ? `fo:font-size="${def.size}pt"` : '', color ? `fo:color="#${color}"` : '', def.bold !== undefined ? `fo:font-weight="${def.bold ? 'bold' : 'normal'}"` : '', def.italic ? 'fo:font-style="italic"' : '', def.underline ? 'style:text-underline-style="solid" style:text-underline-width="auto"' : '', def.caps ? 'fo:text-transform="uppercase"' : ''].filter(Boolean).join(' ');
    return `<style:style style:name="${name}" style:display-name="${escapeXml(display)}" style:family="paragraph"${name === 'Standard' ? '' : ' style:parent-style-name="Standard" style:next-style-name="Standard"'}${/^h\d$/.test(extra) ? ` style:default-outline-level="${extra.slice(1)}"` : ''}><style:paragraph-properties ${paragraphProps}/><style:text-properties ${textProps}/></style:style>`;
  };
  const FAMILIES: Record<string, string> = { text: 'text', column: 'table-column', cell: 'table-cell', table: 'table' };
  const numFormat = (format: string) => `style:num-format="${format === '01' ? '01, 02, 03, ...' : format}"${/^a$/i.test(format) ? ' style:num-letter-sync="true"' : ''}`;
  const listStyle = (name: string, ordered: boolean, style: string, from = 0) => `<text:list-style style:name="${name}">${Array.from({ length: 9 }, (_, level) => {
    const position = `<style:list-level-properties text:space-before="${(0.6 * (level + 1)).toFixed(1)}cm" text:min-label-width="0.6cm" text:min-label-distance="0.15cm"/>`;
    const display = level > from ? ` text:display-levels="${level - from + 1}"` : '';
    const label = ordered ? listLabel(style) : null;
    if (label) {
      const [before, after] = label.text.split(/%[NL]/);
      const format = label.format === 'none' || after === undefined ? '' : isLegalLabel(style) ? '1' : numberText(label.format, 1);
      return `<text:list-level-style-number text:level="${level + 1}" ${numFormat(format)} style:num-prefix="${escapeXml(before)}" style:num-suffix="${escapeXml(after ?? '')}"${isLegalLabel(style) ? display : ''}>${position}</text:list-level-style-number>`;
    }
    if (ordered) return `<text:list-level-style-number text:level="${level + 1}" ${numFormat(style === 'decimal-leading-zero' ? '01' : orderedFormat(style, level - from))} style:num-suffix="."${style === 'multi-legal' ? display : ''}>${position}</text:list-level-style-number>`;
    return `<text:list-level-style-bullet text:level="${level + 1}" text:bullet-char="${escapeXml(BULLETS[style] ?? [...style][0] ?? ['•', '○', '■'][level % 3])}">${position}</text:list-level-style-bullet>`;
  }).join('')}</text:list-style>`;
  const automatic = [...styles.entries()].map(([key, name]) => {
    const [kind, props] = [key.slice(0, key.indexOf(':')), key.slice(key.indexOf(':') + 1)];
    if (kind === 'list') {
      const [, type, from, style] = /^(ol|ul):(\d+):(.*)$/s.exec(props)!;
      return listStyle(name, type === 'ol', style, Number(from));
    }
    if (kind === 'first') {
      const rest = props.slice(5);
      return `<style:style style:name="${name}" style:family="paragraph" style:parent-style-name="${rest.slice(0, rest.indexOf(':'))}" style:master-page-name="Standard"><style:paragraph-properties style:page-number="${start}" ${rest.slice(rest.indexOf(':') + 1)}/></style:style>`;
    }
    if (kind === 'para') return `<style:style style:name="${name}" style:family="paragraph" style:parent-style-name="${props.slice(0, props.indexOf(':'))}"><style:paragraph-properties ${props.slice(props.indexOf(':') + 1)}/></style:style>`;
    return `<style:style style:name="${name}" style:family="${FAMILIES[kind]}"><style:${FAMILIES[kind]}-properties ${props}/></style:style>`;
  }).join('');
  const NS = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:meta="urn:oasis:names:tc:opendocument:xmlns:meta:1.0" office:version="1.3"';
  const font = bareFont(page.fontFamily) || 'Arial';
  const variants = regionVariants(page);
  const columnCount = Math.floor(Number(page.columns)) || 1;
  const pageColumns = columnCount > 1 ? `<style:columns fo:column-count="${columnCount}" fo:column-gap="${cm(page.columnGap || 32)}"/>` : '';
  const regions = (['header', 'footer'] as const).map((zone) => {
    const base = odtRegion(page, zone, title) || (variants.even || variants.first ? `<style:${zone}><text:p/></style:${zone}>` : '');
    return base + (variants.even ? odtRegion(variants.even, zone, title, '-left') : '') + (variants.first ? odtRegion(variants.first, zone, title, '-first') : '');
  }).join('');
  const paragraphStyles = [
    styleXml('Standard', 'Standard', { ...definitions.normal, size: undefined, font: undefined, after: definitions.normal.after ?? 6 }),
    ...[1, 2, 3, 4, 5, 6].map((level) => styleXml(`Heading_20_${level}`, `Heading ${level}`, definitions[`h${level}`], `h${level}`)),
    ...[...customStyles].map(([id, name]) => styleXml(name, definitions[id].name, definitions[id])),
  ].join('');
  zip.file('content.xml', `<?xml version="1.0" encoding="UTF-8"?><office:document-content ${NS}><office:automatic-styles>${automatic}<style:style style:name="Code" style:family="paragraph" style:parent-style-name="Standard"><style:paragraph-properties fo:margin-top="0cm" fo:margin-bottom="0cm"/><style:text-properties style:font-name="Consolas" fo:font-family="Consolas" fo:font-size="10pt"/></style:style><style:style style:name="Rule" style:family="paragraph" style:parent-style-name="Standard"><style:paragraph-properties fo:border-top="none" fo:border-left="none" fo:border-right="none" fo:border-bottom="0.75pt solid #808080" fo:padding="0.02cm"/></style:style><style:style style:name="BreakAfter" style:family="paragraph" style:parent-style-name="Standard"><style:paragraph-properties fo:break-after="page"/></style:style><style:style style:name="Cell" style:family="table-cell"><style:table-cell-properties fo:padding="0.1cm" fo:border="0.5pt solid #c8ced8"/></style:style>${listStyle('ListBullet', false, '')}${listStyle('ListNumber', true, '')}</office:automatic-styles><office:body><office:text>${body || '<text:p text:style-name="Standard"/>'}</office:text></office:body></office:document-content>`);
  zip.file('styles.xml', `<?xml version="1.0" encoding="UTF-8"?><office:document-styles ${NS}><office:styles><style:default-style style:family="paragraph"><style:text-properties style:font-name="${escapeXml(font)}" fo:font-family="${escapeXml(font)}" fo:font-size="${page.fontSize ?? 12}pt" fo:language="vi" fo:country="VN"/></style:default-style>${paragraphStyles}<style:style style:name="Region" style:family="paragraph" style:parent-style-name="Standard"><style:paragraph-properties fo:margin-bottom="0cm"><style:tab-stops><style:tab-stop style:position="${cm(contentWidth / 2)}" style:type="center"/><style:tab-stop style:position="${cm(contentWidth)}" style:type="right"/></style:tab-stops></style:paragraph-properties><style:text-properties fo:font-size="9pt"/></style:style></office:styles><office:automatic-styles><style:page-layout style:name="PM"><style:page-layout-properties fo:page-width="${cm(landscape ? size.height : size.width)}" fo:page-height="${cm(landscape ? size.width : size.height)}" style:print-orientation="${page.orientation}" fo:margin-top="${cm(page.margins.top)}" fo:margin-bottom="${cm(page.margins.bottom)}" fo:margin-left="${cm(page.margins.left)}" fo:margin-right="${cm(page.margins.right)}">${pageColumns}</style:page-layout-properties></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="Standard" style:page-layout-name="PM">${regions}</style:master-page></office:master-styles></office:document-styles>`);
  zip.file('meta.xml', `<?xml version="1.0" encoding="UTF-8"?><office:document-meta ${NS}><office:meta><dc:title>${escapeXml(title)}</dc:title><dc:creator>${escapeXml(page.properties?.author || 'Office 23')}</dc:creator>${page.properties?.subject ? `<dc:subject>${escapeXml(page.properties.subject)}</dc:subject>` : ''}<meta:generator>23 Docs</meta:generator></office:meta></office:document-meta>`);
  zip.file('META-INF/manifest.xml', `<?xml version="1.0" encoding="UTF-8"?><manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.3"><manifest:file-entry manifest:full-path="/" manifest:media-type="application/vnd.oasis.opendocument.text"/><manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/><manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/><manifest:file-entry manifest:full-path="meta.xml" manifest:media-type="text/xml"/>${manifestImages.join('')}</manifest:manifest>`);
  return zip.generateAsync({ type: 'blob', mimeType: 'application/vnd.oasis.opendocument.text' });
}

export async function exportEpub(source: JSONContent, page: PageSettings, title: string): Promise<Blob> {
  const json = withoutDeletedText(source);
  const zip = new JSZip();
  zip.file('mimetype', 'application/epub+zip', { compression: 'STORE' });
  zip.file('META-INF/container.xml', '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>');
  const images: { id: string; href: string; mime: string }[] = [];
  const notes: string[] = [];
  const inline = (nodes: JSONContent[] = []): string => nodes.map((node) => {
    if (node.type === 'hardBreak') return '<br/>';
    if (node.type === 'image') {
      const parts = dataUrlParts(String(node.attrs?.src ?? ''));
      if (!parts) return '';
      const href = `images/i${images.length + 1}.${parts.extension}`;
      images.push({ id: `img${images.length + 1}`, href, mime: parts.mime });
      addDataFile(zip, `OEBPS/${href}`, parts);
      return `<img src="${href}" alt="${escapeXml(String(node.attrs?.alt ?? ''))}"/>`;
    }
    if (node.type === 'footnote') {
      notes.push(String(node.attrs?.text ?? ''));
      const id = notes.length;
      return `<sup><a epub:type="noteref" href="notes.xhtml#n${id}">${id}</a></sup>`;
    }
    if (node.type === 'equation') return escapeXml(equationText(node));
    if (node.type === 'mergeField') return escapeXml(`«${String(node.attrs?.name ?? '')}»`);
    if (node.type !== 'text') return inline(node.content);
    let text = escapeXml(node.text ?? '');
    for (const mark of (node.marks ?? []) as Mark[]) {
      if (mark.type === 'bold') text = `<strong>${text}</strong>`;
      if (mark.type === 'italic') text = `<em>${text}</em>`;
      if (mark.type === 'underline') text = `<u>${text}</u>`;
      if (mark.type === 'strike') text = `<s>${text}</s>`;
      if (mark.type === 'superscript') text = `<sup>${text}</sup>`;
      if (mark.type === 'subscript') text = `<sub>${text}</sub>`;
      if (mark.type === 'code') text = `<code>${text}</code>`;
      if (mark.type === 'link' && !/^(?:#|$)/.test(String(mark.attrs?.href ?? '').trim())) text = `<a href="${escapeXml(String(mark.attrs?.href ?? ''))}">${text}</a>`;
    }
    return text;
  }).join('');
  const block = (node: JSONContent): string => {
    switch (node.type) {
      case 'heading': {
        const level = Math.min(6, Number(node.attrs?.level) || 1);
        return `<h${level}>${inline(node.content)}</h${level}>`;
      }
      case 'paragraph': return `<p>${inline(node.content)}</p>`;
      case 'bulletList': return `<ul>${(node.content ?? []).map((item) => `<li>${(item.content ?? []).map(block).join('')}</li>`).join('')}</ul>`;
      case 'orderedList': return `<ol${Number(node.attrs?.start) > 1 ? ` start="${Math.floor(Number(node.attrs?.start))}"` : ''}>${(node.content ?? []).map((item) => `<li${listMarkerAttributes(item)}>${(item.content ?? []).map(block).join('')}</li>`).join('')}</ol>`;
      case 'taskList': return `<ul>${(node.content ?? []).map((item) => `<li>${item.attrs?.checked ? '☑' : '☐'} ${inline(item.content?.[0]?.content)}${(item.content ?? []).slice(1).map(block).join('')}</li>`).join('')}</ul>`;
      case 'blockquote': return `<blockquote>${(node.content ?? []).map(block).join('')}</blockquote>`;
      case 'codeBlock': return `<pre>${escapeXml(nodeText(node))}</pre>`;
      case 'horizontalRule': return '<hr/>';
      case 'pageBreak': return '';
      case 'image':
      case 'equation': return `<p>${inline([node])}</p>`;
      case 'table': return `<table>${(node.content ?? []).map((row) => `<tr>${(row.content ?? []).map((cell) => {
        const tag = cell.type === 'tableHeader' ? 'th' : 'td';
        const span = ['colspan', 'rowspan'].map(key => {
          const count = Number(cell.attrs?.[key]);
          return Number.isInteger(count) && count > 1 ? ` ${key}="${count}"` : '';
        }).join('');
        return `<${tag}${span}>${(cell.content ?? []).map(block).join('')}</${tag}>`;
      }).join('')}</tr>`).join('')}</table>`;
      default: return (node.content ?? []).map(block).join('');
    }
  };
  const chapters: { title: string; body: string }[] = [];
  for (const node of json.content ?? []) {
    if (node.type === 'heading' && Number(node.attrs?.level) === 1) chapters.push({ title: nodeText(node).trim() || 'Chương', body: block(node) });
    else {
      if (!chapters.length) chapters.push({ title, body: '' });
      chapters[chapters.length - 1].body += block(node);
    }
  }
  if (!chapters.length) chapters.push({ title, body: '<p></p>' });
  chapters.forEach((chapter, index) => {
    zip.file(`OEBPS/c${index + 1}.xhtml`, `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE html><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="vi" lang="vi"><head><title>${escapeXml(chapter.title)}</title><link rel="stylesheet" href="style.css"/></head><body>${chapter.body}</body></html>`);
  });
  if (notes.length) zip.file('OEBPS/notes.xhtml', `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE html><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="vi" lang="vi"><head><title>Chú thích</title><link rel="stylesheet" href="style.css"/></head><body><h1>Chú thích</h1>${notes.map((text, i) => `<aside epub:type="footnote" id="n${i + 1}"><p>${i + 1}. ${escapeXml(text)}</p></aside>`).join('')}</body></html>`);
  zip.file('OEBPS/style.css', `body{font-family:"${(page.fontFamily ?? 'serif').replace(/[^\p{L}\p{M}\p{N} ._+-]/gu, '')}",serif;line-height:1.6}table{border-collapse:collapse;width:100%}th,td{border:1px solid #bbb;padding:4px 8px}img{max-width:100%}blockquote{margin:1em;color:#555}pre{white-space:pre-wrap;font-family:monospace}`);
  zip.file('OEBPS/nav.xhtml', `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE html><html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="vi" lang="vi"><head><title>Mục lục</title></head><body><nav epub:type="toc"><h1>Mục lục</h1><ol>${chapters.map((c, i) => `<li><a href="c${i + 1}.xhtml">${escapeXml(c.title)}</a></li>`).join('')}</ol></nav></body></html>`);
  const id = `urn:uuid:${crypto.randomUUID()}`;
  zip.file('OEBPS/content.opf', `<?xml version="1.0" encoding="UTF-8"?><package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id"><metadata xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:identifier id="id">${id}</dc:identifier><dc:title>${escapeXml(title)}</dc:title><dc:language>${page.language ?? 'vi'}</dc:language><dc:creator>${escapeXml(page.properties?.author || 'Office 23')}</dc:creator><meta property="dcterms:modified">${new Date().toISOString().replace(/\.\d+Z$/, 'Z')}</meta></metadata><manifest><item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/><item id="css" href="style.css" media-type="text/css"/>${chapters.map((_, i) => `<item id="c${i + 1}" href="c${i + 1}.xhtml" media-type="application/xhtml+xml"/>`).join('')}${notes.length ? '<item id="notes" href="notes.xhtml" media-type="application/xhtml+xml"/>' : ''}${images.map((img) => `<item id="${img.id}" href="${img.href}" media-type="${img.mime}"/>`).join('')}</manifest><spine>${chapters.map((_, i) => `<itemref idref="c${i + 1}"/>`).join('')}${notes.length ? '<itemref idref="notes"/>' : ''}</spine></package>`);
  return zip.generateAsync({ type: 'blob', mimeType: 'application/epub+zip' });
}
