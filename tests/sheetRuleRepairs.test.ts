import assert from 'node:assert/strict';
import test from 'node:test';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import * as CFB from 'cfb';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { ruleLosses, type RuleLosses } from '../src/lib/ruleLosses';
import { readSpreadsheetMlRules, withSpreadsheetMlRules } from '../src/lib/spreadsheetMlRules';
import { joinBiffRecords, readBiffRecords, type BiffRecord } from '../src/lib/xlsBiff';
import { repairEngineXls } from '../src/lib/xlsEngineSource';
import { decodeFormula, encodeFormula, type PtgPlace } from '../src/lib/xlsPtg';
import { readXlsRules, writeXlsRules } from '../src/lib/xlsRules';
import { readXlsbRules, writeXlsbRules } from '../src/lib/xlsbRules';
import type { BookRules, ColumnFilter, RuleBlock, SheetFilter, SheetRule } from '../src/lib/xlsxRuleModel';

Object.assign(globalThis, { DOMParser, XMLSerializer });

const look = { fill: { back: '#FF0000' } };
const over = (value: string, priority = 1): SheetRule => ({ type: 'cellIs', operator: 'greaterThan', formulas: [value], priority, look });
const formula = (text: string, priority = 1): SheetRule => ({ type: 'expression', formulas: [text], priority, look });
const scale = (value: string, priority = 1): SheetRule => ({ type: 'colorScale', formulas: [], priority, stop: true, scale: { thresholds: [{ type: 'formula', value }, { type: 'max' }], colors: ['#FF0000', '#00FF00'] } });
const rulesOf = (blocks: RuleBlock[], filter?: SheetFilter): BookRules => new Map([['S', { blocks, ...(filter && { filter }), tables: [] }]]);
const filtered = (...columns: ColumnFilter[]): SheetFilter => ({ ref: 'A1:C9', columns });
const oddRows = (count: number) => Array.from({ length: count }, (_, index) => `B${index * 2 + 1}`).join(' ');

function book(type: 'biff8' | 'xlsb', rows = 9, prepare?: (book: XLSX.WorkBook) => void) {
  const result = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(result, XLSX.utils.aoa_to_sheet(Array.from({ length: rows }, (_, row) => [`x${row}`, row, row * 2])), 'S');
  XLSX.utils.book_append_sheet(result, XLSX.utils.aoa_to_sheet([[1, 2], [3, 4]]), 'T');
  prepare?.(result);
  return new Uint8Array(XLSX.write(result, { type: 'array', bookType: type, bookSST: true }) as ArrayBuffer);
}

const streamOf = (bytes: Uint8Array) => Uint8Array.from(CFB.find(CFB.read(bytes, { type: 'array' }), 'Workbook')!.content as unknown as ArrayLike<number>);
const written = (rules: BookRules, losses: RuleLosses = ruleLosses()) => writeXlsRules(streamOf(book('biff8')), rules, losses);
const hex = ({ data }: BiffRecord) => Buffer.from(data).toString('hex');
const ofType = (stream: Uint8Array, type: number) => readBiffRecords(stream).filter((record) => record.type === type);
const wide = (text: string) => Buffer.from(text, 'utf16le').toString('hex');
const blocksOf = (stream: Uint8Array) => readXlsRules(stream).get('S')?.blocks ?? [];

async function binary(rules: BookRules, losses = ruleLosses()) {
  const zip = await JSZip.loadAsync(book('xlsb'));
  await writeXlsbRules(zip, rules, losses);
  const bytes = await zip.file('xl/worksheets/sheet1.bin')!.async('uint8array');
  const records: { type: number; data: Buffer }[] = [];
  for (let at = 0; at < bytes.length;) {
    let type = bytes[at++];
    if (type & 0x80) type = (type & 0x7f) | (bytes[at++] & 0x7f) << 7;
    let size = 0;
    for (let shift = 0; shift < 28; shift += 7) { const byte = bytes[at++]; size |= (byte & 0x7f) << shift; if (!(byte & 0x80)) break; }
    records.push({ type, data: Buffer.from(bytes.subarray(at, at += size)) });
  }
  return { zip, records };
}

