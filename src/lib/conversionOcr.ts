import type { Page, Worker as OcrWorker } from 'tesseract.js';
import { checkConversionAbort, type ConversionOptions } from './conversionTypes';
import { flattenBackground, mapBoxToSource, rgbaToGray, rotateGray, uprightAngle, type GrayImage, type PageGeometry } from './ocr/pagePrep';
import { recognizeWithVietOcr, releaseVietOcr } from './ocr/vietOcrClient';

export type OcrBox = { x0: number; y0: number; x1: number; y1: number };
export type OcrWord = { text: string; bbox: OcrBox; confidence: number };
export type OcrLine = OcrWord & { words: OcrWord[] };
export type OcrEngine = 'vietocr' | 'tesseract';
export type OcrPage = { text: string; width: number; height: number; confidence: number; lines: OcrLine[]; words: OcrWord[]; engine?: OcrEngine; angle?: number; image?: GrayImage; fallbackReason?: string };

const MAX_OCR_PIXELS = 25_000_000;
const IDLE_TIMEOUT = 30_000;
const MIN_PAGE_CONFIDENCE = 70;
const ACCENT_CHECK_CONFIDENCE = 93;
const MAX_ACCENT_CHECK_LINES = 12;
let activeWorker: OcrWorker | null = null;
let startingWorker: Promise<OcrWorker> | null = null;
let queue: Promise<unknown> = Promise.resolve();
let generation = 0;
let progress: ConversionOptions['onProgress'];
let idleTimer: ReturnType<typeof setTimeout> | undefined;

const abortError = () => new DOMException('Đã hủy nhận dạng văn bản.', 'AbortError');

export function normalizeOcrPage(data: Pick<Page, 'text' | 'confidence' | 'blocks'>, width: number, height: number): OcrPage {
  const lines = (data.blocks ?? []).flatMap((block) => block.paragraphs.flatMap((paragraph) => paragraph.lines))
    .filter((line) => line.text.trim())
    .map((line) => ({
      text: line.text.trim(), bbox: { ...line.bbox }, confidence: line.confidence,
      words: line.words.filter((word) => word.text.trim()).map((word) => ({ text: word.text, bbox: { ...word.bbox }, confidence: word.confidence })),
    }));
  return { text: data.text.trim(), width, height, confidence: data.confidence, lines, words: lines.flatMap((line) => line.words) };
}

export async function releaseConversionOcr(): Promise<void> {
  generation += 1;
  releaseVietOcr();
  clearTimeout(idleTimer);
  idleTimer = undefined;
  progress = undefined;
  const worker = activeWorker;
  activeWorker = null;
  startingWorker = null;
  if (worker) await worker.terminate();
}

function abortable<T>(promise: Promise<T>, signal?: AbortSignal, onAbort?: () => void): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) { onAbort?.(); void promise.catch(() => {}); return Promise.reject(signal.reason ?? abortError()); }
  return new Promise<T>((resolve, reject) => {
    const cancel = () => { onAbort?.(); reject(signal.reason ?? abortError()); };
    signal.addEventListener('abort', cancel, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel));
  });
}

async function getWorker(): Promise<OcrWorker> {
  clearTimeout(idleTimer);
  if (activeWorker) return activeWorker;
  if (!startingWorker) {
    const startGeneration = generation;
    startingWorker = (async () => {
      const { createWorker, OEM, PSM } = await import('tesseract.js');
      const base = new URL('/ocr/', window.location.href).href;
      const worker = await createWorker(['vie', 'eng'], OEM.LSTM_ONLY, {
        workerPath: `${base}worker.min.js`, corePath: base, langPath: base.replace(/\/$/, ''),
        gzip: false, workerBlobURL: false, cacheMethod: 'none',
        logger: (message) => {
          const label = message.status === 'recognizing text' ? 'Đang nhận dạng chữ Việt và Anh' : 'Đang chuẩn bị OCR';
          progress?.(`${label} (${Math.round(message.progress * 100)}%)`);
        },
        errorHandler: () => {},
      });
      if (generation !== startGeneration) { await worker.terminate(); throw abortError(); }
      try {
        await worker.setParameters({ tessedit_pageseg_mode: PSM.AUTO, preserve_interword_spaces: '1', user_defined_dpi: '300' });
        if (generation !== startGeneration) throw abortError();
        activeWorker = worker;
        return worker;
      } catch (error) {
        await worker.terminate();
        throw error;
      }
    })().finally(() => { if (generation === startGeneration) startingWorker = null; });
  }
  return startingWorker;
}

