import fontkit, { type Font } from '@pdf-lib/fontkit';
import type { JSONContent } from '@tiptap/react';
import { hasRtlText } from './bidiText';
import { fontFamilyKind, type FontFamily, type TextStyle } from './officeConversionLayout';

export type ConversionFace = `${FontFamily}${'' | '-bold'}${'' | '-italic'}`;
export type LoadedFace = { bytes: ArrayBuffer; font: Font; advances: Map<number, number | null> };
export type TextSegment = { text: string; width: number; face: ConversionFace | null };

const FACE_URLS: Record<ConversionFace, () => Promise<{ default: string }>> = {
  sans: () => import('dejavu-fonts-ttf/ttf/DejaVuSansCondensed.ttf?url'),
  'sans-bold': () => import('dejavu-fonts-ttf/ttf/DejaVuSansCondensed-Bold.ttf?url'),
  'sans-italic': () => import('dejavu-fonts-ttf/ttf/DejaVuSansCondensed-Oblique.ttf?url'),
  'sans-bold-italic': () => import('dejavu-fonts-ttf/ttf/DejaVuSansCondensed-BoldOblique.ttf?url'),
  serif: () => import('dejavu-fonts-ttf/ttf/DejaVuSerifCondensed.ttf?url'),
  'serif-bold': () => import('dejavu-fonts-ttf/ttf/DejaVuSerifCondensed-Bold.ttf?url'),
  'serif-italic': () => import('dejavu-fonts-ttf/ttf/DejaVuSerifCondensed-Italic.ttf?url'),
  'serif-bold-italic': () => import('dejavu-fonts-ttf/ttf/DejaVuSerifCondensed-BoldItalic.ttf?url'),
  mono: () => import('dejavu-fonts-ttf/ttf/DejaVuSansMono.ttf?url'),
  'mono-bold': () => import('dejavu-fonts-ttf/ttf/DejaVuSansMono-Bold.ttf?url'),
  'mono-italic': () => import('dejavu-fonts-ttf/ttf/DejaVuSansMono-Oblique.ttf?url'),
  'mono-bold-italic': () => import('dejavu-fonts-ttf/ttf/DejaVuSansMono-BoldOblique.ttf?url'),
};

const faceName = (family: FontFamily, bold: boolean, italic: boolean) => `${family}${bold ? '-bold' : ''}${italic ? '-italic' : ''}` as ConversionFace;
const COMBINING = /[\p{M}\u200d]/u;
const graphemes = new Intl.Segmenter('vi', { granularity: 'grapheme' });

function clusters(text: string): string[] {
  return COMBINING.test(text) ? Array.from(graphemes.segment(text), (part) => part.segment) : [...text];
}

export function neededFaces(json: JSONContent): ConversionFace[] {
  const families = new Set<FontFamily>(['sans']);
  let bold = false;
  let italic = false;
  const pending = [json];
  while (pending.length) {
    const node = pending.pop()!;
    if (node.type === 'heading' || node.type === 'tableHeader' || node.type === 'table') bold = true;
    if (node.type === 'equation') italic = true;
    if (node.type === 'codeBlock') families.add('mono');
    for (const mark of node.marks ?? []) {
      if (mark.type === 'bold') bold = true;
      if (mark.type === 'italic') italic = true;
      if (mark.type === 'code') families.add('mono');
      const family = mark.type === 'textStyle' && fontFamilyKind(mark.attrs?.fontFamily);
      if (family) families.add(family);
    }
    for (const child of node.content ?? []) pending.push(child);
  }
  return [...families].flatMap((family) => [false, true].flatMap((heavy) => [false, true].flatMap((slanted) => (heavy && !bold) || (slanted && !italic) ? [] : [faceName(family, heavy, slanted)])));
}

export function createFace(bytes: ArrayBuffer): LoadedFace {
  return { bytes, font: fontkit.create(new Uint8Array(bytes)), advances: new Map() };
}

export async function loadFaces(names: ConversionFace[], signal?: AbortSignal): Promise<Map<ConversionFace, LoadedFace>> {
  return new Map(await Promise.all(names.map(async (name) => {
    const response = await fetch((await FACE_URLS[name]()).default, { signal });
    if (!response.ok) throw new Error('Không tải được phông chữ để tạo PDF.');
    return [name, createFace(await response.arrayBuffer())] as const;
  })));
}

function advance(face: LoadedFace, character: string): number | null {
  const code = character.codePointAt(0)!;
  let value = face.advances.get(code);
  if (value === undefined) {
    value = face.font.hasGlyphForCodePoint(code) ? face.font.glyphForCodePoint(code).advanceWidth / face.font.unitsPerEm : null;
    face.advances.set(code, value);
  }
  return value;
}

export function textSegments(text: string, style: TextStyle, faces: Map<ConversionFace, LoadedFace>, measureOther: (text: string, style: TextStyle) => number): TextSegment[] {
  if (style.rtl) return [{ text, width: measureOther(text, style), face: null }];
  const characters = clusters(text).map((cluster) => cluster.replace(/\ufe0f$/, '') || cluster);
  const covers = (name: ConversionFace) => faces.has(name) && characters.every((character) => COMBINING.test(character) || advance(faces.get(name)!, character) !== null);
  const preferred = faceName(style.family, style.bold, style.italic);
  const name = style.family === 'mono' && !covers(preferred) ? faceName('sans', style.bold, style.italic) : preferred;
  const face = faces.get(name);
  const segments: TextSegment[] = [];
  for (const character of characters) {
    const last = segments.at(-1);
    const width = face && !COMBINING.test(character) && !hasRtlText(character) ? advance(face, character) : null;
    const target = width === null ? null : name;
    if (last && last.face === target) { last.text += character; last.width += (width ?? 0) * style.size; }
    else segments.push({ text: character, width: (width ?? 0) * style.size, face: target });
  }
  for (const segment of segments) if (segment.face === null) segment.width = measureOther(segment.text, style);
  return segments;
}
