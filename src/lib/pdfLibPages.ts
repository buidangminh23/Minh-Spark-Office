import type { PDFDocument, PDFPage, PDFRef, PDFString } from 'pdf-lib';
import { graphicsStateBalance, latin1 } from './mediaConversionPdfActualText';

export const ENCRYPTED_PDF_MESSAGE = 'Tệp PDF đang được mã hoá hoặc đặt mật khẩu nên chưa xử lý được.';

export const isEncryptedPdfError = (error: unknown) => error instanceof Error && /encrypt/i.test(`${error.name} ${error.message}`);

export async function openPdfForEditing(source: ArrayBuffer | Uint8Array): Promise<PDFDocument> {
  const { PDFDocument: Reader } = await import('pdf-lib');
  try {
    return await Reader.load(source, { updateMetadata: false });
  } catch (error) {
    throw new Error(isEncryptedPdfError(error) ? ENCRYPTED_PDF_MESSAGE : 'Không đọc được cấu trúc tệp PDF này.', { cause: error });
  }
}

export function pdfUri(lib: typeof import('pdf-lib'), href: string): PDFString {
  const address = encodeURI(href.replace(/\p{Cs}/gu, '\ufffd')).replace(/%25/g, '%');
  return lib.PDFString.of(address.replace(/[\\()]/g, (character) => `\\${character}`));
}

export function isolatePageContent(lib: typeof import('pdf-lib'), page: PDFPage) {
  const { context } = page.doc;
  const key = lib.PDFName.of('Contents');
  const contents = page.node.Contents();
  if (!(contents instanceof lib.PDFArray || contents instanceof lib.PDFRawStream)) return;
  const entries = contents instanceof lib.PDFArray ? contents.asArray() : [page.node.get(key)!];
  page.node.set(key, context.obj(entries));
  const streams = entries.map((entry) => context.lookup(entry)).filter((stream) => stream instanceof lib.PDFStream);
  if (!streams.every((stream) => stream instanceof lib.PDFRawStream)) return;
  let source: string;
  try {
    source = streams.map((stream) => latin1(lib.decodePDFRawStream(stream).decode())).join('\n');
  } catch { return; }
  const { extraRestores, openSaves } = graphicsStateBalance(source);
  const closing = '\nQ'.repeat(openSaves);
  if (extraRestores.length) {
    const bytes = Uint8Array.from(source + closing, (character) => character.charCodeAt(0));
    for (const index of extraRestores) bytes[index] = 32;
    page.node.set(key, context.obj([context.register(context.flateStream(bytes))]));
  } else if (openSaves) page.node.set(key, context.obj([...entries, context.register(context.stream(closing))]));
}

export async function savedPdf(pdf: PDFDocument, strict = true): Promise<Uint8Array> {
  const { PDFDocument: Reader } = await import('pdf-lib');
  const pages = pdf.getPageCount();
  const bytes = await pdf.save();
  const written = await Reader.load(bytes, { updateMetadata: false, throwOnInvalidObject: strict }).then((copy) => copy.getPageCount(), () => 0);
  if (written !== pages) throw new Error('Tệp PDF vừa tạo không mở lại được. Kết quả chưa được lưu, tệp gốc vẫn giữ nguyên.');
  return bytes;
}

export async function sealPdfPage(pdf: PDFDocument, page: PDFPage): Promise<number> {
  const { PDFArray, PDFContentStream, PDFRawStream, PDFRef: Ref } = await import('pdf-lib');
  const contents = page.node.Contents();
  if (!(contents instanceof PDFArray)) return 0;
  let bytes = 0;
  for (let index = 0; index < contents.size(); index += 1) {
    const ref = contents.get(index);
    const stream = pdf.context.lookup(ref);
    if (!(ref instanceof Ref) || !(stream instanceof PDFContentStream)) continue;
    const packed = stream.getContents();
    pdf.context.assign(ref, PDFRawStream.of(stream.dict, packed));
    bytes += packed.length;
  }
  Object.assign(page, { contentStream: undefined, contentStreamRef: undefined });
  return bytes;
}

async function opaquePixels(blob: Blob): Promise<{ width: number; height: number; rgb: Uint8Array<ArrayBuffer> } | null> {
  if (typeof OffscreenCanvas === 'undefined' || typeof createImageBitmap === 'undefined' || typeof CompressionStream === 'undefined') return null;
  const bitmap = await createImageBitmap(blob, { colorSpaceConversion: 'none' });
  const { width, height } = bitmap;
  const canvas = new OffscreenCanvas(width, height);
  try {
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) return null;
    context.drawImage(bitmap, 0, 0);
    const { data } = context.getImageData(0, 0, width, height);
    const rgb = new Uint8Array(width * height * 3);
    for (let from = 0, to = 0; from < data.length; from += 4, to += 3) {
      if (data[from + 3] !== 255) return null;
      rgb[to] = data[from];
      rgb[to + 1] = data[from + 1];
      rgb[to + 2] = data[from + 2];
    }
    return { width, height, rgb };
  } finally {
    bitmap.close();
    canvas.width = canvas.height = 0;
  }
}

export async function embedPageImage(pdf: PDFDocument, image: { blob: Blob; mime: string }): Promise<{ ref: PDFRef; bytes: number }> {
  if (image.mime === 'image/png') {
    const pixels = await opaquePixels(image.blob);
    if (pixels) {
      const { width, height, rgb } = pixels;
      const packed = new Uint8Array(await new Response(new Blob([rgb]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer());
      const ref = pdf.context.register(pdf.context.stream(packed, { Type: 'XObject', Subtype: 'Image', Width: width, Height: height, ColorSpace: 'DeviceRGB', BitsPerComponent: 8, Filter: 'FlateDecode' }));
      return { ref, bytes: packed.length };
    }
  }
  const { PDFRawStream } = await import('pdf-lib');
  const source = await image.blob.arrayBuffer();
  const embedded = image.mime === 'image/png' ? await pdf.embedPng(source) : await pdf.embedJpg(source);
  await embedded.embed();
  const stored = pdf.context.lookup(embedded.ref);
  return { ref: embedded.ref, bytes: stored instanceof PDFRawStream ? stored.contents.length : 0 };
}