async function prepareImage(source: string | Blob, options: ConversionOptions): Promise<HTMLCanvasElement> {
  if (typeof source === 'string' && !/^(data:image\/|blob:)/i.test(source)) throw new Error('OCR chỉ nhận ảnh đã mở trên thiết bị.');
  if (source instanceof Blob && source.size > 50 * 1024 * 1024) throw new Error('Ảnh OCR vượt 50 MB. Hãy giảm kích thước ảnh trước.');
  const url = typeof source === 'string' ? source : URL.createObjectURL(source);
  const image = new Image();
  image.src = url;
  try {
    await abortable(image.decode(), options.signal, () => { image.src = ''; });
    checkConversionAbort(options);
    const width = image.naturalWidth;
    const height = image.naturalHeight;
    if (!width || !height || width * height > MAX_OCR_PIXELS || Math.max(width, height) > 12_000) {
      throw new Error('Ảnh OCR quá lớn hoặc không hợp lệ. Giới hạn 25 triệu điểm ảnh và 12.000 px mỗi cạnh.');
    }
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('Không khởi tạo được ảnh để nhận dạng chữ.');
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, width, height);
    context.drawImage(image, 0, 0);
    return canvas;
  } finally {
    image.src = '';
    if (typeof source !== 'string') URL.revokeObjectURL(url);
  }
}

export function mapOcrPageToSource(page: OcrPage, geometry: PageGeometry): OcrPage {
  const word = (item: OcrWord): OcrWord => ({ ...item, bbox: mapBoxToSource(item.bbox, geometry) });
  const lines = page.lines.map((line) => ({ ...word(line), words: line.words.map(word) }));
  return { ...page, width: geometry.sourceWidth, height: geometry.sourceHeight, angle: geometry.angle, lines, words: lines.flatMap((line) => line.words) };
}

function grayCanvas(image: GrayImage): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Không khởi tạo được ảnh để nhận dạng chữ.');
  const pixels = context.createImageData(image.width, image.height);
  for (let index = 0, offset = 0; index < image.data.length; index++, offset += 4) {
    pixels.data[offset] = pixels.data[offset + 1] = pixels.data[offset + 2] = image.data[index];
    pixels.data[offset + 3] = 255;
  }
  context.putImageData(pixels, 0, 0);
  return canvas;
}

async function tesseractPass(worker: OcrWorker, cleaned: GrayImage, angle: number, options: ConversionOptions): Promise<OcrPage> {
  const { image, geometry } = rotateGray(cleaned, angle);
  const canvas = grayCanvas(image);
  try {
    const result = await abortable(worker.recognize(canvas, {}, { text: true, blocks: true }), options.signal, () => { void releaseConversionOcr(); });
    checkConversionAbort(options);
    return { ...mapOcrPageToSource(normalizeOcrPage(result.data, image.width, image.height), geometry), engine: 'tesseract' };
  } finally {
    canvas.width = canvas.height = 0;
  }
}

async function recognizeWithTesseract(gray: GrayImage, options: ConversionOptions): Promise<OcrPage> {
  const cleaned = flattenBackground(gray);
  const angle = uprightAngle(cleaned);
  const worker = await abortable(getWorker(), options.signal, () => { void releaseConversionOcr(); });
  checkConversionAbort(options);
  const first = await tesseractPass(worker, cleaned, angle, options);
  const sideways = Math.abs(((angle % 180) + 180) % 180 - 90) < 30;
  if (!sideways && first.confidence >= 60) return first;
  const flipped = await tesseractPass(worker, cleaned, angle + 180, options);
  return flipped.confidence > first.confidence ? flipped : first;
}

function shouldUseVietOcr(): boolean {
  return typeof window !== 'undefined' && typeof Worker !== 'undefined';
}

async function recognizeWithVietOcrPage(gray: GrayImage, options: ConversionOptions): Promise<OcrPage> {
  const page = await recognizeWithVietOcr({ width: gray.width, height: gray.height, data: gray.data.slice() }, { signal: options.signal, onProgress: options.onProgress });
  const lines = page.lines.map((line) => ({ text: line.text, bbox: line.bbox, confidence: line.confidence, words: [] }));
  return { text: lines.map((line) => line.text).join('\n'), width: page.width, height: page.height, confidence: page.confidence, lines, words: [], engine: 'vietocr', angle: page.angle };
}

const readableCharacters = (page: OcrPage) => page.lines.reduce((count, line) => count + line.text.replace(/[^\p{L}\p{N}]/gu, '').length, 0);
const hasAccents = (text: string) => /[\p{M}Đđ]/u.test(text.normalize('NFD'));
const baseText = (text: string) => text.normalize('NFD').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');

