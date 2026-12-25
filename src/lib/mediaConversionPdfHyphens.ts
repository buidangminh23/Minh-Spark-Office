import type { PDFPageProxy, TextItem } from 'pdfjs-dist/types/src/display/api';

const SOFT_HYPHEN = /\u00ad/u;
const visible = (text: string) => text.normalize('NFKC').replace(/[\s\u00ad]+/gu, '');

type HiddenHyphen = { position: number; width: number; operation: number };
type FontText = { text: string; operations: number[]; hyphens: HiddenHyphen[] };

function isGlyph(value: unknown): value is { unicode: string; width: number } {
  return !!value && typeof value === 'object' && 'unicode' in value && 'width' in value && typeof value.unicode === 'string' && typeof value.width === 'number';
}

export function fontTexts(operations: { fnArray: number[]; argsArray: unknown[][] }, ops: { setFont: number; showText: number; save: number; restore: number; paintFormXObjectBegin: number; paintFormXObjectEnd: number }): Map<string, FontText> {
  const fonts = new Map<string, FontText>();
  const stack: string[] = [];
  let name = '';
  for (const [index, operation] of operations.fnArray.entries()) {
    const args = operations.argsArray[index];
    if (operation === ops.save || operation === ops.paintFormXObjectBegin) stack.push(name);
    else if (operation === ops.restore || operation === ops.paintFormXObjectEnd) name = stack.pop() ?? name;
    else if (operation === ops.setFont) name = String(args[0]);
    else if (operation === ops.showText && Array.isArray(args[0])) {
      const font = fonts.get(name) ?? { text: '', operations: [], hyphens: [] };
      fonts.set(name, font);
      for (const glyph of args[0]) {
        if (!isGlyph(glyph)) continue;
        if (SOFT_HYPHEN.test(glyph.unicode)) {
          if (glyph.width > 0) font.hyphens.push({ position: font.text.length, width: glyph.width / 1000, operation: index });
          continue;
        }
        const text = visible(glyph.unicode);
        for (let i = 0; i < text.length; i++) font.operations.push(index);
        font.text += text;
      }
    }
  }
  return fonts;
}

export function restoreHyphens(items: TextItem[], fonts: Map<string, FontText>): TextItem[] {
  const cursors = new Map<string, number>();
  return items.map((item) => {
    const font = fonts.get(item.fontName);
    const needle = visible(item.str);
    if (!font?.hyphens.length || !needle) return item;
    const start = font.text.indexOf(needle, cursors.get(item.fontName) ?? 0);
    if (start < 0) return item;
    const end = start + needle.length;
    cursors.set(item.fontName, end);
    const leads = (hyphen: HiddenHyphen) => font.operations[hyphen.position] === hyphen.operation
      || (font.operations[hyphen.position - 1] !== hyphen.operation && /\d/.test(font.text[hyphen.position] ?? ''));
    const found = font.hyphens.filter((hyphen) => (hyphen.position > start && hyphen.position < end)
      || (hyphen.position === start && leads(hyphen)) || (hyphen.position === end && !leads(hyphen)));
    if (!found.length) return item;
    const scale = Math.hypot(item.transform[0], item.transform[1]);
    const shift = font.hyphens.reduce((sum, hyphen) => sum + (hyphen.position < start && hyphen.operation === font.operations[start] ? hyphen.width : 0), 0);
    let str = '';
    let position = start;
    let next = 0;
    for (const character of item.str) {
      const length = visible(character).length;
      while (length && next < found.length && found[next].position <= position) { str += '-'; next++; }
      str += character;
      position += length;
    }
    const trailing = '-'.repeat(found.length - next);
    if (trailing) str = str.replace(/\s*$/u, (space) => trailing + space);
    const transform = [...item.transform];
    transform[4] += transform[0] * shift;
    transform[5] += transform[1] * shift;
    return { ...item, str, transform, width: item.width + found.reduce((sum, hyphen) => sum + hyphen.width, 0) * scale };
  });
}

export async function withPrintedHyphens(page: PDFPageProxy, items: TextItem[]): Promise<TextItem[]> {
  if (!items.some((item) => item.str.trim())) return items;
  const [operations, { OPS }] = await Promise.all([page.getOperatorList(), import('pdfjs-dist/legacy/build/pdf.mjs')]);
  return restoreHyphens(items, fontTexts(operations, OPS as unknown as Parameters<typeof fontTexts>[1]));
}