test('a very large xls sheet keeps its rules and one bad sheet does not affect the others', () => {
  const small = readBiffRecords(streamOf(book('biff8')));
  const cell = small.findIndex(({ type }) => type === 0x203);
  const filler = Array.from({ length: 200000 }, () => ({ ...small[cell], at: -1 }));
  const large = writeXlsRules(joinBiffRecords(small.slice(0, cell).concat(filler, small.slice(cell))), rulesOf([{ sqref: 'A1:A9', rules: [over('5')] }]), ruleLosses());
  assert.ok(readBiffRecords(large).length > 200000);
  assert.equal(blocksOf(large).length, 1);
  const source = readBiffRecords(streamOf(book('biff8')));
  const dimensions = source.findIndex(({ type }) => type === 0x200);
  const losses = ruleLosses();
  const rules = new Map([...rulesOf([{ sqref: 'A1', rules: [over('1')] }], filtered()), ['T', { blocks: [{ sqref: 'A1', rules: [over('2')] }], tables: [] }]]);
  const read = readXlsRules(writeXlsRules(joinBiffRecords(source.filter((_, index) => index !== dimensions)), rules, losses));
  assert.deepEqual([...losses.rules, ...losses.filters], ['S', 'S']);
  assert.deepEqual(read.get('T')!.blocks[0].rules[0].formulas, ['2']);
});

test('xlsb keeps rules spread over more ranges than one call can take', async () => {
  const sqref = Array.from({ length: 9000 }, (_, index) => `A${index * 2 + 1}`).join(' ');
  const { zip } = await binary(rulesOf([{ sqref, rules: [over('5')] }]));
  assert.equal((await readXlsbRules(zip)).get('S')!.blocks[0].sqref, sqref);
  const many = Array.from({ length: 40000 }, (_, index) => ({ sqref: `A${index + 1}`, rules: [over(String(index), index + 1)] }));
  assert.equal((await readXlsbRules((await binary(rulesOf(many))).zip)).get('S')!.blocks.length, 40000);
});

test('a range list cut into pieces keeps every formula on its own cell', () => {
  const pieces = blocksOf(written(rulesOf([{ sqref: oddRows(600), rules: [formula('A1>5')] }])));
  assert.deepEqual(pieces.map(({ sqref, rules }) => [sqref.split(' ')[0], sqref.split(' ').length, rules[0].formulas[0]]), [['B1', 513, 'A1>5'], ['B1027', 87, 'A1027>5']]);
  assert.deepEqual(blocksOf(written(rulesOf([{ sqref: 'XFD1 A5', rules: [formula('A1>5')] }]))).map(({ sqref, rules }) => [sqref, rules[0].formulas[0]]), [['A5', 'A5>5']]);
  const worded: SheetRule = { type: 'containsText', text: 'x', formulas: [], priority: 1, look };
  assert.deepEqual(blocksOf(written(rulesOf([{ sqref: 'XFD1 A5', rules: [worded] }])))[0].rules[0].formulas, ['NOT(ISERROR(SEARCH("x",A5)))']);
});

test('rules measured over a whole list are reported when the list is cut', () => {
  const measured: SheetRule[] = [
    { type: 'duplicateValues', formulas: [], priority: 1, look }, { type: 'aboveAverage', formulas: [], priority: 2, look },
    { type: 'top10', rank: 3, formulas: [], priority: 3, look }, { ...scale('5'), priority: 4 }, over('5', 5),
  ];
  const losses = ruleLosses();
  assert.deepEqual(blocksOf(written(rulesOf([{ sqref: oddRows(600), rules: measured }]), losses)).map(({ rules }) => rules.map(({ type }) => type)), [['cellIs'], ['cellIs']]);
  assert.deepEqual([...losses.rules].map((place) => place.split(' ')[0].split(':')[0]), ['S!B1', 'S!B1027']);
  const whole = ruleLosses();
  assert.equal(blocksOf(written(rulesOf([{ sqref: oddRows(500), rules: [measured[2]] }]), whole))[0].rules[0].type, 'top10');
  assert.equal(whole.rules.size, 0);
});

