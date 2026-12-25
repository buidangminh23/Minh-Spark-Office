import type { PDFFont, PDFImage, PDFPage } from 'pdf-lib';
import { checkOutputBytes } from './conversionLimits';
import { currentAuthorName } from './currentAuthor';
import { textSegments, type ConversionFace, type LoadedFace } from './officeConversionFonts';
import { PAGE_HEIGHT, PAGE_WIDTH, type ImageOp, type LayoutOp, type RectOp, type TextOp, type TextStyle } from './officeConversionLayout';
import { hiddenTextWriter } from './pdfHiddenText';
import { pdfUri, savedPdf, sealPdfPage } from './pdfLibPages';

const PT = 0.75;

export type PdfPictures = {
  image: (src: string) => Promise<{ bytes: ArrayBuffer | Uint8Array; type: 'png' | 'jpg' }>;
  glyphs: (text: string, style: TextStyle, width: number) => Promise<{ bytes: ArrayBuffer; ascent: number; height: number; pad: number }>;
  measure: (text: string, style: TextStyle) => number;
};

export function colorChannels(value: string): [number, number, number] {
  const hex = /^#([\da-f]{6})/i.exec(value)?.[1];
  if (hex) return [0, 2, 4].map((index) => parseInt(hex.slice(index, index + 2), 16) / 255) as [number, number, number];
  const short = /^#([\da-f]{3})$/i.exec(value)?.[1];
  if (short) return [...short].map((digit) => parseInt(digit + digit, 16) / 255) as [number, number, number];
  const parts = value.match(/[\d.]+%?/g)?.slice(0, 3).map((part) => part.endsWith('%') ? parseFloat(part) / 100 : Number(part) / 255);
  return parts?.length === 3 ? parts.map((part) => Math.min(1, Math.max(0, part))) as [number, number, number] : [0, 0, 0];
}

export async function createConversionPdf(title: string, faces: Map<ConversionFace, LoadedFace>, pictures: PdfPictures) {
  const lib = await import('pdf-lib');
  const fontkit = (await import('@pdf-lib/fontkit')).default;
  const pdf = await lib.PDFDocument.create();
  pdf.registerFontkit(fontkit);
  pdf.setTitle(title);
  pdf.setAuthor(currentAuthorName());
  pdf.setCreator('23 Docs');
  pdf.setProducer('23 Docs');
  pdf.setLanguage('vi');
  const fonts = new Map<ConversionFace, Promise<PDFFont>>();
  const images = new Map<string, Promise<PDFImage>>();
  const hidden = hiddenTextWriter(lib, pdf);
  let drawnGlyphs = false;
  let pageFont: PDFFont | undefined;
  let bytes = 0;
  const fontFor = (name: ConversionFace) => {
    let font = fonts.get(name);
    if (!font) fonts.set(name, font = pdf.embedFont(faces.get(name)!.bytes, { subset: true, features: { liga: false, clig: false, dlig: false } }));
    return font;
  };
  const cached = (key: string, create: () => Promise<PDFImage>) => {
    let image = images.get(key);
    if (!image) images.set(key, image = create());
    return image;
  };
  const color = (value: string) => lib.rgb(...colorChannels(value));
  const drawRect = (page: PDFPage, op: RectOp) => page.drawRectangle({
    x: op.x * PT, y: (PAGE_HEIGHT - op.y - op.height) * PT, width: op.width * PT, height: op.height * PT,
    ...(op.fill ? { color: color(op.fill) } : {}), ...(op.stroke ? { borderColor: color(op.stroke), borderWidth: 0.75 * PT } : {}),
  });
  const drawImage = async (page: PDFPage, op: ImageOp) => {
    const image = await cached(op.src, async () => {
      const { bytes, type } = await pictures.image(op.src);
      const embedded = await (type === 'jpg' ? pdf.embedJpg(bytes) : pdf.embedPng(bytes));
      await embedded.embed();
      return embedded;
    });
    page.drawImage(image, { x: op.x * PT, y: (PAGE_HEIGHT - op.y - op.height) * PT, width: op.width * PT, height: op.height * PT });
  };
  const drawText = async (page: PDFPage, op: TextOp) => {
    const { style } = op;
    const baseline = (PAGE_HEIGHT - op.y) * PT;
    if (style.highlight) drawRect(page, { kind: 'rect', x: op.x, y: op.y - style.size * 0.95, width: op.width, height: style.size * 1.25, fill: style.highlight });
    let x = op.x;
    for (const segment of textSegments(op.text, style, faces, pictures.measure)) {
      if (segment.face && segment.width > 0) {
        const font = await fontFor(segment.face);
        if (font !== pageFont) { page.setFont(font); pageFont = font; }
        page.drawText(segment.text, { x: x * PT, y: baseline, size: style.size * PT, color: color(style.color) });
      }
      else if (!segment.face && segment.text.trim() && segment.width > 0) {
        drawnGlyphs = true;
        const { bytes, ascent, height, pad } = await pictures.glyphs(segment.text, style, segment.width);
        const image = await cached(JSON.stringify([segment.text, style]), async () => {
          const embedded = await pdf.embedPng(bytes);
          await embedded.embed();
          return embedded;
        });
        page.drawImage(image, { x: (x - pad) * PT, y: (PAGE_HEIGHT - op.y + ascent - height) * PT, width: (segment.width + pad * 2) * PT, height: height * PT });
        hidden.write(page, segment.text, x * PT, baseline, style.size * PT, segment.width * PT, style.rtl);
      }
      x += segment.width;
    }
    const line = (y: number) => page.drawLine({ start: { x: op.x * PT, y }, end: { x: (op.x + op.width) * PT, y }, thickness: Math.max(0.5, style.size * 0.05) * PT, color: color(style.color) });
    if (style.underline) line(baseline - style.size * 0.12 * PT);
    if (style.strike) line(baseline + style.size * 0.28 * PT);
    if (style.href && !style.href.startsWith('#')) page.node.addAnnot(pdf.context.register(pdf.context.obj({
      Type: 'Annot', Subtype: 'Link', Border: [0, 0, 0],
      Rect: [op.x * PT, baseline - style.size * 0.25 * PT, (op.x + op.width) * PT, baseline + style.size * 0.95 * PT],
      A: { Type: 'Action', S: 'URI', URI: pdfUri(lib, style.href) },
    })));
  };
  return {
    async addPage(ops: LayoutOp[]) {
      const page = pdf.addPage([PAGE_WIDTH * PT, PAGE_HEIGHT * PT]);
      pageFont = undefined;
      for (const op of ops) {
        if (op.kind === 'rect') drawRect(page, op);
        else if (op.kind === 'image') await drawImage(page, op);
        else await drawText(page, op);
      }
      bytes += await sealPdfPage(pdf, page);
      checkOutputBytes(bytes);
    },
    hasDrawnGlyphs: () => drawnGlyphs,
    save: async () => { hidden.finish(); return new Blob([(await savedPdf(pdf)) as BlobPart], { type: 'application/pdf' }); },
  };
}
