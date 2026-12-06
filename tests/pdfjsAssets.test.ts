import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { PDFJS_ASSET_FOLDERS, PDFJS_ASSET_PREFIX, PDFJS_ASSET_VERSION, pdfjsAssetOptions } from '../src/editors/pdf/pdfjsAssets';

const packageRoot = new URL('../node_modules/pdfjs-dist/', import.meta.url);
const fixture = new URL('./fixtures/ccitt-fax-scan.pdf', import.meta.url);

type DecodedImage = { width: number; height: number; data?: Uint8ClampedArray } | null;

async function firstImage(options: Record<string, unknown>): Promise<DecodedImage> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({ data: new Uint8Array(readFileSync(fixture)), verbosity: 0, ...options });
  const doc = await task.promise;
  try {
    const page = await doc.getPage(1);
    const ops = await page.getOperatorList();
    const name = ops.argsArray.flat().find((arg): arg is string => typeof arg === 'string' && arg.startsWith('img_'));
    assert.ok(name, 'scan page should paint an image');
    return await new Promise<DecodedImage>((resolve) => page.objs.get(name, (image: DecodedImage) => resolve(image)));
  } finally {
    await task.destroy();
  }
}

function darkBytes(image: DecodedImage): number {
  return image?.data?.reduce((count, byte) => count + (byte === 0xff ? 0 : 1), 0) ?? 0;
}

test('pdfjs asset version matches the installed pdfjs-dist package', () => {
  const installed = JSON.parse(readFileSync(new URL('package.json', packageRoot), 'utf8')) as { version: string };
  assert.equal(installed.version, PDFJS_ASSET_VERSION);
  for (const folder of PDFJS_ASSET_FOLDERS) assert.ok(existsSync(new URL(`${folder}/`, packageRoot)), folder);
});

test('pdfjsAssetOptions points every decoder folder at the served prefix', () => {
  const options = pdfjsAssetOptions('https://office.minhspark.com/app/pdf?id=1');
  assert.equal(options.wasmUrl, `https://office.minhspark.com${PDFJS_ASSET_PREFIX}wasm/`);
  assert.equal(options.cMapUrl, `https://office.minhspark.com${PDFJS_ASSET_PREFIX}cmaps/`);
  assert.equal(options.standardFontDataUrl, `https://office.minhspark.com${PDFJS_ASSET_PREFIX}standard_fonts/`);
  assert.equal(options.iccUrl, `https://office.minhspark.com${PDFJS_ASSET_PREFIX}iccs/`);
  assert.equal(options.cMapPacked, true);
});

test('a CCITT fax scan decodes to dark pixels only when the wasm decoders are reachable', async () => {
  const withoutWasm = await firstImage({});
  assert.equal(darkBytes(withoutWasm), 0);
  const wasmUrl = fileURLToPath(new URL('wasm/', packageRoot)).replaceAll('\\', '/').replace(/\/?$/, '/');
  const decoded = await firstImage({ wasmUrl });
  assert.equal(decoded?.width, 400);
  assert.equal(decoded?.height, 200);
  assert.ok(darkBytes(decoded) > 1000, `expected the black rectangle, got ${darkBytes(decoded)} dark bytes`);
});