test('Excel XML keeps formulas on their own cell when a range is outside its grid', () => {
  const source = '<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:x="urn:schemas-microsoft-com:office:excel" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"><Worksheet ss:Name="S"><Table/></Worksheet></Workbook>';
  const xml = withSpreadsheetMlRules(source, rulesOf([{ sqref: 'XFD1 A5', rules: [formula('A1>5')] }]), ruleLosses());
  const [block] = readSpreadsheetMlRules(new DOMParser().parseFromString(xml, 'text/xml').documentElement as unknown as Element).get('S')!.blocks;
  assert.deepEqual([block.sqref, block.rules[0].formulas], ['A5', ['A5>5']]);
});

test('a number given as a threshold formula is stored as a formula', async () => {
  const rules = rulesOf([{ sqref: 'A1:A9', rules: [scale('5')] }]);
  const [rule] = ofType(written(rules), 0x87a);
  assert.match(hex(rule), /0703001e0500/);
  const { records, zip } = await binary(rules);
  const value = records.find(({ type }) => type === 471)!.data;
  assert.deepEqual([value.readUInt32LE(0), value.readUInt32LE(20), value.subarray(28, 31).toString('hex')], [7, 3, '1e0500']);
  for (const read of [blocksOf(written(rules)), (await readXlsbRules(zip)).get('S')!.blocks]) assert.deepEqual(read[0].rules[0].scale!.thresholds[0], { type: 'formula', value: '5' });
});

test('text criteria follow the layout of each xls filter record', () => {
  const stream = written(rulesOf([], filtered(
    { column: 0, values: { texts: ['An', 'Chi*', 'Bi'], dates: [] } },
    { column: 1, custom: { items: [{ operator: 'equal', value: 'A*' }, { operator: 'notEqual', value: 'B~*' }] } },
    { column: 2, custom: { items: [{ operator: 'greaterThan', value: '5' }, { operator: 'equal', value: 'Việt' }] } },
  )));
  assert.deepEqual(ofType(stream, 0x87f).map((record) => hex(record).slice(24)), [
    `0602${'0201000000000000'}01${wide('An')}`, `0602${'0501000000000000'}01${wide('Chi~*')}`, `0602${'0201000000000000'}01${wide('Bi')}`,
  ]);
  assert.deepEqual(ofType(stream, 0x9e).map(hex), [
    `01000900${'0602'}${'0000000002000000'}${'0605'}${'0000000003010000'}01${wide('A*')}01${wide('B~*')}`,
    `02000900${'0404'}${'0000000000001440'}${'0602'}${'0000000004010000'}01${wide('Việt')}`,
  ]);
  assert.deepEqual(readXlsRules(stream).get('S')!.filter!.columns.map(({ values, custom }) => values?.texts ?? custom), [
    ['An', 'Chi*', 'Bi'],
    { items: [{ operator: 'equal', value: 'A*' }, { operator: 'notEqual', value: 'B~*' }] },
    { items: [{ operator: 'greaterThan', value: '5' }, { operator: 'equal', value: 'Việt' }] },
  ]);
});

