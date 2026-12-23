import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cellFontCss } from '../src/editors/sheet/autoFitColumn';
import { buildEtsModel, etsForecast } from '../src/editors/sheet/forecastEts';
import { pivotBy } from '../src/editors/sheet/pivotBy';
import { readVietnameseMoneyWords } from '../src/editors/sheet/sheetUtils';
import { vbaIdentifier } from '../src/editors/sheet/vba/recordedToVba';
import { FormControl } from '../src/editors/sheet/vba/vbaUserForm';
import { parseVmlButtons } from '../src/lib/formButtons';
import { readUserForm } from '../src/lib/vbaForms';
import { buildVbaProject, compressContainer, decompressContainer, defaultAttributes, readVbaProject, toBase64, updateVbaProject, type VbaModuleData, type VbaModuleKind } from '../src/lib/vbaProject';
import { docSoTien, parseVietnameseAmount, runSheetSql } from '../src/lib/vietnamUtils';
import { summarizeByProvince } from '../src/lib/vnProvinces';

test('money words keep every digit from 1e18 up', () => {
  assert.equal(readVietnameseMoneyWords(1e18), 'Một tỷ tỷ đồng chẵn');
  assert.equal(readVietnameseMoneyWords(2e21), 'Hai nghìn tỷ tỷ đồng chẵn');
  assert.equal(readVietnameseMoneyWords(5e15), 'Năm triệu tỷ đồng chẵn');
  assert.equal(readVietnameseMoneyWords(-1500), 'Âm một nghìn năm trăm đồng chẵn');
  assert.match(readVietnameseMoneyWords(1234567890123456800), /^Một tỷ tỷ hai trăm ba mươi tư triệu tỷ .* tám trăm đồng chẵn$/);
});

test('typed amounts with decimals or a VNĐ suffix are not multiplied', () => {
  const cases: Array<[string, number]> = [
    ['1234567.89', 1234567], ['1,234.56', 1234], ['1.234,56', 1234], ['1.234.567', 1234567], ['1,234,567', 1234567], ['1.234.567 VNĐ', 1234567],
    ['500.000đ', 500000], ['500,000 VND', 500000], ['1.500', 1500], ['12.5', 12], ['1234567.891', 1234567], ['250 000 đồng', 250000], ['-1.500', -1500],
  ];
  assert.deepEqual(cases.map(([text]) => parseVietnameseAmount(text)), cases.map(([, value]) => value));
  assert.equal(docSoTien('1.500 VNĐ'), 'Một nghìn năm trăm đồng chẵn');
});

test('province totals accept a VNĐ or đồng suffix', () => {
  const summary = summarizeByProvince([['Hà Nội', '1.500 VNĐ'], ['Hà Nội', '2.000 đồng'], ['Hà Nội', '500đ']], 0, 1);
  assert.equal(summary.total, 4000);
});

test('SQL GROUP BY is linear and LIKE spans lines', () => {
  const rows = Array.from({ length: 60000 }, (_, i) => ['a', i] as [string, number]);
  const started = Date.now();
  assert.deepEqual(runSheetSql(['k', 'v'], rows, 'SELECT k, COUNT(*) GROUP BY k').rows, [['a', 60000]]);
  assert.ok(Date.now() - started < 1500);
  assert.equal(runSheetSql(['k'], [['dòng 1\ndòng 2']], "SELECT k WHERE k LIKE 'dòng%2'").rows.length, 1);
});

test('PIVOTBY handles 200000 distinct rows without a stack overflow', () => {
  const count = 200000;
  const started = Date.now();
  const result = pivotBy({ rowFields: Array.from({ length: count }, (_, i) => [i]), colFields: Array.from({ length: count }, (_, i) => [i % 2]), values: Array.from({ length: count }, () => 1), aggregator: 'SUM' });
  assert.equal(result!.length, count + 2);
  assert.deepEqual(result![1], [0, 1, '', 1]);
  assert.deepEqual(result![result!.length - 1], ['Total', count / 2, count / 2, count]);
  assert.ok(Date.now() - started < 5000);
});

