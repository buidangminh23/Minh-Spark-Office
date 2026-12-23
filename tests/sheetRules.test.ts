import assert from 'node:assert/strict';
import { test } from 'node:test';
import JSZip from 'jszip';
import { readSpreadsheet, writeWorkbookXlsx } from '../src/lib/xlsxCodec';
import type { WorkbookData } from '../src/lib/sheetTypes';
import { withFilteredRowsHidden, withoutFilteredRowFlags } from '../src/editors/sheet/sheetUiHelpers';

const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006';
const X14 = 'http://schemas.microsoft.com/office/spreadsheetml/2009/9/main';
const XM = 'http://schemas.microsoft.com/office/excel/2006/main';

const DXFS = [
  '<dxf><font><b/><i val="0"/><color rgb="FF9C0006"/></font><numFmt numFmtId="170" formatCode="0.0%"/><fill><patternFill><bgColor rgb="FFFFC7CE"/></patternFill></fill><border><left style="thin"><color rgb="FF00B050"/></left><bottom style="double"><color rgb="FF0000FF"/></bottom></border></dxf>',
  '<dxf><font><strike/><u/><color theme="4" tint="-0.25"/></font></dxf>',
  '<dxf><fill><patternFill patternType="solid"><fgColor rgb="FFFFFF00"/><bgColor rgb="FFFFFF00"/></patternFill></fill></dxf>',
];

type Source = { rows: string; tail: string; relationships?: string; workbookLinks?: string; parts?: Record<string, string>; types?: string };

