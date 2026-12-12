import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { importConversionOf, importReaderName, importTargetOf, isOleContainer } from '../src/lib/importTarget';
import { CONVERSION_ACCEPT, conversionTargets } from '../src/lib/conversionRegistry';
import { conversionPlan } from '../src/lib/officeLayoutRoutes';
import { pdfDataUrlToBytes } from '../src/editors/pdf/pdfBytes';

test('importTargetOf maps every supported extension to its editor', () => {
  const cases: [string, string, string][] = [
    ['Báo cáo.DOCX', 'word', 'doc'],
    ['cũ.doc', 'word', 'doc'],
    ['ghi chú.md', 'text', 'doc'],
    ['trang.html', 'text', 'doc'],
    ['sổ quỹ.xlsx', 'spreadsheet', 'sheet'],
    ['macro.xlsm', 'spreadsheet', 'sheet'],
    ['dữ liệu.csv', 'spreadsheet', 'sheet'],
    ['hợp đồng.PDF', 'pdf', 'pdf'],
    ['trình chiếu.pptx', 'presentation', 'slide'],
    ['ảnh.heic', 'image', 'image'],
    ['logo.svg', 'image', 'image'],
  ];
  for (const [name, format, editor] of cases) assert.deepEqual(importTargetOf(name), { format, editor }, name);
});

test('importTargetOf rejects unsupported files and extension look-alikes', () => {
  for (const name of ['archive.zip', 'video.mp4', 'no-extension', 'report.pdf.exe', 'notes.docx.bak']) assert.equal(importTargetOf(name), null, name);
});

test('every advertised format reaches a matching reader, directly or via a supported conversion', () => {
  const ole = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0]);
  const readers = {
    word: /\.(docx|docm|dotm)$/i,
    presentation: /\.(pptx|pptm|ppsm|potm)$/i,
    spreadsheet: /\.(xlsx|xlsm|xlsb|xls|ods|csv|tsv)$/i,
    text: /\.(md|markdown|txt|htm|html)$/i,
    pdf: /\.pdf$/i,
    image: /\.(png|jpg|jpeg|jpe|jfif|webp|gif|svg|svgz|bmp|dib|ico|avif|tif|tiff|heic|heif)$/i,
  };
  for (const suffix of CONVERSION_ACCEPT.split(',')) {
    const name = 'Sample' + suffix.toUpperCase();
    const target = importTargetOf(name);
    assert.ok(target, name);
    const conversion = importConversionOf(name, ole);
    if (conversion) {
      assert.ok(conversionTargets(name).some(format => format.id === conversion.target), name);
      assert.equal(conversionPlan(name, conversion.target, 'editable').at(-1)?.target, conversion.target, name);
    }
    assert.match(importReaderName(name, conversion), readers[target.format], name);
  }
});

test('native launch and all desktop installers match the open file picker', () => {
  const read = (name: string) => readFileSync(new URL('../src-tauri/' + name, import.meta.url), 'utf8');
  const expected = CONVERSION_ACCEPT.split(',').map(ext => ext.slice(1)).sort();
  const check = (text: string, pattern: RegExp) => assert.deepEqual([...text.matchAll(pattern)].map(match => match[1]).sort(), expected);
  check(read('src/open_files.rs').split('const EXTENSIONS:')[1].split('];')[0], /"(\w+)"/g);
  const nsis = read('windows/installer-hooks.nsh');
  check(nsis, /!insertmacro REGISTER_OPEN_WITH "(\w+)"/g);
  check(nsis, /!insertmacro UNREGISTER_OPEN_WITH "(\w+)"/g);
  check(read('windows/file-associations.wxs'), /FileAssociations" Name="\.(\w+)"/g);
  for (const platform of ['linux', 'macos']) {
    const config = JSON.parse(read(`tauri.${platform}.conf.json`));
    assert.deepEqual(config.bundle.fileAssociations.flatMap((item: { ext: string[] }) => item.ext).sort(), expected);
  }
});

test('isOleContainer matches only the compound-file signature', () => {
  const ole = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]);
  assert.equal(isOleContainer(ole), true);
  assert.equal(isOleContainer(new Uint8Array([0x50, 0x4b, 3, 4, 0, 0, 0, 0, 0, 0])), false);
  assert.equal(isOleContainer(ole.subarray(0, 8)), false);
  assert.equal(isOleContainer(new Uint8Array(0)), false);
});

test('pdfDataUrlToBytes decodes the same bytes with and without native base64', () => {
  const bytes = Uint8Array.from({ length: 1000 }, (_, index) => (index * 37) % 256);
  const dataUrl = `data:application/pdf;base64,${Buffer.from(bytes).toString('base64')}`;
  const holder = Uint8Array as unknown as { fromBase64?: unknown };
  const native = holder.fromBase64;
  try {
    assert.deepEqual(Buffer.from(pdfDataUrlToBytes(dataUrl)), Buffer.from(bytes));
    holder.fromBase64 = undefined;
    assert.deepEqual(Buffer.from(pdfDataUrlToBytes(dataUrl)), Buffer.from(bytes));
    holder.fromBase64 = () => { throw new SyntaxError('rejected'); };
    assert.deepEqual(Buffer.from(pdfDataUrlToBytes(dataUrl)), Buffer.from(bytes));
  } finally {
    holder.fromBase64 = native;
  }
});
