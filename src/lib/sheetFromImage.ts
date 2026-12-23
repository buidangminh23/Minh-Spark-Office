import { writeImageWorkbook } from './conversionImageWorkbook';

export const MAX_SHEET_IMAGE_EDGE = 1600;

export function fitImageSize(width: number, height: number, edge = MAX_SHEET_IMAGE_EDGE) {
  const w = Math.max(1, Math.round(width));
  const h = Math.max(1, Math.round(height));
  const scale = Math.min(1, edge / Math.max(w, h));
  return { width: Math.max(1, Math.round(w * scale)), height: Math.max(1, Math.round(h * scale)) };
}

export async function buildImageWorkbookBlob(pngDataUrl: string, width: number, height: number, sheetName: string): Promise<Blob> {
  const { default: ExcelJS } = await import('exceljs');
  const book = new ExcelJS.Workbook();
  const name = sheetName.replace(/[\\/?*[\]:]/g, ' ').trim().slice(0, 28) || 'Hình ảnh';
  const sheet = book.addWorksheet(name);
  const id = book.addImage({ extension: 'png', base64: pngDataUrl });
  const size = fitImageSize(width, height);
  sheet.addImage(id, { tl: { col: 0, row: 0 }, ext: size });
  return writeImageWorkbook(book);
}

export async function rasterizeToPng(dataUrl: string): Promise<{ url: string; width: number; height: number }> {
  const image = new Image();
  image.decoding = 'async';
  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error('Không đọc được hình ảnh.'));
    image.src = dataUrl;
  });
  const size = fitImageSize(image.naturalWidth || 480, image.naturalHeight || 320);
  const canvas = document.createElement('canvas');
  canvas.width = size.width;
  canvas.height = size.height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Không đọc được hình ảnh.');
  context.drawImage(image, 0, 0, size.width, size.height);
  return { url: canvas.toDataURL('image/png'), ...size };
}
