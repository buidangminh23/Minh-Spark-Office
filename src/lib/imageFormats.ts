export { SUPPORTED_IMAGE_EXTENSIONS, IMAGE_EXTENSIONS_PATTERN, IMAGE_ACCEPT_STRING, isImageFile, formatFileSize } from './imageFormatNames';
import { readAsDataUrl } from './download';

export function getImageMimeType(fileName: string): string {
  const ext = fileName.split('.').pop()?.toLowerCase() ?? '';
  switch (ext) {
    case 'png':
      return 'image/png';
    case 'jpg':
    case 'jpeg':
    case 'jfif':
    case 'jpe':
      return 'image/jpeg';
    case 'webp':
      return 'image/webp';
    case 'gif':
      return 'image/gif';
    case 'svg':
    case 'svgz':
      return 'image/svg+xml';
    case 'bmp':
    case 'dib':
      return 'image/bmp';
    case 'ico':
      return 'image/x-icon';
    case 'avif':
      return 'image/avif';
    case 'tif':
    case 'tiff':
      return 'image/tiff';
    case 'heic':
    case 'heif':
      return 'image/heic';
    default:
      return 'image/png';
  }
}

export function formatResolution(width: number, height: number): string {
  const mp = ((width * height) / 1_000_000).toFixed(1);
  return `${width} × ${height} (${mp} MP)`;
}

export function formatAspectRatio(width: number, height: number): string {
  if (!width || !height) return '';
  const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));
  const divisor = gcd(Math.round(width), Math.round(height));
  const ratioW = Math.round(width / divisor);
  const ratioH = Math.round(height / divisor);
  if (ratioW <= 32 && ratioH <= 32) {
    return `${ratioW}:${ratioH}`;
  }
  const decimal = width / height;
  if (Math.abs(decimal - 16 / 9) < 0.05) return '16:9';
  if (Math.abs(decimal - 4 / 3) < 0.05) return '4:3';
  if (Math.abs(decimal - 3 / 2) < 0.05) return '3:2';
  if (Math.abs(decimal - 1) < 0.05) return '1:1';
  if (Math.abs(decimal - 9 / 16) < 0.05) return '9:16';
  return `${decimal.toFixed(2)}:1`;
}

export async function readImageFile(input: File | { name: string; bytes: Uint8Array }) {
  const file = input instanceof File ? input : new File([input.bytes as BlobPart], input.name);
  if (!file.size) throw new Error('Tệp ảnh trống.');
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  const isSvg = ext === 'svg' || ext === 'svgz';
  const size = file.size;
  if (['heic', 'heif', 'tif', 'tiff'].includes(ext)) {
    const { imageCanvases } = await import('./mediaConversionImage');
    for await (const canvas of imageCanvases(file, {}, false, [])) {
      try {
        const dataUrl = canvas.toDataURL('image/png');
        if (!dataUrl.startsWith('data:image/png;')) throw new Error('Không thể tạo ảnh xem trước.');
        return { dataUrl, mimeType: 'image/png', width: canvas.width, height: canvas.height, size, isSvg };
      } finally { canvas.width = canvas.height = 0; }
    }
    throw new Error('Không đọc được trang ảnh.');
  }
  let blob = ext === 'svgz' ? await (await import('./mediaConversionImage')).svgzImage(file, {})
    : ext === 'dib' ? (await import('./mediaConversionRaster')).dibAsBitmap(await file.arrayBuffer())
    : file.slice(0, size, getImageMimeType(file.name));
  let dataUrl = await readAsDataUrl(blob);
  const image = new Image();
  image.src = dataUrl;
  await image.decode().catch(() => { throw new Error('Không đọc được ảnh. Hãy kiểm tra định dạng và dữ liệu tệp.'); });
  let { naturalWidth: width, naturalHeight: height } = image;
  if (isSvg) {
    const { svgPixelSize, svgWithPixelSize } = await import('./mediaConversionImage');
    const { fittedImageSize } = await import('./mediaConversionRaster');
    const size = svgPixelSize(await blob.text(), width, height);
    if (size.width !== width || size.height !== height) {
      ({ width, height } = fittedImageSize(size.width, size.height));
      blob = new Blob([svgWithPixelSize(new Uint8Array(await blob.arrayBuffer()), width, height)], { type: blob.type });
      dataUrl = await readAsDataUrl(blob);
    }
  }
  if (!width || !height) throw new Error('Kích thước ảnh không hợp lệ.');
  return { dataUrl, mimeType: blob.type, width, height, size, isSvg };
}

export async function exportImageAsPdf(
  dataUrl: string,
  fileName: string
): Promise<Blob> {
  const { PDFDocument } = await import('pdf-lib');
  const pdfDoc = await PDFDocument.create();
  let imageBytes: Uint8Array;

  if (dataUrl.startsWith('data:image/png')) {
    const base64 = dataUrl.split(',')[1];
    imageBytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const embedded = await pdfDoc.embedPng(imageBytes);
    const page = pdfDoc.addPage([embedded.width, embedded.height]);
    page.drawImage(embedded, {
      x: 0,
      y: 0,
      width: embedded.width,
      height: embedded.height,
    });
  } else {
    const img = new Image();
    img.src = dataUrl;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth || 800;
    canvas.height = img.naturalHeight || 600;
    const ctx = canvas.getContext('2d');
    if (ctx) ctx.drawImage(img, 0, 0);
    const pngUrl = canvas.toDataURL('image/png');
    const base64 = pngUrl.split(',')[1];
    imageBytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const embedded = await pdfDoc.embedPng(imageBytes);
    const page = pdfDoc.addPage([embedded.width, embedded.height]);
    page.drawImage(embedded, {
      x: 0,
      y: 0,
      width: embedded.width,
      height: embedded.height,
    });
  }

  pdfDoc.setTitle(fileName);
  pdfDoc.setAuthor('Office 23');
  const pdfBytes = await pdfDoc.save();
  return new Blob([pdfBytes as unknown as BlobPart], { type: 'application/pdf' });
}