test('an xls filter carries one drop-down button for each shown column', () => {
  const losses = ruleLosses();
  const stream = written(rulesOf([], filtered({ column: 1, hidden: true })), losses);
  assert.equal(losses.arrows.size, 0);
  const objects = ofType(stream, 0x5d);
  assert.deepEqual(objects.map(({ data }) => [data.length, data[4], data[57]]), [[70, 0x14, 3], [70, 0x14, 3]]);
  const drawings = ofType(stream, 0xec).slice(0, 2).map(({ data }) => Buffer.from(data));
  assert.equal(drawings[0].readUInt32LE(4), drawings[0].length + drawings[1].length - 8);
  assert.deepEqual(drawings.map((data) => data.readUInt16LE(data.indexOf(Buffer.from([0x10, 0xf0, 18, 0, 0, 0])) + 8)), [0, 2]);
  const group = Buffer.from(ofType(stream, 0xeb)[0].data);
  assert.equal(group.readUInt32LE(4), group.length - 8);
  assert.equal(group.readUInt32LE(12), 16 + (group.readUInt32LE(20) - 1) * 8);
  assert.deepEqual(readXlsRules(stream).get('S')!.filter!.columns, [{ column: 1, hidden: true }]);
  const twice = writeXlsRules(stream, rulesOf([], filtered({ column: 1, hidden: true })), losses);
  assert.deepEqual([ofType(twice, 0x5d).length, losses.arrows.size], [2, 0]);
  const all = writeXlsRules(stream, rulesOf([], filtered()), losses);
  assert.deepEqual([ofType(all, 0x5d).length, losses.arrows.size], [3, 0]);
  assert.equal(Buffer.from(ofType(all, 0xeb)[0].data).readUInt32LE(24), group.readUInt32LE(24) + 1);
  const drawn = readBiffRecords(stream).map((record) => (record.type === 0x5d ? { ...record, data: record.data.with(4, 8) } : record));
  const beside = writeXlsRules(joinBiffRecords(drawn), rulesOf([], filtered()), losses);
  assert.deepEqual([ofType(beside, 0x5d).map(({ data }) => [data[4], data[6]]), losses.arrows.size], [[[8, 1], [8, 2], [0x14, 3], [0x14, 4], [0x14, 5]], 0]);
  const grown = ofType(beside, 0xec).slice(0, 5).map(({ data }) => Buffer.from(data));
  const size = grown.reduce((sum, data) => sum + data.length, 0);
  assert.deepEqual([grown[0].readUInt32LE(4), grown[0].readUInt32LE(16), grown[0].readUInt32LE(28)], [size - 8, 6, size - 32]);
  assert.equal(new Set(grown.map((data) => data.readUInt32LE(data.lastIndexOf(Buffer.from([0x0a, 0xf0])) + 6))).size, 5);
  const picture = Array.from({ length: 8224 - group.length }, (_, index) => index & 0xff);
  const full = readBiffRecords(streamOf(book('biff8'))).flatMap((record) => (record.type === 0xeb ? [{ ...record, data: Uint8Array.from([...record.data, ...picture]) }, { type: 0x3c, data: Uint8Array.of(7, 7), at: -1 }] : [record]));
  const spilled = readBiffRecords(writeXlsRules(joinBiffRecords(full), rulesOf([], filtered()), losses));
  const first = spilled.findIndex(({ type }) => type === 0xeb);
  const parts = spilled.slice(first, spilled.findIndex(({ type }, index) => index > first && type !== 0x3c));
  assert.ok(parts.every(({ data }) => data.length <= 8224));
  assert.equal(Buffer.concat(parts.map(({ data }) => data)).subarray(-picture.length - 2).toString('hex'), Buffer.from([...picture, 7, 7]).toString('hex'));
  writeXlsRules(joinBiffRecords(readBiffRecords(beside).filter(({ type }) => type !== 0xeb)), rulesOf([], filtered({ column: 0, hidden: true })), losses);
  assert.deepEqual([...losses.arrows], ['S']);
});