test('ETS refuses a mostly empty timeline instead of hanging', () => {
  const started = Date.now();
  const options = { seasonality: 1, dataCompletion: 1, aggregation: 1 } as const;
  assert.deepEqual(buildEtsModel([1, 2, 1000000], [1, 2, 3], options), { ok: false, error: '#NUM!' });
  const model = buildEtsModel([1, 2, 3, 5, 6], [10, 20, 30, 50, 60], options);
  assert.ok(model.ok);
  const next = etsForecast(model.value, 7);
  assert.ok(next.ok && Math.abs(next.value - 70) < 0.01);
  assert.ok(Date.now() - started < 1500);
});

test('font families that are not CSS identifiers are quoted', () => {
  const css = (family: string) => cellFontCss({ family, sizePt: 12 } as never);
  assert.equal(css('.VnTime'), '16px ".VnTime"');
  assert.equal(css('Times New Roman'), '16px Times New Roman');
  assert.equal(css('Arial, sans-serif'), '16px Arial, sans-serif');
  assert.equal(css('Bodoni 72'), '16px "Bodoni 72"');
  assert.equal(css('"Segoe UI"'), '16px "Segoe UI"');
});

test('recorded macro names avoid VBA keywords', () => {
  const taken = new Set<string>();
  assert.deepEqual(['Next', 'end', 'Loop', 'Tổng hợp'].map((name) => vbaIdentifier(name, taken)), ['M_Next', 'M_end', 'M_Loop', 'Tong_hop']);
});

const noise = (length: number) => {
  let state = 7;
  return Uint8Array.from({ length }, () => (state = (state * 1103515245 + 12345) % 2147483648) >> 16 & 255);
};

test('an incompressible last chunk stays readable', () => {
  for (const length of [0, 1, 3600, 3700, 4000, 4095, 4096, 4097, 8000]) {
    const source = noise(length);
    const back = decompressContainer(compressContainer(source));
    assert.deepEqual(back.subarray(0, length), source, `length ${length}`);
    assert.ok(back.subarray(length).every((byte) => byte === 0));
  }
});

const makeModule = (name: string, kind: VbaModuleKind, code = `Sub ${name}Run()\r\nEnd Sub`): VbaModuleData => ({ name, kind, code, attributes: defaultAttributes({ name, kind }) });
const options = { workbookCodeName: 'ThisWorkbook', sheetCodeNames: ['Sheet1'] };

test('class modules read back as classes and can be removed', () => {
  const built = buildVbaProject({ codePage: 1252, modules: [makeModule('Module1', 'standard'), makeModule('Khach', 'class')] }, options);
  const read = readVbaProject(built);
  assert.equal(read.modules.find((module) => module.name === 'Khach')?.kind, 'class');
  assert.equal(read.modules.find((module) => module.name === 'Sheet1')?.kind, 'document');
  const updated = readVbaProject(updateVbaProject(built, { ...read, modules: read.modules.filter((module) => module.name !== 'Khach') }, options));
  assert.equal(updated.modules.some((module) => module.name === 'Khach'), false);
  assert.ok(updated.modules.some((module) => module.name === 'Module1'));
});

test('a module of random text survives the project round trip', () => {
  const text = toBase64(noise(9000)).match(/.{1,200}/g)!.map((line) => `' ${line}`).join('\r\n');
  const read = readVbaProject(buildVbaProject({ codePage: 1252, modules: [makeModule('Module1', 'standard', text)] }, options));
  assert.equal(read.modules.find((module) => module.name === 'Module1')?.code, text);
});

const le = (value: number, size: number) => Array.from({ length: size }, (_, i) => Math.floor(value / 2 ** (8 * i)) & 255);
const block = (header: number[], body: number[]) => [0, 2, ...le(header.length + body.length, 2), ...header, ...body];