async function build({ rows, tail, relationships = '', workbookLinks = '', parts = {}, types = '' }: Source): Promise<ArrayBuffer> {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', `<?xml version="1.0"?><Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="vml" ContentType="application/vnd.openxmlformats-officedocument.vmlDrawing"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${types}</Types>`);
  zip.file('_rels/.rels', `<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
  zip.file('xl/workbook.xml', `<workbook xmlns="${MAIN}" xmlns:r="${REL}"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>`);
  zip.file('xl/_rels/workbook.xml.rels', `<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${REL}/styles" Target="styles.xml"/>${workbookLinks}</Relationships>`);
  zip.file('xl/styles.xml', `<styleSheet xmlns="${MAIN}"><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="1"><xf xfId="0"/></cellXfs><dxfs count="${DXFS.length}">${DXFS.join('')}</dxfs></styleSheet>`);
  zip.file('xl/worksheets/sheet1.xml', `<worksheet xmlns="${MAIN}" xmlns:r="${REL}"><sheetData>${rows}</sheetData>${tail}</worksheet>`);
  if (relationships) zip.file('xl/worksheets/_rels/sheet1.xml.rels', `<Relationships xmlns="${PACKAGE}/relationships">${relationships}</Relationships>`);
  for (const [path, xml] of Object.entries(parts)) zip.file(path, xml);
  return zip.generateAsync({ type: 'arraybuffer' });
}

const numbers = Array.from({ length: 12 }, (_, index) => `<row r="${index + 1}"><c r="A${index + 1}"><v>${index + 1}</v></c><c r="B${index + 1}" t="inlineStr"><is><t>${index % 2 ? 'Đạt' : 'Trượt'}</t></is></c></row>`).join('');
const rule = (attributes: string, body = '', sqref = 'A1:A12') => `<conditionalFormatting sqref="${sqref}"><cfRule ${attributes}>${body}</cfRule></conditionalFormatting>`;
const formula = (text: string) => `<formula>${text}</formula>`;

type Rule = { cfId: string; stopIfTrue: boolean; ranges: { startRow: number; endRow: number; startColumn: number; endColumn: number }[]; rule: Record<string, any> };
const resource = <T>(book: WorkbookData, name: string): Record<string, T> => {
  const entry = (book.resources as { name: string; data: string }[] | undefined)?.find((item) => item.name === name);
  return entry ? JSON.parse(entry.data) : {};
};
const rulesOf = (book: WorkbookData) => resource<Rule[]>(book, 'SHEET_CONDITIONAL_FORMATTING_PLUGIN')[book.sheetOrder[0]] ?? [];
const filterOf = (book: WorkbookData) => resource<any>(book, 'SHEET_FILTER_PLUGIN')[book.sheetOrder[0]];
const notesOf = (book: WorkbookData) => resource<Record<string, Record<string, any>>>(book, 'SHEET_NOTE_PLUGIN')[book.sheetOrder[0]] ?? {};
const change = (book: WorkbookData, name: string, value: unknown) => {
  book.resources = [...((book.resources ?? []) as { name: string }[]).filter((item) => item.name !== name), { name, data: JSON.stringify({ [book.sheetOrder[0]]: value }) }];
};
const sheetXml = async (bytes: ArrayBuffer) => (await JSZip.loadAsync(bytes)).file('xl/worksheets/sheet1.xml')!.async('string');
const without = (rules: Rule[]) => rules.map(({ cfId: _, ...rest }) => rest);
const priorities = (xml: string) => [...xml.matchAll(/<(?:x14:)?cfRule\b[^>]*\bpriority="(\d+)"/g)].map((match) => Number(match[1]));

const CASES: [string, string, (value: Rule['rule']) => void][] = [
  ['cell value', rule('type="cellIs" dxfId="0" priority="1" operator="greaterThan"', formula('5')), (value) => assert.deepEqual([value.subType, value.operator, value.value], ['number', 'greaterThan', 5])],
  ['between', rule('type="cellIs" dxfId="0" priority="1" operator="between"', formula('2') + formula('4')), (value) => assert.deepEqual([value.subType, value.value], ['number', [2, 4]])],
  ['cell reference', rule('type="cellIs" dxfId="0" priority="1" operator="lessThan"', formula('$C$1')), (value) => assert.deepEqual([value.subType, value.value], ['formula', '=A1<$C$1'])],
  ['text equality', rule('type="cellIs" dxfId="0" priority="1" operator="equal"', formula('"Đạt"'), 'B1:B12'), (value) => assert.deepEqual([value.subType, value.operator, value.value], ['text', 'equal', 'Đạt'])],
  ['contains text', rule('type="containsText" dxfId="1" priority="1" operator="containsText" text="Đạt"', formula('NOT(ISERROR(SEARCH("Đạt",B1)))'), 'B1:B12'), (value) => assert.deepEqual([value.subType, value.operator, value.value], ['text', 'containsText', 'Đạt'])],
  ['not contains text', rule('type="notContainsText" dxfId="1" priority="1" operator="notContains" text="Đạt"', formula('ISERROR(SEARCH("Đạt",B1))'), 'B1:B12'), (value) => assert.equal(value.operator, 'notContainsText')],
  ['begins with', rule('type="beginsWith" dxfId="1" priority="1" operator="beginsWith" text="Tr"', formula('LEFT(B1,LEN("Tr"))="Tr"'), 'B1:B12'), (value) => assert.equal(value.operator, 'beginsWith')],
  ['ends with', rule('type="endsWith" dxfId="1" priority="1" operator="endsWith" text="t"', formula('RIGHT(B1,LEN("t"))="t"'), 'B1:B12'), (value) => assert.equal(value.operator, 'endsWith')],
  ['date', rule('type="timePeriod" dxfId="2" priority="1" timePeriod="lastWeek"', formula('AND(TODAY()-ROUNDDOWN(A1,0)&gt;=(WEEKDAY(TODAY())),TODAY()-ROUNDDOWN(A1,0)&lt;(WEEKDAY(TODAY())+7))')), (value) => assert.deepEqual([value.subType, value.operator], ['timePeriod', 'lastWeek'])],
  ['blanks', rule('type="containsBlanks" dxfId="2" priority="1"', formula('LEN(TRIM(A1))=0')), (value) => assert.equal(value.operator, 'containsBlanks')],
  ['no blanks', rule('type="notContainsBlanks" dxfId="2" priority="1"', formula('LEN(TRIM(A1))&gt;0')), (value) => assert.equal(value.operator, 'notContainsBlanks')],
  ['errors', rule('type="containsErrors" dxfId="2" priority="1"', formula('ISERROR(A1)')), (value) => assert.equal(value.operator, 'containsErrors')],
  ['no errors', rule('type="notContainsErrors" dxfId="2" priority="1"', formula('NOT(ISERROR(A1))')), (value) => assert.equal(value.operator, 'notContainsErrors')],
  ['duplicates', rule('type="duplicateValues" dxfId="2" priority="1"'), (value) => assert.equal(value.subType, 'duplicateValues')],
  ['unique', rule('type="uniqueValues" dxfId="2" priority="1"'), (value) => assert.equal(value.subType, 'uniqueValues')],
  ['top percent', rule('type="top10" dxfId="2" priority="1" percent="1" rank="20"'), (value) => assert.deepEqual([value.subType, value.isPercent, value.isBottom, value.value], ['rank', true, false, 20])],
  ['bottom', rule('type="top10" dxfId="2" priority="1" bottom="1" rank="3"'), (value) => assert.deepEqual([value.isPercent, value.isBottom, value.value], [false, true, 3])],
  ['bottom longer than the list', rule('type="top10" dxfId="2" priority="1" bottom="1" rank="30"'), (value) => assert.equal(value.value, '=AND(ISNUMBER(A1),A1<=SMALL(($A$1:$A$12),MIN(30,COUNT($A$1:$A$12))))')],
  ['above average', rule('type="aboveAverage" dxfId="2" priority="1"'), (value) => assert.deepEqual([value.subType, value.operator], ['average', 'greaterThan'])],
  ['below or equal average', rule('type="aboveAverage" dxfId="2" priority="1" aboveAverage="0" equalAverage="1"'), (value) => assert.equal(value.operator, 'lessThanOrEqual')],
  ['standard deviation', rule('type="aboveAverage" dxfId="2" priority="1" stdDev="1"'), (value) => assert.equal(value.value, '=AND(ISNUMBER(A1),A1>AVERAGE($A$1:$A$12)+1*STDEV.P($A$1:$A$12))')],
  ['formula', rule('type="expression" dxfId="0" priority="1" stopIfTrue="1"', formula('MOD(ROW($A1),2)=0'), 'A1:B12'), (value) => assert.deepEqual([value.subType, value.value], ['formula', '=MOD(ROW($A1),2)=0'])],
  ['two colours', rule('type="colorScale" priority="1"', '<colorScale><cfvo type="min"/><cfvo type="max"/><color rgb="FFFFFFFF"/><color theme="4"/></colorScale>'), (value) => assert.deepEqual(value.config.map((item: any) => [item.color, item.value.type]), [['#FFFFFF', 'min'], ['#4472C4', 'max']])],
  ['three colours', rule('type="colorScale" priority="1"', '<colorScale><cfvo type="num" val="1"/><cfvo type="percentile" val="50"/><cfvo type="formula" val="$C$1"/><color rgb="FFF8696B"/><color rgb="FFFFEB84"/><color rgb="FF63BE7B"/></colorScale>'), (value) => assert.deepEqual(value.config.map((item: any) => item.value), [{ type: 'num', value: 1 }, { type: 'percentile', value: 50 }, { type: 'formula', value: '=$C$1' }])],
  ['plain data bar', rule('type="dataBar" priority="1"', '<dataBar showValue="0"><cfvo type="min"/><cfvo type="max"/><color rgb="FF638EC6"/></dataBar>'), (value) => assert.deepEqual([value.isShowValue, value.config.positiveColor, value.config.isGradient], [false, '#638EC6', true])],
  ['icons', rule('type="iconSet" priority="1"', '<iconSet iconSet="3Arrows"><cfvo type="percent" val="0"/><cfvo type="percent" val="33"/><cfvo type="num" val="7" gte="0"/></iconSet>'), (value) => assert.deepEqual(value.config.map((item: any) => [item.iconType, item.iconId, item.operator, item.value.value]), [['3Arrows', '0', 'greaterThan', 7], ['3Arrows', '1', 'greaterThanOrEqual', 33], ['3Arrows', '2', 'greaterThanOrEqual', 0]])],
  ['reversed icons', rule('type="iconSet" priority="1"', '<iconSet iconSet="3Flags" reverse="1"><cfvo type="percent" val="0"/><cfvo type="percent" val="33"/><cfvo type="percent" val="67"/></iconSet>'), (value) => assert.deepEqual(value.config.map((item: any) => item.iconId), ['2', '1', '0'])],
  ['rating icons', rule('type="iconSet" priority="1"', '<iconSet iconSet="5Rating"><cfvo type="percent" val="0"/><cfvo type="percent" val="20"/><cfvo type="percent" val="40"/><cfvo type="percent" val="60"/><cfvo type="percent" val="80"/></iconSet>'), (value) => assert.deepEqual(value.config.map((item: any) => item.iconId), ['4', '3', '2', '1', '0'])],
];

for (const [name, xml, check] of CASES) {
  test(`conditional format ${name}: read, kept as is, regenerated and read again`, async () => {
    const book = await readSpreadsheet(await build({ rows: numbers, tail: xml }), 'a.xlsx');
    const [item, ...rest] = rulesOf(book);
    assert.equal(rest.length, 0);
    check(item.rule);
    const saved = await sheetXml(await writeWorkbookXlsx(book));
    assert.ok(saved.includes(/<cfRule\b[\s\S]*<\/cfRule>/.exec(xml)![0].replace('theme="4"', 'rgb="FF4472C4"')), saved.slice(saved.indexOf('<conditionalFormatting')));
    assert.equal(saved.match(/<cfRule\b/g)!.length, 1);
    change(book, 'SHEET_CONDITIONAL_FORMATTING_PLUGIN', [{ ...item, cfId: 'fresh' }]);
    const generated = await writeWorkbookXlsx(book);
    assert.equal((await sheetXml(generated)).match(/<cfRule\b/g)!.length, 1);
    assert.deepEqual(without(rulesOf(await readSpreadsheet(generated, 'a.xlsx'))), without([item]));
  });
}

test('differential styles become grid styles and survive an edit with their number format', async () => {
  const book = await readSpreadsheet(await build({ rows: numbers, tail: rule('type="cellIs" dxfId="0" priority="1" operator="greaterThan"', formula('5')) + rule('type="cellIs" dxfId="1" priority="2" operator="lessThan"', formula('3')) }), 'a.xlsx');
  const [first, second] = rulesOf(book);
  assert.deepEqual(first.rule.style, { bl: 1, it: 0, cl: { rgb: '#9C0006' }, bg: { rgb: '#FFC7CE' }, bd: { l: { s: 1, cl: { rgb: '#00B050' } }, b: { s: 7, cl: { rgb: '#0000FF' } } } });
  assert.deepEqual([second.rule.style.st, second.rule.style.ul], [{ s: 1 }, { s: 1 }]);
  assert.match(second.rule.style.cl.rgb, /^#2F5[45]9[67]$/);
  first.rule.style.bg.rgb = '#00FF00';
  change(book, 'SHEET_CONDITIONAL_FORMATTING_PLUGIN', [first, second]);
  const bytes = await writeWorkbookXlsx(book);
  const styles = await (await JSZip.loadAsync(bytes)).file('xl/styles.xml')!.async('string');
  assert.match(styles, /<dxf><font><b\/><i val="0"\/><color rgb="FF9C0006"\/><\/font><numFmt numFmtId="170" formatCode="0\.0%"\/><fill>.*?FF00FF00.*?<\/fill><border><left style="thin">/);
  assert.deepEqual(rulesOf(await readSpreadsheet(bytes, 'a.xlsx')).map((item) => item.rule.style), [first.rule.style, second.rule.style]);
});

const guid = '{11111111-2222-3333-4444-555555555555}';
const extended = (attributes: string, body: string, sqref: string) => `<x14:conditionalFormatting xmlns:xm="${XM}"><x14:cfRule ${attributes}>${body}</x14:cfRule><xm:sqref>${sqref}</xm:sqref></x14:conditionalFormatting>`;
const limit = (type: string, value: string) => `<x14:cfvo type="${type}"><xm:f>${value}</xm:f></x14:cfvo>`;
const barTail = `${rule('type="dataBar" priority="1"', `<dataBar><cfvo type="min"/><cfvo type="max"/><color rgb="FF638EC6"/></dataBar><extLst><ext xmlns:x14="${X14}" uri="{B025F937-C7B1-47D3-B67F-A62EFF666E3E}"><x14:id>${guid}</x14:id></ext></extLst>`)}`
  + `<extLst><ext xmlns:x14="${X14}" uri="{78C0D931-6437-407d-A8EE-F0AAD7539E65}"><x14:conditionalFormattings>${[
    extended(`type="dataBar" id="${guid}"`, '<x14:dataBar minLength="0" maxLength="100" gradient="0"><x14:cfvo type="autoMin"/><x14:cfvo type="autoMax"/><x14:negativeFillColor rgb="FFFF0000"/><x14:axisColor rgb="FF000000"/></x14:dataBar>', 'A1:A12'),
    extended('type="iconSet" priority="2" id="{22222222-2222-3333-4444-555555555555}"', `<x14:iconSet iconSet="3Stars">${limit('percent', '0')}${limit('percent', '33')}${limit('percent', '67')}</x14:iconSet>`, 'B1:B12'),
    extended('type="iconSet" priority="3" id="{33333333-2222-3333-4444-555555555555}"', `<x14:iconSet iconSet="3Arrows" custom="1">${limit('percent', '0')}${limit('num', '4')}${limit('num', '8')}<x14:cfIcon iconSet="NoIcons" iconId="0"/><x14:cfIcon iconSet="3Flags" iconId="1"/><x14:cfIcon iconSet="4Rating" iconId="3"/></x14:iconSet>`, 'A1:A12'),
    extended('type="expression" priority="4" id="{44444444-2222-3333-4444-555555555555}"', '<xm:f>S!$A1&gt;2</xm:f><x14:dxf><font><b/></font></x14:dxf>', 'A1:A12'),
  ].join('')}</x14:conditionalFormattings></ext></extLst>`;

test('Excel 2010 rules: solid bars, stars, custom icons and rules in the extension list', async () => {
  const book = await readSpreadsheet(await build({ rows: numbers, tail: barTail }), 'a.xlsx');
  const rules = rulesOf(book);
  assert.deepEqual(rules.map((item) => item.rule.type), ['dataBar', 'iconSet', 'iconSet', 'highlightCell']);
  assert.deepEqual(rules[0].rule.config, { min: { type: 'formula', value: '=MIN(0,$A$1:$A$12)' }, max: { type: 'formula', value: '=MAX(0,$A$1:$A$12)' }, isGradient: false, positiveColor: '#638EC6', nativeColor: '#FF0000' });
  assert.deepEqual(rules[1].rule.config.map((item: any) => [item.iconType, item.iconId]), [['3Stars', '0'], ['3Stars', '1'], ['3Stars', '2']]);
  assert.deepEqual(rules[2].rule.config.map((item: any) => [item.iconType, item.iconId]), [['4Rating', '3'], ['3Flags', '1'], ['EMPTY_ICON_TYPE', '']]);
  assert.equal(rules[3].rule.style.bl, 1);
  const saved = await sheetXml(await writeWorkbookXlsx(book));
  assert.equal(saved.match(/<x14:cfRule\b/g)!.length, 4);
  assert.equal(saved.match(/<cfRule\b/g)!.length, 1);
  change(book, 'SHEET_CONDITIONAL_FORMATTING_PLUGIN', rules.map((item, index) => ({ ...item, cfId: `n${index}` })));
  const generated = await writeWorkbookXlsx(book);
  const xml = await sheetXml(generated);
  assert.equal(xml.match(/<x14:conditionalFormattings>/g)!.length, 1);
  assert.deepEqual(without(rulesOf(await readSpreadsheet(generated, 'a.xlsx'))), without(rules));
});

test('rule order, stopIfTrue, deletion, addition and rules the grid cannot model', async () => {
  const unknown = rule('type="iconSet" priority="2"', '<iconSet iconSet="3Arrows"><cfvo type="percent" val="0"/><cfvo type="percentile" val="$C$1"/><cfvo type="percent" val="67"/></iconSet>');
  const tail = rule('type="cellIs" dxfId="0" priority="3" operator="greaterThan"', formula('5')) + unknown + rule('type="cellIs" dxfId="2" priority="1" stopIfTrue="1" operator="greaterThan"', formula('9'));
  const book = await readSpreadsheet(await build({ rows: numbers, tail }), 'a.xlsx');
  const rules = rulesOf(book);
  assert.deepEqual(rules.map((item) => [item.rule.value, item.stopIfTrue]), [[9, true], [5, false]]);
  assert.deepEqual(priorities(await sheetXml(await writeWorkbookXlsx(book))), [3, 2, 1]);
  change(book, 'SHEET_CONDITIONAL_FORMATTING_PLUGIN', [{ ...rules[1], cfId: 'new', rule: { ...rules[1].rule, value: 1 } }, rules[1]]);
  const xml = await sheetXml(await writeWorkbookXlsx(book));
  assert.deepEqual(priorities(xml), [1, 2, 3]);
  assert.deepEqual([...xml.matchAll(/<formula>([^<]*)<\/formula>/g)].map((match) => match[1]), ['1', '5']);
  assert.ok(xml.includes('percentile'));
  change(book, 'SHEET_CONDITIONAL_FORMATTING_PLUGIN', []);
  const cleared = await sheetXml(await writeWorkbookXlsx(book));
  assert.equal(cleared.match(/<cfRule\b/g)!.length, 1);
  assert.ok(cleared.includes('percentile'));
  book.resources = (book.resources as { name: string; data: string }[]).map((item) => ({ ...item, data: '' }));
  assert.equal(await sheetXml(await writeWorkbookXlsx(book)), cleared);
});

test('duplicate priorities, moved ranges and case differences', async () => {
  const tail = rule('type="cellIs" dxfId="0" priority="1" operator="greaterThan"', formula('5')) + rule('type="duplicateValues" dxfId="2" priority="1"') + rule('type="containsText" dxfId="1" priority="1" operator="containsText" text="đạt"', formula('NOT(ISERROR(SEARCH("đạt",B1)))'), 'B1:B12');
  const book = await readSpreadsheet(await build({ rows: numbers, tail }), 'a.xlsx');
  const rules = rulesOf(book);
  assert.equal(new Set(rules.map((item) => item.cfId)).size, 3);
  assert.equal(rules[2].rule.value, '=NOT(ISERROR(SEARCH("đạt",B1)))');
  rules[1].ranges = [{ startRow: 0, endRow: 4, startColumn: 0, endColumn: 0 }];
  change(book, 'SHEET_CONDITIONAL_FORMATTING_PLUGIN', rules);
  const xml = await sheetXml(await writeWorkbookXlsx(book));
  assert.deepEqual(priorities(xml), [1, 2, 3]);
  assert.match(xml, /<conditionalFormatting sqref="A1:A5"><cfRule type="duplicateValues"/);
  assert.ok(xml.includes('type="containsText"'));
});

test('a workbook saved before rules were displayed keeps its source rules and adds the app rules', async () => {
  const book = await readSpreadsheet(await build({ rows: numbers, tail: rule('type="cellIs" dxfId="0" priority="1" operator="greaterThan"', formula('5')) }), 'a.xlsx');
  const [item] = rulesOf(book);
  delete book.sourcePackage!.displayed;
  change(book, 'SHEET_CONDITIONAL_FORMATTING_PLUGIN', [{ ...item, cfId: 'app', rule: { ...item.rule, value: 7 } }]);
  const xml = await sheetXml(await writeWorkbookXlsx(book));
  assert.deepEqual([...xml.matchAll(/<formula>([^<]*)<\/formula>/g)].map((match) => match[1]), ['7', '5']);
});

const filterRows = ['Tên', 'An', 'Bình', 'An', 'Chi'].map((name, index) => `<row r="${index + 1}"${index === 2 || index === 4 ? ' hidden="1"' : ''}><c r="A${index + 1}" t="inlineStr"><is><t>${name}</t></is></c><c r="B${index + 1}"><v>${index * 1.5}</v></c></row>`).join('');

test('filters show their buttons and hidden rows, and return unchanged', async () => {
  const filter = '<autoFilter ref="A1:B5"><filterColumn colId="0"><filters><filter val="An"/></filters></filterColumn><filterColumn colId="1" hiddenButton="1"/><sortState ref="A2:B5"><sortCondition ref="A1:A5"/></sortState></autoFilter>';
  const book = await readSpreadsheet(await build({ rows: filterRows, tail: filter }), 'a.xlsx');
  const model = filterOf(book);
  assert.deepEqual(model, { ref: { startRow: 0, endRow: 4, startColumn: 0, endColumn: 1 }, filterColumns: [{ colId: 0, filters: { filters: ['An'] } }], cachedFilteredOut: [2, 4] });
  const id = book.sheetOrder[0];
  assert.equal(book.sheets[id].rowData[2].hd, 1);
  const shown = withoutFilteredRowFlags(book);
  assert.equal(shown.sheets[id].rowData[2].hd, 0);
  assert.equal(withFilteredRowsHidden(shown).sheets[id].rowData[4].hd, 1);
  const xml = await sheetXml(await writeWorkbookXlsx(shown));
  assert.ok(xml.includes(filter), xml);
  assert.equal(xml.match(/<row\b[^>]*hidden="1"/g)!.length, 2);
  assert.match(xml, /filterMode="1"/);
  change(shown, 'SHEET_FILTER_PLUGIN', { ...model, filterColumns: [], cachedFilteredOut: [] });
  const open = await sheetXml(await writeWorkbookXlsx(shown));
  assert.match(open, /<autoFilter ref="A1:B5"><filterColumn colId="1" hiddenButton="1"\/>/);
  assert.doesNotMatch(open, /<row\b[^>]*hidden="1"/);
  shown.resources = [{ name: 'SHEET_FILTER_PLUGIN', data: '{}' }];
  const removed = await writeWorkbookXlsx(shown);
  assert.doesNotMatch(await sheetXml(removed), /<autoFilter/);
  assert.doesNotMatch(await (await JSZip.loadAsync(removed)).file('xl/workbook.xml')!.async('string'), /_FilterDatabase/);
});

test('filters Univer has no criterion for are shown as the visible values and stay as they were', async () => {
  for (const criterion of ['<top10 val="2" filterVal="1.5"/>', '<dynamicFilter type="aboveAverage" val="3"/>', '<filters><dateGroupItem year="2026" dateTimeGrouping="year"/></filters>']) {
    const filter = `<autoFilter ref="A1:B5"><filterColumn colId="1">${criterion}</filterColumn></autoFilter>`;
    const book = await readSpreadsheet(await build({ rows: filterRows, tail: filter }), 'a.xlsx');
    assert.deepEqual(filterOf(book).filterColumns, [{ colId: 1, filters: { filters: ['1,5', '4,5'] } }]);
    assert.ok((await sheetXml(await writeWorkbookXlsx(book))).includes(filter));
  }
  const custom = await readSpreadsheet(await build({ rows: filterRows, tail: '<autoFilter ref="A1:B5"><filterColumn colId="0"><colorFilter dxfId="2"/></filterColumn><filterColumn colId="1"><customFilters and="1"><customFilter operator="greaterThan" val="1"/><customFilter operator="lessThan" val="5"/></customFilters></filterColumn></autoFilter>' }), 'a.xlsx');
  const model = filterOf(custom);
  assert.deepEqual(model.filterColumns, [{ colId: 0, colorFilters: { cellFillColors: ['#FFFF00'] } }, { colId: 1, customFilters: { and: 1, customFilters: [{ val: 1, operator: 'greaterThan' }, { val: 5, operator: 'lessThan' }] } }]);
  model.filterColumns = [{ colId: 0, colorFilters: { cellFillColors: ['#00FF00'] } }];
  change(custom, 'SHEET_FILTER_PLUGIN', model);
  const again = await readSpreadsheet(await writeWorkbookXlsx(custom), 'a.xlsx');
  assert.deepEqual(filterOf(again).filterColumns, model.filterColumns);
});

test('the filter of an Excel table is shown and written back into the table', async () => {
  const table = `<table xmlns="${MAIN}" id="1" name="Bang" displayName="Bang" ref="A1:B5" totalsRowShown="0"><autoFilter ref="A1:B5"><filterColumn colId="0"><filters><filter val="An"/></filters></filterColumn></autoFilter><tableColumns count="2"><tableColumn id="1" name="Tên"/><tableColumn id="2" name="0"/></tableColumns></table>`;
  const book = await readSpreadsheet(await build({
    rows: filterRows,
    tail: '<tableParts count="1"><tablePart r:id="rId5"/></tableParts>',
    relationships: `<Relationship Id="rId5" Type="${REL}/table" Target="../tables/table1.xml"/>`,
    parts: { 'xl/tables/table1.xml': table },
    types: '<Override PartName="/xl/tables/table1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.table+xml"/>',
  }), 'a.xlsx');
  const model = filterOf(book);
  assert.deepEqual(model.cachedFilteredOut, [2, 4]);
  change(book, 'SHEET_FILTER_PLUGIN', { ...model, filterColumns: [{ colId: 0, filters: { filters: ['Chi'] } }], cachedFilteredOut: [1, 2, 3] });
  const zip = await JSZip.loadAsync(await writeWorkbookXlsx(withoutFilteredRowFlags(book)));
  const written = await zip.file(/^xl\/tables\//)[0].async('string');
  assert.match(written, /<autoFilter ref="A1:B5"><filterColumn colId="0"><filters><filter val="Chi"\/>/);
  assert.doesNotMatch(await zip.file('xl/worksheets/sheet1.xml')!.async('string'), /<autoFilter/);
});

const VML = `<xml xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel">${[[1, 0], [2, 1], [3, 0]].map(([row, column], index) => `<v:shape id="_x0000_s${1025 + index}" type="#_x0000_t202" style='position:absolute;width:150pt;height:60pt;visibility:hidden'><x:ClientData ObjectType="Note"><x:Anchor>1, 15, 0, 2, 3, 15, 4, 1</x:Anchor>${index === 1 ? '<x:Visible/>' : ''}<x:Row>${row}</x:Row><x:Column>${column}</x:Column></x:ClientData></v:shape>`).join('')}</xml>`;
const COMMENTS = `<comments xmlns="${MAIN}"><authors><author>Lan</author></authors><commentList><comment ref="A2" authorId="0"><text><r><rPr><b/></rPr><t>Lan:</t></r><r><t xml:space="preserve">
Kiểm lại số</t></r></text></comment><comment ref="B3" authorId="0"><text><t>Hiện sẵn</t></text></comment><comment ref="A4" authorId="0"><text><t>[Threaded comment] legacy</t></text></comment></commentList></comments>`;

test('notes keep text, size and visibility; edits and deletions reach the file', async () => {
  const book = await readSpreadsheet(await build({
    rows: numbers,
    tail: '<legacyDrawing r:id="rId2"/>',
    relationships: `<Relationship Id="rId1" Type="${REL}/comments" Target="../comments1.xml"/><Relationship Id="rId2" Type="${REL}/vmlDrawing" Target="../drawings/vmlDrawing1.vml"/><Relationship Id="rId3" Type="http://schemas.microsoft.com/office/2017/10/relationships/threadedComment" Target="../threadedComments/threadedComment1.xml"/>`,
    workbookLinks: '<Relationship Id="rId9" Type="http://schemas.microsoft.com/office/2017/10/relationships/person" Target="persons/person.xml"/>',
    parts: { 'xl/comments1.xml': COMMENTS, 'xl/drawings/vmlDrawing1.vml': VML, 'xl/persons/person.xml': '<personList><person displayName="Minh" id="{P}"/></personList>', 'xl/threadedComments/threadedComment1.xml': '<ThreadedComments><threadedComment ref="A4" personId="{P}" id="{1}"><text>Đã xong?</text></threadedComment><threadedComment ref="A4" personId="{P}" id="{2}" parentId="{1}"><text>Rồi</text></threadedComment></ThreadedComments>' },
    types: '<Override PartName="/xl/comments1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.comments+xml"/><Override PartName="/xl/threadedComments/threadedComment1.xml" ContentType="application/vnd.ms-excel.threadedcomments+xml"/>',
  }), 'a.xlsx');
  const notes = notesOf(book);
  assert.deepEqual([notes[1][0].note, notes[1][0].width, notes[1][0].height, notes[1][0].show], ['Lan:\nKiểm lại số', 200, 80, false]);
  assert.equal(notes[2][1].show, true);
  assert.equal(notes[3][0].note, 'Minh: Đã xong?\nMinh: Rồi');
  const parts = async (bytes: ArrayBuffer) => {
    const zip = await JSZip.loadAsync(bytes);
    const read = async (pattern: RegExp) => (await zip.file(pattern)[0]?.async('string')) ?? '';
    return { comments: await read(/^xl\/comments/), vml: await read(/\.vml$/), threads: await read(/threadedComment/) };
  };
  const same = await parts(await writeWorkbookXlsx(book));
  assert.ok(same.comments.includes('<b/>') && same.comments.includes('[Threaded comment] legacy'));
  assert.equal(same.comments.match(/<comment\b/g)!.length, 3);
  assert.equal(same.vml, VML);
  notes[1][0].note = 'Sửa rồi';
  notes[2][1].show = false;
  notes[2][1].width = 320;
  delete notes[3];
  change(book, 'SHEET_NOTE_PLUGIN', notes);
  const bytes = await writeWorkbookXlsx(book);
  const edited = await parts(bytes);
  assert.equal(edited.comments.match(/<comment\b/g)!.length, 2);
  assert.equal(edited.threads, '');
  assert.equal(edited.vml.match(/<v:shape\b/g)!.length, 2);
  const again = notesOf(await readSpreadsheet(bytes, 'a.xlsx'));
  assert.deepEqual([again[1][0].note, again[2][1].show, again[2][1].width, again[3]], ['Sửa rồi', false, 320, undefined]);
  book.resources = (book.resources as { name: string; data: string }[]).map((item) => ({ ...item, data: '' }));
  assert.ok(!/<comment\b/.test((await parts(await writeWorkbookXlsx(book))).comments));
});

test('many rules are read quickly', async () => {
  const tail = Array.from({ length: 2000 }, (_, index) => rule(`type="${index % 2 ? 'cellIs' : 'expression'}" dxfId="${index % 3}" priority="${index + 1}"${index % 2 ? ' operator="greaterThan"' : ''}`, formula(index % 2 ? String(index) : `$A1=${index}`))).join('');
  const bytes = await build({ rows: numbers, tail });
  const start = performance.now();
  const book = await readSpreadsheet(bytes, 'a.xlsx');
  const read = performance.now() - start;
  assert.equal(rulesOf(book).length, 2000);
  const saved = await sheetXml(await writeWorkbookXlsx(book));
  assert.equal(saved.match(/<cfRule\b/g)!.length, 2000);
  assert.ok(read < 5000, `read ${read}`);
});
