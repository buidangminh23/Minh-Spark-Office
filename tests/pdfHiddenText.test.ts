import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { JSONContent } from '@tiptap/react';
import { createFace, textSegments, type ConversionFace, type LoadedFace } from '../src/lib/officeConversionFonts';
import { PAGE_HEIGHT, PAGE_MARGIN, layoutConversionPages } from '../src/lib/officeConversionLayout';
import { createConversionPdf } from '../src/lib/officeConversionPdf';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

test('two-word phrases can be searched across right-to-left, numeric and drawn text', async () => {
  const bytes = await readFile(new URL('../node_modules/dejavu-fonts-ttf/ttf/DejaVuSansCondensed.ttf', import.meta.url));
  const faces = new Map<ConversionFace, LoadedFace>([['sans', createFace(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer)]]);
  const plain = ['مرحبا 123 العالم (45) ABC', 'Việt שלום עולם 12', 'ไทยน้ำ हिन्दी 中文'].map((text): JSONContent => ({ type: 'paragraph', content: [{ type: 'text', text }] }));
  const styled: JSONContent = { type: 'paragraph', content: [{ type: 'text', text: 'end ' }, { type: 'text', text: 'בוקר', marks: [{ type: 'bold' }] }, { type: 'text', text: ' טוב' }] };
  const measure = (text: string, style: { size: number }) => [...text].filter((character) => !/\p{M}/u.test(character)).length * style.size * 0.6;
  const pdf = await createConversionPdf('search', faces, { measure, image: async () => { throw new Error('unexpected'); }, glyphs: async (_text, style) => ({ bytes: PNG.buffer.slice(PNG.byteOffset, PNG.byteOffset + PNG.byteLength), ascent: style.size, height: style.size * 1.4, pad: 2 }) });
  const context = { measure: (text: string, style: Parameters<typeof textSegments>[1]) => textSegments(text, style, faces, measure).reduce((sum, part) => sum + part.width, 0), imageSize: () => ({ width: 1, height: 1 }), pageHeight: PAGE_HEIGHT - PAGE_MARGIN * 2 };
  for (const ops of layoutConversionPages({ type: 'doc', content: [...plain, styled] }, context)) await pdf.addPage(ops);
  const doc = await getDocument({ data: new Uint8Array(await (await pdf.save()).arrayBuffer()) }).promise;
  try {
    const page = await doc.getPage(1);
    const { items } = await page.getTextContent();
    const { fnArray, argsArray } = await page.getOperatorList();
    const glyphs = fnArray.flatMap((operation, index) => operation === OPS.showText ? (argsArray[index][0] as ({ unicode?: string } | number)[]).map((glyph) => typeof glyph === 'object' ? glyph?.unicode ?? '' : '') : []).join('');
    const text = items.map((item) => 'str' in item ? item.str + (item.hasEOL ? '\n' : '') : '').join('');
    assert.match(glyphs.normalize('NFC'), /ไทยน้ำ हिन्दी 中文/u);
    for (const phrase of ['مرحبا 123', '123 العالم', 'العالم (45)', '(45) ABC', 'Việt שלום', 'שלום עולם', 'עולם 12', 'ไทยน้ำ हिन्दी', 'हिन्दी 中文', 'end בוקר', 'בוקר טוב']) {
      const pattern = phrase.normalize('NFC').replace(/[()]/g, '\\$&').replace(/ /g, '[ ]+').replace(/\p{L}/gu, '$&\\p{M}*');
      assert.match(text.normalize('NFC'), new RegExp(pattern, 'u'), phrase);
    }
  } finally { await doc.loadingTask.destroy(); }
});