test('an xls rule with a number format uses the record Excel uses for it', () => {
  const stream = written(rulesOf([{ sqref: 'A1:A9', rules: [{ ...over('5'), look: { ...look, format: { id: 164, code: '0.0' } } }, over('6', 2)] }]));
  assert.deepEqual([ofType(stream, 0x1b1).length, ofType(stream, 0x87a).length], [1, 1]);
  assert.equal(Buffer.from(ofType(stream, 0x1b1)[0].data).readUInt32LE(6) & 0x2000000, 0);
  assert.deepEqual(blocksOf(stream).flatMap(({ rules }) => rules).map((rule) => [rule.type, rule.formulas[0], rule.priority, rule.look?.format?.code]).sort(), [['cellIs', '5', 1, '0.0'], ['cellIs', '6', 2, undefined]]);
});

test('rule priorities stay unique, positive and within the size each format has', async () => {
  const rules = rulesOf([{ sqref: 'A1:A9', rules: [over('1', 70000), over('2', 70000)] }, { sqref: 'B1:B9', rules: [over('3', 1), scale('4', 1)] }]);
  const order = (blocks: RuleBlock[]) => blocks.flatMap((block) => block.rules).sort((a, b) => a.priority - b.priority).map(({ priority, formulas, scale: own }) => [priority, formulas[0] ?? own!.thresholds[0].value]);
  assert.deepEqual(order(blocksOf(written(rules))), [[1, '3'], [2, '4'], [3, '1'], [4, '2']]);
  assert.deepEqual(order((await readXlsbRules((await binary(rules)).zip)).get('S')!.blocks), [[1, '3'], [2, '4'], [70000, '1'], [70001, '2']]);
});

test('xls keeps the rules already in the sheet when none of the new ones fit', () => {
  const engine = written(rulesOf([{ sqref: 'A1:A9', rules: [formula('A1>3')] }]));
  const losses = ruleLosses();
  const read = blocksOf(writeXlsRules(engine, rulesOf([{ sqref: 'A1:A9', rules: [formula('XLOOKUP(A1,B:B,C:C)>3')] }]), losses));
  assert.deepEqual(read.map(({ rules }) => rules[0].formulas), [['A1>3']]);
  assert.equal(losses.rules.size, 0);
  assert.equal(blocksOf(writeXlsRules(engine, rulesOf([{ sqref: 'C1:C9', rules: [formula('XLOOKUP(A1,B:B,C:C)>3')] }]), losses)).length, 1);
  assert.deepEqual([...losses.rules], ['S!C1:C9']);
});

test('xlsb scales never stop later rules and an empty filter value means blank', async () => {
  const { records, zip } = await binary(rulesOf([{ sqref: 'A1:A9', rules: [scale('5'), { ...over('5', 2), stop: true }] }], filtered({ column: 0, values: { texts: ['', 'a'], dates: [] } })));
  assert.deepEqual(records.filter(({ type }) => type === 463).map(({ data }) => data.readUInt16LE(28) & 2), [0, 2]);
  assert.equal(records.find(({ type }) => type === 165)!.data.readUInt32LE(0), 1);
  assert.equal(records.filter(({ type }) => type === 167).length, 1);
  assert.deepEqual((await readXlsbRules(zip)).get('S')!.filter!.columns[0].values, { blank: true, texts: ['a'], dates: [] });
});

test('a name defined on the sheet wins over the same name of the workbook', () => {
  const place: PtgPlace = { layout: 'biff8', row: 0, column: 0, names: ['Mốc', 'Mốc'], local: new Set([1]) };
  assert.equal(Buffer.from(encodeFormula('Mốc', place)!).subarray(1, 5).readUInt32LE(0), 2);
  assert.equal(Buffer.from(encodeFormula('Mốc', { ...place, local: new Set() })!).subarray(1, 5).readUInt32LE(0), 1);
});

