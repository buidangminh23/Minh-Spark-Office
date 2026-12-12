import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { createWorker, OEM, PSM } from 'tesseract.js';
import { normalizeOcrPage, recognizeImage, recognizeWithFallback, type OcrPage } from '../src/lib/conversionOcr.ts';

const asset = (name: string) => new URL(`../public/ocr/${name}`, import.meta.url);
const packageDir = (name: string) => dirname(createRequire(import.meta.url).resolve(`${name}/package.json`));

test('bundled English and Vietnamese OCR models match their pinned source hashes', () => {
  const models = {
    'eng.traineddata': '7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2',
    'vie.traineddata': '79df64caf7bcfb2a27df5042ecb6121e196eada34da774956995747636d5bfa1',
  };
  for (const [name, hash] of Object.entries(models)) assert.equal(createHash('sha256').update(readFileSync(asset(name))).digest('hex'), hash);
});

test('all three browser WASM capabilities have a bundled LSTM runtime', () => {
  for (const variant of ['', '-simd', '-relaxedsimd']) {
    const name = `tesseract-core${variant}-lstm.wasm.js`;
    const local = readFileSync(asset(name));
    assert.deepEqual(local, readFileSync(join(packageDir('tesseract.js-core'), name)));
  }
  assert.deepEqual(readFileSync(asset('worker.min.js')), readFileSync(join(packageDir('tesseract.js'), 'dist', 'worker.min.js')));
});

const scanResult = (text: string, confidence: number): OcrPage => ({
  width: 1400, height: 2000, text, confidence, words: [], engine: 'vietocr',
  lines: text ? [{ text, confidence, bbox: { x0: 175, y0: 24, x1: 410, y1: 48 }, words: [] }] : [],
});

test('OCR retries weak pages but preserves fuller Vietnamese text when fallback fails or loses content', async () => {
  const good = scanResult('Hóa đơn số 123456', 96);
  const weak = scanResult('Hóa đơn số 123456', 60);
  const fail = async () => { throw new Error('offline'); };
  let calls = 0;
  assert.equal(await recognizeWithFallback(async () => good, async () => { calls++; return weak; }), good);
  assert.equal(calls, 0);
  assert.equal(await recognizeWithFallback(async () => weak, async () => good), good);
  assert.equal(await recognizeWithFallback(async () => weak, async () => scanResult('1', 98)), weak);
  assert.equal(await recognizeWithFallback(async () => weak, fail), weak);
  assert.equal((await recognizeWithFallback(fail, async () => good)).fallbackReason, 'offline');
  await assert.rejects(recognizeWithFallback(async () => scanResult('', 0), fail), /offline/);
  const controller = new AbortController();
  await assert.rejects(recognizeWithFallback(async () => weak, async () => {
    controller.abort();
    return good;
  }, { signal: controller.signal }), { name: 'AbortError' });
});

test('Vietnamese accent checks require stronger evidence without changing letters or amounts', async () => {
  const first = scanResult('Địa chỉ: Đà Nắng. Tổng 1.250.000 đồng', 91);
  const corrected = scanResult('Địa chỉ: Đà Nẵng. Tổng 1.250.000 đồng', 94);
  const wrongAmount = scanResult('Địa chỉ: Đà Nẵng. Tổng 1.260.000 đồng', 96);
  assert.equal((await recognizeWithFallback(async () => first, async () => corrected)).text, corrected.text);
  assert.equal(await recognizeWithFallback(async () => first, async () => wrongAmount), first);
  assert.equal(await recognizeWithFallback(async () => first, async () => scanResult(corrected.text, 88)), first);
  const onlyPageNumber = scanResult('1', 99);
  assert.equal(await recognizeWithFallback(async () => onlyPageNumber, async () => corrected), corrected);
});

test('accent reconciliation preserves numbered scans, table cells, case, punctuation and stronger marks', async () => {
  const page = (rows: string[], confidence: number): OcrPage => ({
    ...scanResult(rows.join('\n'), confidence),
    lines: rows.map((text, index) => ({
      ...scanResult(text, confidence).lines[0],
      bbox: { x0: 120, y0: 100 + index * 80, x1: 520, y1: 160 + index * 80 },
    })),
  });
  const first = page(['HÓA ĐƠN BÁN HÀNG', 'Địa chỉ: Đà Nắng', 'Mã hàng', 'Thành tiền', '1.250.000', '2'], 91);
  const other = page(['HOA ĐƠN BAN HÀNG', 'ĐỊA CHỈ  ĐÀ NẴNG.', 'Mã hàng    Thành tiền', '1.260.000'], 96);
  const result = await recognizeWithFallback(async () => first, async () => other);
  assert.equal(result.text, 'HÓA ĐƠN BÁN HÀNG\nĐịa chỉ: Đà Nẵng\nMã hàng\nThành tiền\n1.250.000\n2');
  assert.deepEqual(result.lines.map((line) => line.bbox), first.lines.map((line) => line.bbox));
  other.lines[1].bbox = other.lines[2].bbox;
  assert.equal(await recognizeWithFallback(async () => first, async () => other), first);
});

test('empty VietOCR results retry with real offline OCR and preserve bilingual words and positions', { timeout: 30_000 }, async () => {
  const worker = await createWorker(['vie', 'eng'], OEM.LSTM_ONLY, {
    langPath: fileURLToPath(new URL('../public/ocr/', import.meta.url)), gzip: false, cacheMethod: 'none',
  });
  try {
    await worker.setParameters({ tessedit_pageseg_mode: PSM.AUTO, preserve_interword_spaces: '1', user_defined_dpi: '300' });
    const page = await recognizeWithFallback(async () => scanResult('', 0), async () => {
      const { data } = await worker.recognize(readFileSync(new URL('./fixtures/ocr-bilingual.png', import.meta.url)), {}, { text: true, blocks: true });
      return normalizeOcrPage(data, 1200, 280);
    });
    assert.match(page.text, /MINH SPARK OFFICE 12345/);
    assert.match(page.text, /Tiếng Việt/);
    assert.match(page.text, /Chuyển đổi tài liệu/);
    assert.ok(page.confidence > 70);
    assert.equal(page.lines.length, 2);
    assert.ok(page.lines[0].words.length >= 4);
    assert.ok(page.lines[0].bbox.y0 < page.lines[1].bbox.y0);
    assert.ok(page.lines.every((line) => line.bbox.x1 > line.bbox.x0 && line.bbox.y1 > line.bbox.y0));
  } finally {
    await worker.terminate();
  }
});

test('pre-aborted OCR never loads an image or starts a worker', async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(recognizeImage(new Blob(), { signal: controller.signal }), { name: 'AbortError' });
});
