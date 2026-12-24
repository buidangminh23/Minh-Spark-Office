import type { PDFDocument, PDFName, PDFPage, PDFRef } from 'pdf-lib';
import { hasRtlText } from './bidiText';

const CODES_PER_FONT = 255;
const EM = 1000;
const LONE_SPACE = '\u034f ';
const SPACE_ACTUAL_TEXT = '<</ActualText<FEFF0020>>>';
const ATTACHED = /^[\p{M}\u200d]$/u;
const hex = (value: number, digits: number) => value.toString(16).padStart(digits, '0');
const utf16 = (text: string) => Array.from({ length: text.length }, (_, index) => hex(text.charCodeAt(index), 4)).join('');

const glyphSlots = (glyph: string) => glyph === LONE_SPACE ? 1 : [...glyph].filter((character) => !ATTACHED.test(character)).length;
const slotCount = (glyphs: string[]) => glyphs.reduce((sum, glyph) => sum + glyphSlots(glyph), 0);

function rtlPieces(text: string): string[][] {
  const [, before, core, after] = /^([^\p{L}\p{M}\p{N}]*)(.*?)([^\p{L}\p{M}\p{N}]*)$/su.exec(text)!;
  const lead = core ? /\s?$/u.exec(before)![0] : '';
  const loose = (marks: string) => (marks.match(/\S\s?|\s/gu) ?? []).map((glyph) => [glyph.trim() ? glyph : LONE_SPACE]);
  const word = (`${lead}${core}`.match(/\s\P{M}|./gsu) ?? []).map((glyph) => glyph.length > 1 && /^\s/u.test(glyph) ? `${glyph.slice(1)}${glyph[0]}` : glyph).reverse();
  return [...loose(before.slice(0, before.length - lead.length)), ...(core ? [word] : []), ...loose(after)];
}

type HiddenFont = { name: string; ref: PDFRef; codes: Map<string, number> };

function characterMap(codes: Map<string, number>): string {
  const entries = [...codes].map(([text, code]) => `<${hex(code, 2)}> <${utf16(text)}>`);
  const blocks: string[] = [];
  for (let start = 0; start < entries.length; start += 100) {
    const block = entries.slice(start, start + 100);
    blocks.push(`${block.length} beginbfchar\n${block.join('\n')}\nendbfchar`);
  }
  return `/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CMapName /Office23Hidden def\n/CMapType 2 def\n1 begincodespacerange\n<00> <ff>\nendcodespacerange\n${blocks.join('\n')}\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend`;
}

export function hiddenTextWriter(lib: typeof import('pdf-lib'), pdf: PDFDocument) {
  const fonts: HiddenFont[] = [];
  const keys = new WeakMap<PDFPage, Map<HiddenFont, PDFName>>();

  const fontFor = (characters: string[]) => {
    const current = fonts.at(-1);
    const fits = current && current.codes.size + characters.filter((character) => !current.codes.has(character)).length <= CODES_PER_FONT;
    const font = fits ? current : { name: `Hidden${fonts.length + 1}`, ref: pdf.context.nextRef(), codes: new Map<string, number>() };
    if (!fits) fonts.push(font);
    for (const character of characters) if (!font.codes.has(character)) font.codes.set(character, font.codes.size + 1);
    return font;
  };

  let spacer: HiddenFont | undefined;
  const show = (page: PDFPage, characters: string[], x: number, y: number, size: number, advance: number, own?: HiddenFont) => {
    let offset = 0;
    const known = keys.get(page) ?? new Map<HiddenFont, PDFName>();
    keys.set(page, known);
    for (let start = 0; start < characters.length;) {
      const used = new Set<string>();
      let end = start;
      while (end < characters.length && (used.has(characters[end]) || used.size < CODES_PER_FONT)) used.add(characters[end++]);
      const part = characters.slice(start, end);
      const font = own ?? fontFor([...used]);
      const key = known.get(font) ?? page.node.newFontDictionary(font.name, font.ref);
      known.set(font, key);
      page.pushOperators(
        lib.pushGraphicsState(), lib.beginText(), lib.setFontAndSize(key, size), lib.setCharacterSqueeze(advance / size * 100),
        lib.setTextMatrix(1, 0, 0, 1, x + offset, y), lib.showText(lib.PDFHexString.of(part.map((character) => hex(font.codes.get(character)!, 2)).join(''))),
        lib.endText(), lib.popGraphicsState(),
      );
      offset += advance * slotCount(part);
      start = end;
    }
  };

  const showSpace = (page: PDFPage, x: number, y: number, size: number, advance: number) => {
    spacer ??= { name: 'HiddenSpace', ref: pdf.context.nextRef(), codes: new Map([[LONE_SPACE, 1]]) };
    page.pushOperators(lib.PDFOperator.of(lib.PDFOperatorNames.BeginMarkedContentSequence, [lib.PDFName.of('Span'), SPACE_ACTUAL_TEXT]));
    show(page, [LONE_SPACE], x, y, size, advance, spacer);
    page.pushOperators(lib.endMarkedContent());
  };

  return {
    write(page: PDFPage, text: string, x: number, y: number, size: number, width: number, rtl = false) {
      if (!text || !(width > 0) || !(size > 0)) return;
      const backwards = rtl || hasRtlText(text);
      const pieces = backwards ? rtlPieces(text) : [text.match(/[^\s\p{M}]\s|./gsu) ?? []];
      const advance = width / Math.max(1, slotCount(pieces.flat()));
      let right = x + width;
      for (const glyphs of pieces) {
        right -= advance * slotCount(glyphs);
        const start = backwards ? right : x;
        if (glyphs[0] === LONE_SPACE) showSpace(page, start, y, size, advance);
        else show(page, glyphs, start, y, size, advance);
      }
    },
    finish() {
      const used = [...fonts, ...(spacer ? [spacer] : [])];
      if (!used.length) return;
      const blank = [0, 1, 2].map((slots) => slots * EM).map((width) => pdf.context.register(pdf.context.stream(`${width} 0 d0`)));
      for (const { ref, codes } of used) {
        const slots = [...codes.keys()].map(glyphSlots);
        const count = codes.size;
        const names = Array.from({ length: count }, (_, index) => `g${index + 1}`);
        pdf.context.assign(ref, pdf.context.obj({
          Type: 'Font', Subtype: 'Type3', FontBBox: [0, 0, EM, EM], FontMatrix: [1 / EM, 0, 0, 1 / EM, 0, 0], FirstChar: 1, LastChar: count,
          Widths: slots.map((count) => count * EM), Resources: {}, CharProcs: Object.fromEntries(names.map((name, index) => [name, blank[slots[index]]])),
          Encoding: { Type: 'Encoding', Differences: [1, ...names] }, ToUnicode: pdf.context.register(pdf.context.flateStream(characterMap(codes))),
        }));
      }
    },
  };
}
