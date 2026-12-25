import type { ConversionOptions } from './conversionTypes';
import { paintPicture, readsInBrowser, type PictureData, type PictureLook, type PicturePainter } from './conversionPictures';

const PAGE_WIDTH_CM = 20;
const SHOWN_PIXELS = 1_600;
const MAX_PIXELS = 6_000;
const FRAME_SHARE = 0.02;
const BASE64_CHUNK = 0x8000;

const base64 = (bytes: Uint8Array) => {
  let binary = '';
  for (let offset = 0; offset < bytes.length; offset += BASE64_CHUNK) binary += String.fromCharCode(...bytes.subarray(offset, offset + BASE64_CHUNK));
  return btoa(binary);
};

function picturePage(bytes: Uint8Array, aspect: number): File {
  const size = `svg:width="${PAGE_WIDTH_CM}cm" svg:height="${(PAGE_WIDTH_CM * aspect).toFixed(3)}cm"`;
  const spaces = ['office', 'style', 'draw', 'presentation'].map((name) => `xmlns:${name}="urn:oasis:names:tc:opendocument:xmlns:${name === 'draw' ? 'drawing' : name}:1.0"`).join(' ');
  return new File([`<?xml version="1.0" encoding="UTF-8"?><office:document ${spaces} xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" office:version="1.3" office:mimetype="application/vnd.oasis.opendocument.presentation"><office:styles/><office:automatic-styles><style:page-layout style:name="P"><style:page-layout-properties fo:margin="0cm" fo:page-width="${PAGE_WIDTH_CM}cm" fo:page-height="${(PAGE_WIDTH_CM * aspect).toFixed(3)}cm"/></style:page-layout></office:automatic-styles><office:master-styles><style:master-page style:name="M" style:page-layout-name="P"/></office:master-styles><office:body><office:presentation><draw:page draw:name="1" draw:master-page-name="M"><draw:frame ${size} svg:x="0cm" svg:y="0cm"><draw:image><office:binary-data>${base64(bytes)}</office:binary-data></draw:image></draw:frame></draw:page></office:presentation></office:body></office:document>`], 'anh.fodp');
}

async function firstPagePicture(pdf: Blob, longSide: number): Promise<PictureData> {
  const { openPdfDocument } = await import('../editors/pdf/pdfRender');
  const { opened, close } = openPdfDocument(`data:application/pdf;base64,${base64(new Uint8Array(await pdf.arrayBuffer()))}`);
  try {
    const page = await (await opened).doc.getPage(1);
    const natural = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: longSide / Math.max(natural.width, natural.height) });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(viewport.width);
    canvas.height = Math.round(viewport.height);
    await page.render({ canvas, viewport, background: 'rgba(0,0,0,0)' }).promise;
    const [frameX, frameY] = [Math.ceil(canvas.width * FRAME_SHARE), Math.ceil(canvas.height * FRAME_SHARE)];
    const pixels = canvas.getContext('2d')!.getImageData(frameX, frameY, Math.max(1, canvas.width - 2 * frameX), Math.max(1, canvas.height - 2 * frameY)).data;
    if (!pixels.some((value, index) => index % 4 !== 3 && value < 255 && pixels[index | 3] > 0)) throw new Error('The picture could not be drawn.');
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('The picture could not be encoded.');
    return { bytes: new Uint8Array(await blob.arrayBuffer()), mime: 'image/png' };
  } finally { await close(); }
}

async function rasterPicture({ bytes }: PictureData, look: PictureLook, options: ConversionOptions): Promise<PictureData> {
  if (!options.layoutSession) throw new Error('The conversion engine is unavailable.');
  const [shownWidth, shownHeight] = [1 - look.left - look.right, 1 - look.top - look.bottom];
  if (shownWidth <= 0 || shownHeight <= 0 || !look.aspect) throw new Error('The picture frame has no size.');
  const pdf = await options.layoutSession.render(picturePage(bytes, look.aspect * shownWidth / shownHeight), { signal: options.signal, onProgress: options.onProgress });
  return firstPagePicture(pdf, Math.min(MAX_PIXELS, SHOWN_PIXELS / Math.min(shownWidth, shownHeight)));
}

export const picturePainter = (options: ConversionOptions): PicturePainter => async (picture, look) => paintPicture(readsInBrowser(picture.mime) ? picture : await rasterPicture(picture, look, options), look);