test('CHOOSE is written with the jump table Excel uses', () => {
  const place: PtgPlace = { layout: 'biff8', row: 0, column: 0, names: [] };
  const bytes = encodeFormula('CHOOSE(2,1,2,3)', place)!;
  assert.equal(Buffer.from(bytes).toString('hex'), '1e02001904030008000f0016001d00' + '1e01001908' + '1100' + '1e02001908' + '0a00' + '1e03001908' + '0300' + '42046400');
  for (const layout of ['biff8', 'biff12'] as const) for (const text of ['CHOOSE(2,1,2,3)', 'CHOOSE(A1,B1+1,IF(C1,2,3),SUM(A1:B2))>1']) assert.equal(decodeFormula(encodeFormula(text, { ...place, layout })!, { ...place, layout }), text);
});

test('a damaged xls rule does not move the details of the rules after it', () => {
  const stream = written(rulesOf([{ sqref: 'A1:A9', rules: [over('1', 1), over('2', 2), { type: 'top10', rank: 4, formulas: [], priority: 3, look }] }])).slice();
  const [first] = ofType(stream, 0x1b1);
  stream.fill(0xff, first.at + 6, first.at + 4 + first.data.length);
  const losses = ruleLosses();
  const [block] = readXlsRules(stream, losses).get('S')!.blocks;
  assert.deepEqual(block.rules.map(({ type, priority, formulas, rank }) => [type, priority, rank ?? formulas[0]]), [['cellIs', 2, '2'], ['top10', 3, 4]]);
  assert.equal(losses.rules.size, 1);
});

test('macros, pivot tables, charts and the 1904 calendar pass through an xls rule change untouched', async () => {
  const bytes = book('biff8', 9, (own) => { own.Workbook = { ...own.Workbook, WBProps: { date1904: true } }; });
  const file = CFB.read(bytes, { type: 'array' });
  const extra = (type: number, ...data: number[]): BiffRecord => ({ type, data: Uint8Array.from(data), at: -1 });
  const inserted = [extra(0xb0, 1, 2, 3), extra(0xb1, 4), extra(0x809, 0, 6, 0x20, 0, 0, 0, 0, 0, 0, 0, 0, 0, 6, 0, 0, 0), extra(0x1002, 7, 7), extra(0x9d, 9, 9), extra(0x1b0, 8), extra(0x0a)];
  const plain = readBiffRecords(streamOf(bytes));
  const view = plain.findIndex(({ type }) => type === 0x23e);
  const source = joinBiffRecords([...plain.slice(0, view), ...inserted, ...plain.slice(view)]);
  CFB.find(file, 'Workbook')!.content = source as never;
  CFB.utils.cfb_add(file, '/_VBA_PROJECT_CUR/VBA/dir', Buffer.from('macro'));
  const output = await repairEngineXls(Uint8Array.from(CFB.write(file, { type: 'array', fileType: 'cfb' }) as ArrayLike<number>), rulesOf([{ sqref: 'A2:A9', rules: [over('5')] }], filtered({ column: 1, values: { texts: ['1', '2', '3'], dates: [] } })));
  assert.equal(Buffer.from(CFB.find(CFB.read(output, { type: 'array' }), '/_VBA_PROJECT_CUR/VBA/dir')!.content as Uint8Array).toString(), 'macro');
  const stream = streamOf(output);
  const written = readBiffRecords(stream);
  const untouched = (records: BiffRecord[]) => records.filter(({ type }) => ![0x85, 0x20b, 0xff, 0xeb, 0xec, 0x5d, 0x18, 0x17, 0x1ae, 0x9b, 0x9e, 0x87e, 0x87f, 0x1b1, 0x87b].includes(type) && !(type === 0x9d || type === 0x1b0)).map((record) => `${record.type}:${hex(record)}`);
  assert.deepEqual(untouched(written), untouched(readBiffRecords(source)));
  assert.ok(written.some((record) => record.type === 0x9d && hex(record) === '0909') && written.some((record) => record.type === 0x1b0 && hex(record) === '08'));
  assert.equal(ofType(stream, 0x22)[0].data[0], 1);
  assert.equal(XLSX.read(output, { type: 'array' }).Workbook!.WBProps!.date1904, true);
  assert.equal(blocksOf(stream).length, 1);
});
