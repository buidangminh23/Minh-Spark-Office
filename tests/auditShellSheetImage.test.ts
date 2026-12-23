import assert from 'node:assert/strict';
import test from 'node:test';
import JSZip from 'jszip';
import { buildImageWorkbookBlob, fitImageSize } from '../src/lib/sheetFromImage.ts';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

test('image workbook really embeds the picture on the first sheet', async () => {
  const blob = await buildImageWorkbookBlob(PNG, 300, 200, 'Anh: test/1');
  const zip = await JSZip.loadAsync(await blob.arrayBuffer());
  assert.equal(zip.file(/^xl\/media\//).length, 1);
  assert.equal(zip.file(/^xl\/drawings\/drawing\d+\.xml$/).length, 1);
  const sheet = await zip.file('xl/workbook.xml')!.async('string');
  assert.ok(sheet.includes('Anh  test 1'));
});

test('large pictures are scaled down to the edge limit and keep their ratio', () => {
  assert.deepEqual(fitImageSize(3200, 1600), { width: 1600, height: 800 });
  assert.deepEqual(fitImageSize(100, 50), { width: 100, height: 50 });
  assert.deepEqual(fitImageSize(0, 0), { width: 1, height: 1 });
});