function readSingleControl(clsid: number, control: number[]) {
  const site = [0, 0, ...le(4 + 16 + 4, 2), ...le(0b10100101, 4), ...le(0x80000003, 4), ...le(1, 4), ...le(control.length, 4), ...le(clsid, 2), 0, 0, 0x63, 0x74, 0x6c, 0];
  const form = [...block(le(0, 4), []), 0, 0, ...le(1, 4), ...le(site.length, 4), 0, 1, 0, 0, ...site];
  const files: Record<string, number[]> = { '/F/f': form, '/F/o': control };
  return readUserForm('F', (path) => (files[path] ? Uint8Array.from(files[path]) : null), () => '')!.controls[0];
}

test('spin and scroll limits, list columns and text length are read from the form', () => {
  const spin = readSingleControl(16, block(le((1 << 5) + (1 << 6) + (1 << 7) + (1 << 10), 4), [...le(5, 4), ...le(500, 4), ...le(20, 4), ...le(10, 4)]));
  assert.deepEqual([spin.type, spin.min, spin.max, spin.value, spin.smallChange], ['spinbutton', 5, 500, '20', 10]);
  const mask = (1 << 3) + (1 << 11) + (1 << 13) + (1 << 21);
  const list = readSingleControl(23, block([...le(mask, 4), ...le(0, 4)], [...le(12, 4), ...le(2, 2), ...le(3, 2), 1, 0, 0, 0]));
  assert.deepEqual([list.maxLength, list.boundColumn, list.columnCount, list.multiSelect], [12, 2, 3, 1]);
});

test('compressed form strings hold the low byte of each UTF-16 unit', () => {
  const caption = [0x4e, 0xe3, 0x20, 0xc3];
  const label = readSingleControl(21, block(le(0b1000, 4), [...le(0x80000004, 4), ...caption]));
  assert.equal(label.caption, 'Nã Ã');
});

const control = (def: Record<string, unknown>) => new FormControl({ session: { touch() {} }, fireControl() {} } as never, { name: 'c', left: 0, top: 0, width: 10, height: 10, visible: true, enabled: true, tabIndex: 0, ...def } as never, null);
const none = { values: [], names: [] } as never;

test('form controls start with their saved limits', () => {
  const spin = control({ type: 'spinbutton', min: 5, max: 500, smallChange: 10, value: '20' });
  spin.setValue(400);
  assert.deepEqual([spin.get('min', none), spin.get('max', none), spin.get('smallchange', none), spin.value()], [5, 500, 10, 400]);
  assert.equal(control({ type: 'scrollbar' }).get('max', none), 32767);
  assert.equal(control({ type: 'spinbutton' }).get('max', none), 100);
  const inverted = control({ type: 'scrollbar', min: 100, max: 0 });
  inverted.setValue(60);
  assert.equal(inverted.value(), 60);
  const text = control({ type: 'textbox', maxLength: 3 });
  text.setValue('abcdef');
  assert.equal(text.value(), 'abc');
  assert.deepEqual([control({ type: 'listbox', columnCount: 3, boundColumn: 2, multiSelect: 1 }).get('columncount', none), control({ type: 'textbox', backColor: 0x8000000f }).get('backcolor', none)], [3, -2147483633]);
});

test('BoundColumn 0 returns the list index', () => {
  const list = control({ type: 'listbox', boundColumn: 0 });
  list.rows = [['a'], ['b']];
  assert.equal(list.value(), null);
  list.setValue(1);
  assert.deepEqual([list.listIndex, list.value()], [1, 1]);
});

test('an out-of-range character reference does not break a sheet with buttons', () => {
  const vml = '<v:shape id="_x0000_s1025" type="#_x0000_t201"><v:textbox><div>Ghi &#x110000; &#273;</div></v:textbox><x:ClientData ObjectType="Button"><x:Anchor>1, 0, 1, 0, 3, 0, 3, 0</x:Anchor><x:FmlaMacro>Ghi</x:FmlaMacro></x:ClientData></v:shape>';
  assert.equal(parseVmlButtons(vml)[0]?.label, 'Ghi &#x110000; đ');
});