function reconcileAccents(first: OcrPage, second: OcrPage): OcrPage {
  const lines = first.lines.map((line) => {
    if (line.words.length || !hasAccents(line.text)) return line;
    const { x0, y0, x1, y1 } = line.bbox;
    const key = baseText(line.text);
    const match = second.lines.find(({ bbox, confidence, text }) =>
      confidence > line.confidence && confidence >= MIN_PAGE_CONFIDENCE
      && Math.min(x1, bbox.x1) - Math.max(x0, bbox.x0) >= (x1 - x0) / 2
      && Math.min(y1, bbox.y1) - Math.max(y0, bbox.y0) >= (y1 - y0) / 2
      && baseText(text) === key);
    if (!match) return line;
    const letters = match.text.normalize('NFC').match(/\p{L}/gu) ?? [];
    let index = 0;
    const text = line.text.normalize('NFC').replace(/\p{L}/gu, (letter) => {
      const replacement = letters[index++];
      if (!replacement || replacement.normalize('NFD').length < letter.normalize('NFD').length) return letter;
      return letter === letter.toUpperCase() ? replacement.toUpperCase() : replacement.toLowerCase();
    });
    return text === line.text ? line : { ...line, text };
  });
  return lines.some((line, i) => line !== first.lines[i]) ? { ...first, lines, text: lines.map((line) => line.text).join('\n') } : first;
}

export async function recognizeWithFallback(primary: () => Promise<OcrPage>, fallback: () => Promise<OcrPage>, options: ConversionOptions = {}): Promise<OcrPage> {
  checkConversionAbort(options);
  let first: OcrPage;
  try {
    first = await primary();
  } catch (error) {
    checkConversionAbort(options);
    if (error instanceof Error && error.name === 'AbortError') throw error;
    const fallbackReason = error instanceof Error ? error.message : String(error);
    const page = await fallback();
    checkConversionAbort(options);
    return { ...page, fallbackReason };
  }
  checkConversionAbort(options);
  const characters = readableCharacters(first);
  const sparse = characters <= 4 && Math.max(first.width, first.height) >= 1000;
  const checkAccents = first.lines.length <= MAX_ACCENT_CHECK_LINES
    && first.lines.some((line) => line.confidence < ACCENT_CHECK_CONFIDENCE && hasAccents(line.text));
  if (characters && !sparse && !checkAccents && first.confidence >= MIN_PAGE_CONFIDENCE) return first;
  try {
    const second = await fallback();
    checkConversionAbort(options);
    const recovered = readableCharacters(second);
    if (!characters) return recovered ? second : first;
    if (sparse && recovered >= characters + 4 && second.confidence >= MIN_PAGE_CONFIDENCE) return second;
    if (first.confidence >= MIN_PAGE_CONFIDENCE) return reconcileAccents(first, second);
    return recovered >= characters / 2 && second.confidence > first.confidence ? second : first;
  } catch (error) {
    checkConversionAbort(options);
    if (!characters || (error instanceof Error && error.name === 'AbortError')) throw error;
    return first;
  }
}

export function recognizeImage(source: string | Blob, options: ConversionOptions & { keepImage?: boolean } = {}): Promise<OcrPage> {
  if (options.signal?.aborted) return Promise.reject(options.signal.reason ?? abortError());
  const task = queue.catch(() => {}).then(async () => {
    checkConversionAbort(options);
    clearTimeout(idleTimer);
    progress = options.onProgress;
    let canvas: HTMLCanvasElement | undefined;
    try {
      canvas = await prepareImage(source, options);
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Không khởi tạo được ảnh để nhận dạng chữ.');
      const gray = rgbaToGray(context.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height);
      canvas.width = canvas.height = 0;
      const fallback = () => recognizeWithTesseract(gray, options);
      const page = shouldUseVietOcr() ? await recognizeWithFallback(() => recognizeWithVietOcrPage(gray, options), fallback, options) : await fallback();
      return options.keepImage ? { ...page, image: gray } : page;
    } catch (error) {
      await releaseConversionOcr();
      if (options.signal?.aborted) throw options.signal.reason ?? abortError();
      if (error instanceof Error && error.name === 'AbortError') throw error;
      throw new Error(`Không nhận dạng được chữ: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      if (canvas) { canvas.width = 0; canvas.height = 0; }
      progress = undefined;
      idleTimer = setTimeout(() => { void releaseConversionOcr(); }, IDLE_TIMEOUT);
    }
  });
  queue = task;
  return abortable(task, options.signal);
}
