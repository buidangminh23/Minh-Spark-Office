import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildMediaTextResult, type MediaPage, type MediaTextLine } from '../src/lib/mediaConversion';
import { applyScannedRules, scannedRules, splitAtInk, uprightFrame } from '../src/lib/mediaConversionScanRules';
import { rotateGray, type GrayImage } from '../src/lib/ocr/pagePrep';

const blank = (width: number, height: number): GrayImage => ({ width, height, data: new Uint8ClampedArray(width * height).fill(250) });
function fill(image: GrayImage, x: number, y: number, width: number, height: number, value = 30) {
  for (let row = y; row < y + height; row += 1) image.data.fill(value, row * image.width + x, row * image.width + x + width);
}
function letters(image: GrayImage, text: string, x: number, y: number, height = 20): number {
  let at = x;
  for (const character of text) {
    if (character !== ' ') { fill(image, at, y, 3, height); fill(image, at, y + 8, 8, 3); }
    at += character === ' ' ? 6 : 12;
  }
  return at - 4;
}

const COLUMNS = [40, 100, 330, 420, 560];
const CELLS = [['STT', 'Tên vật tư', 'ĐVT', 'Số lượng'], ['1', 'Cáp đồng', 'm', '250'], ['2', 'Ống nhựa xoắn HDPE2', 'm', '300']];

function scannedTable(): { image: GrayImage; lines: MediaTextLine[] } {
  const image = blank(640, 420);
  const lines: MediaTextLine[] = [];
  for (let row = 0; row <= CELLS.length; row += 1) fill(image, 40, 100 + row * 46, 522, 2);
  for (const x of COLUMNS) fill(image, x, 100, 2, 46 * CELLS.length + 2);
  for (const [row, cells] of CELLS.entries()) {
    const y = 114 + row * 46;
    const ends = cells.map((text, column) => letters(image, text, COLUMNS[column] + 10, y));
    const box = (text: string, from: number, to: number): MediaTextLine => ({ text, x: from - 2, y: y - 3, width: to - from + 4, height: 26 });
    const start = row ? 0 : 1;
    if (!row) lines.push(box('STT Tên vật tư', COLUMNS[0] + 10, ends[1]));
    for (let column = row ? start : 2; column < cells.length; column += 1) lines.push(box(cells[column], COLUMNS[column] + 10, ends[column]));
  }
  return { image, lines };
}

async function exported(page: MediaPage): Promise<string> {
  const { files } = await buildMediaTextResult([page], 'txt', 't');
  return (await files[0].blob.text()).replace(/^\ufeff/, '').replace(/^--- Trang 1 ---\n/, '').trim();
}

test('ruled lines in a scanned picture separate the cells at every rotation', async () => {
  for (const angle of [0, 90, 180, 270, 2, 356.5]) {
    const { image, lines } = scannedTable();
    const turned = rotateGray(image, 360 - angle).image;
    const { sourceLine } = uprightFrame(turned.width / 2, turned.height / 2, angle);
    const upright = uprightFrame(turned.width, turned.height, angle);
    const shift = upright.toUpright(turned.width / 2, turned.height / 2);
    const placed = lines.map((line) => sourceLine({ ...line, x: (line.x + shift[0] - image.width / 2) / 2, y: (line.y + shift[1] - image.height / 2) / 2, width: line.width / 2, height: line.height / 2 }));
    const page: MediaPage = { width: turned.width / 2, height: turned.height / 2, lines: placed, ocrLines: placed, ocrAngle: angle };
    applyScannedRules(page, turned);
    assert.equal(await exported(page), CELLS.map((cells) => cells.join('\t')).join('\n'), String(angle));
  }
});

test('underlines, tall letters and pictures are not mistaken for a scanned table', () => {
  const image = blank(640, 700);
  const lines: MediaTextLine[] = [];
  for (let row = 0; row < 8; row += 1) {
    const end = letters(image, 'Il lI Tl Hl lI', 40, 43 + row * 30, 20);
    fill(image, 40, 64 + row * 30, 300, 2);
    lines.push({ text: 'Il lI Tl Hl lI', x: 38, y: 40 + row * 30, width: end - 36, height: 26 });
  }
  for (let x = 60; x < 560; x += 70) fill(image, x, 340, 45, 300, 90);
  fill(image, 40, 330, 540, 14, 60);
  fill(image, 40, 636, 540, 20, 60);
  assert.deepEqual(scannedRules(image, 0, 26), []);
  const page: MediaPage = { width: 640, height: 700, lines, ocrLines: lines, ocrAngle: 0 };
  applyScannedRules(page, image);
  assert.equal(page.ocrRules, undefined);
  assert.equal(page.lines, lines);
});

test('faint rules on an uneven, noisy scan are still found', () => {
  const { image } = scannedTable();
  let seed = 7;
  const noise = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 * 16 - 8; };
  for (let index = 0; index < image.data.length; index += 1) {
    const light = 0.6 + 0.4 * (index % image.width) / image.width;
    image.data[index] = (image.data[index] < 100 ? 130 : 245) * light + noise();
  }
  const rules = scannedRules(image, 0, 26);
  assert.deepEqual(rules.filter((rule) => rule.x0 === rule.x1).map((rule) => Math.round((rule.x0 - 1) / 5) * 5), COLUMNS);
  assert.equal(rules.filter((rule) => rule.y0 === rule.y1).length, 4);
});

test('a joined line is divided only at a plausible word break', () => {
  assert.deepEqual(splitAtInk('STT | Tên vật tư', [40, 120], 24), ['STT', 'Tên vật tư']);
  assert.deepEqual(splitAtInk('Số lượngĐơn giá', [90, 75], 24), ['Số lượng', 'Đơn giá']);
  assert.equal(splitAtInk('nguyên', [30, 30], 12), null);
});
