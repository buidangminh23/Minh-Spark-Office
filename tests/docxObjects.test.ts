import assert from 'node:assert/strict';
import test from 'node:test';
import { DOMParser } from '@xmldom/xmldom';
import JSZip from 'jszip';
import { getSchema } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { Node as PMNode } from '@tiptap/pm/model';
import { EditorState } from '@tiptap/pm/state';
import { CHART, DRAWING, POINTS, chartData, chartGroup, diagramData, diagramGroup, diagramRef, frame, group, holding, objectDocument, shape, single, standalone, text } from './docxObjectFixtures.ts';

const proto: any = Object.getPrototypeOf(new DOMParser().parseFromString('<a/>', 'application/xml').documentElement);
Object.defineProperty(proto, 'children', { get() { return Array.from(this.childNodes).filter((n: any) => n.nodeType === 1); }, configurable: true });
Object.defineProperty(proto, 'parentElement', { get() { return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null; }, configurable: true });
const originalNS = proto.getAttributeNS;
proto.getAttributeNS = function (ns: string, name: string) { return this.hasAttributeNS(ns, name) ? originalNS.call(this, ns, name) : null; };
const originalAttr = proto.getAttribute;
proto.getAttribute = function (name: string) { return this.hasAttribute(name) ? originalAttr.call(this, name) : null; };
class QuietParser extends DOMParser { constructor() { super({ onError: () => undefined } as any); } }
Object.assign(globalThis, { DOMParser: QuietParser });
const { importDocxFull } = await import('../src/lib/docxImport.ts');
const { exportDocx } = await import('../src/lib/docxConvert.ts');
const { hostShapes, isShapeObject, readArea, shapeAttributes, shapeOf } = await import('../src/lib/docShapeBlocks.ts');
const { shapeScene } = await import('../src/lib/docShapes.ts');
const { mergeDocument, stampDocBlocks } = await import('../src/lib/docxPreserve.ts');
const { shapesAsPictures } = await import('../src/lib/docShapePictures.ts');
const { chartInfo } = await import('../src/lib/docxChart.ts');
const { chartCountsByFormula, chartProblem: problemOf, chartTable, chartWorkbook, draftFromTable, writeChart: writtenChart } = await import('../src/lib/docxChartEdit.ts');
const { openChartBook } = await import('../src/lib/docxChartBook.ts');
const { dateSerial, dateText, isDateFormat } = await import('../src/lib/docxChartDates.ts');
const { chartNumber } = await import('../src/editors/doc/insertCharts.ts');
const { TextBox } = await import('../src/editors/doc/extensionsExtra.ts');
const { ShapeGroup, commitShape, movedShape, resizedShape, shapeSpec } = await import('../src/editors/doc/shapeBoxes.ts');
const { copiedShapeText } = await import('../src/editors/doc/shapeClipboard.ts');

const page: any = { size: 'A4', orientation: 'portrait', margins: { top: 96, right: 96, bottom: 96, left: 96 }, header: '', footer: '', pageNumbers: false, fontFamily: 'Calibri', fontSize: 11, lineHeight: 1.15 };
const schema = getSchema([StarterKit, TextBox, ShapeGroup]);

const toJson = (html: string): any => {
  const source = new DOMParser().parseFromString(`<root>${html.replace(/<(img|br)\b((?:[^>"]|"[^"]*")*?)\/?>/g, '<$1$2/>')}</root>`, 'application/xml');
  const styleOf = (node: any) => Object.fromEntries((node.getAttribute('style') ?? '').split(';').filter((item: string) => item.includes(':')).map((item: string) => item.split(/:(.*)/s).slice(0, 2).map((part) => part.trim())));
  const walk = (node: any, marks: any[]): any[] => {
    if (node.nodeType === 3) return node.data ? [{ type: 'text', text: node.data, ...(marks.length ? { marks } : {}) }] : [];
    const kind = { strong: 'bold', em: 'italic', u: 'underline' }[node.localName as string];
    const style = styleOf(node);
    const own = (name: string) => node.getAttribute(name);
    const next = kind ? [...marks, { type: kind }] : node.localName === 'span' ? [...marks, { type: 'textStyle', attrs: { fontSize: style['font-size'] ?? null, color: style.color ?? null } }] : marks;
    const inner = Array.from(node.childNodes).flatMap((item: any) => walk(item, next));
    const content = inner.length ? { content: inner } : {};
    if (node.localName === 'div') return [{ type: own('data-shape-group') ? 'shapeGroup' : 'textBox', attrs: { wordShape: own('data-word-shape'), ...(own('data-word-objects') ? { wordObjects: own('data-word-objects') } : {}) }, ...content }];
    if (node.localName === 'p') return [{ type: 'paragraph', attrs: { textAlign: style['text-align'] ?? null }, ...content }];
    if (node.localName === 'li') return [{ type: 'listItem', ...content }];
    if (node.localName === 'ul') return [{ type: 'bulletList', ...content }];
    if (node.localName === 'br') return [{ type: 'hardBreak' }];
    if (node.localName === 'img') return [{ type: 'image', attrs: { src: own('src'), alt: own('alt') } }];
    return inner;
  };
  return { type: 'doc', content: Array.from((source.documentElement as any).childNodes).flatMap((item: any) => walk(item, [])) };
};
const unstyled = (node: any): any => ({ ...node, ...(node.marks ? { marks: node.marks.filter((mark: any) => mark.type !== 'textStyle') } : {}), ...(node.content ? { content: node.content.map(unstyled) } : {}) });
const accepted = (json: any) => PMNode.fromJSON(schema, unstyled(json)).check();
const open = async (bytes: Uint8Array) => toJson((await importDocxFull(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer)).html);
const save = async (json: any) => new Uint8Array(await (await exportDocx(json, page, 'T')).arrayBuffer());
type Chart = NonNullable<NonNullable<ReturnType<typeof shapeOf>>['objects']>[string];
type Draft = NonNullable<ReturnType<typeof chartInfo>>['draft'];
const chartProblem = async (object: Chart, next: Draft) => problemOf(object, next, await openChartBook(chartWorkbook(object)));
const writeChart = async (object: Chart, next: Draft) => writtenChart(object, next, await openChartBook(chartWorkbook(object)));
const textOf = (node: any): string => node.text ?? (node.content ?? []).map(textOf).join('');
const kinds = (json: any) => json.content.map((node: any) => `${node.type}:${textOf(node)}`);
const read = async (bytes: Uint8Array, path: string) => (await JSZip.loadAsync(bytes)).file(path)?.async('string');
const names = async (bytes: Uint8Array, start: string) => Object.keys((await JSZip.loadAsync(bytes)).files).filter((name) => name.startsWith(start) && !name.endsWith('/') && !name.includes('_rels')).sort();
const merged = async (original: Uint8Array, blocks: any, json: any) => mergeDocument(original, await save(json), blocks, json.content);
const memberOf = (node: any, words: string) => node.content.find((item: any) => textOf(item) === words);
const setText = (node: any, value: string) => {
  const first = (item: any): any => (item.type === 'text' ? item : item.content?.map(first).find(Boolean));
  first(node).text = value;
};

async function linked(bytes: Uint8Array) {
  const zip = await JSZip.loadAsync(bytes);
  const documentXml = await zip.file('word/document.xml')!.async('string');
  const rels = new Map([...(await zip.file('word/_rels/document.xml.rels')!.async('string')).matchAll(/<Relationship\b[^>]*>/g)].map(([tag]) => [/\bId="([^"]*)"/.exec(tag)![1], /\bTarget="([^"]*)"/.exec(tag)![1]]));
  const types = await zip.file('[Content_Types].xml')!.async('string');
  const part = async (id: string) => {
    const target = rels.get(id);
    assert.ok(target, id);
    const path = target.startsWith('/') ? target.slice(1) : `word/${target}`;
    assert.ok(zip.file(path), `${id} -> ${target}`);
    assert.ok(types.includes(`PartName="/${path}"`), path);
    return zip.file(path)!.async('string');
  };
  const charts = await Promise.all([...documentXml.matchAll(/<c:chart\b[^>]*r:id="([^"]+)"/g)].map(([, id]) => part(id)));
  const diagrams = await Promise.all([...documentXml.matchAll(/<dgm:relIds\b[^>]*>/g)].map(async ([tag]) => {
    const [dm, lo, qs, cs] = ['dm', 'lo', 'qs', 'cs'].map((name) => new RegExp(`r:${name}="([^"]+)"`).exec(tag)![1]);
    const data = await part(dm);
    return { data, drawing: await part(/relId="([^"]+)"/.exec(data)![1]), rest: await Promise.all([lo, qs, cs].map(part)) };
  }));
  return { documentXml, charts, diagrams };
}

const wordsIn = (xml: string) => [...xml.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map((match) => match[1]).join('|');
const pointText = (data: string, id: string) => wordsIn(data.slice(data.indexOf(`<dgm:pt modelId="${id}"`)).split('</dgm:pt>')[0]);
const drawnShape = (drawing: string, id: string) => drawing.slice(drawing.indexOf(`<dsp:sp modelId="${id}"`)).split('</dsp:sp>')[0];

test('a group with a chart opens as shapes beside a live chart', async () => {
  const json = await open(await objectDocument(text('Before') + holding(chartGroup()) + text('After')));
  assert.deepEqual(kinds(json), ['paragraph:Before', 'shapeGroup:Beside', 'paragraph:After']);
  accepted(json);
  const model = shapeOf(json.content[1].attrs)!;
  const { art, charts } = shapeScene(model);
  assert.deepEqual(charts.map((item) => [item.key, Math.round(item.left), Math.round(item.width)]), [['o1', 178, 388]]);
  const svg = decodeURIComponent(art!.src);
  assert.match(svg, /Year &amp; result/);
  assert.match(svg, /fill="#4472C4"/);
  setText(json.content[1], 'Changed');
  const saved = await save(json);
  const { documentXml, charts: kept } = await linked(saved);
  assert.deepEqual(kept, [CHART]);
  assert.match(documentXml, /<wpg:graphicFrame><wpg:cNvPr [^>]*\/><wpg:cNvFrPr\/><wpg:xfrm><a:off x="1700000" y="0"\/><a:ext cx="3700000" cy="2700000"\/><\/wpg:xfrm><a:graphic/);
  assert.equal((await names(saved, 'word/embeddings/')).length, 1);
  const again = await open(saved);
  assert.deepEqual(kinds(again), ['paragraph:Before', 'shapeGroup:Changed', 'paragraph:After']);
});

test('standalone charts are live objects and chart groups without words open too', async () => {
  const json = await open(await objectDocument(holding(standalone(chartData(), 5486400, 3200400, 'Chart 1')) + holding(group(frame(chartData(), 0, 0, 5400000, 2700000)))));
  assert.deepEqual(kinds(json), ['shapeGroup:', 'shapeGroup:']);
  accepted(json);
  const resized = resizedShape(shapeOf(json.content[0].attrs)!, 288, 168);
  assert.deepEqual(shapeScene(resized).charts.map((item) => [Math.round(item.width), Math.round(item.height)]), [[288, 168]]);
  Object.assign(json.content[0].attrs, shapeAttributes(resized));
  const saved = await save(json);
  const { documentXml, charts } = await linked(saved);
  assert.deepEqual(charts, [CHART, CHART]);
  assert.match(documentXml, /<w:drawing><wp:inline[^>]*><wp:extent cx="2743200" cy="1600200"\/>/);
  assert.equal((await names(saved, 'word/charts/')).filter((name) => /chart[^/]*\.xml$/.test(name) && !/style|color/.test(name)).length, 2);
});

test('chart data edits reach the chart part, the embedded workbook and its table', async () => {
  const json = await open(await objectDocument(holding(chartGroup())));
  const model = shapeOf(json.content[0].attrs)!;
  const object = model.objects!.o1;
  const { draft, editable } = chartInfo(object)!;
  assert.ok(editable);
  assert.equal(chartTable(draft), '; Sales; Costs\nQ1; 10; 4\nQ2; 20; 8.5\nQ3; 30; 12');
  assert.deepEqual(draftFromTable(draft, draft.title, chartTable(draft), chartNumber), draft);
  assert.equal(await writeChart(object, draft), object);
  const next = draftFromTable(draft, 'New <title>', '; Income; Costs\nSpring; 11,5; 4\nQ2; 20; \nQ3; 30; 12', chartNumber);
  assert.equal(await chartProblem(object, next), null);
  Object.assign(json.content[0].attrs, shapeAttributes({ ...model, objects: { o1: await writeChart(object, next) } }));
  const saved = await save(json);
  const { charts: [chart] } = await linked(saved);
  assert.match(chart, /<a:pPr><a:defRPr sz="1400"\/><\/a:pPr><a:r><a:rPr lang="en-US" sz="1400"\/><a:t>New &lt;title&gt;<\/a:t>/);
  assert.equal(chart.match(/<c:v>Spring<\/c:v>/g)?.length, 2);
  assert.match(chart, /<c:pt idx="0"><c:v>11.5<\/c:v><\/c:pt><c:pt idx="1"><c:v>20<\/c:v>/);
  assert.match(chart, /<c:ptCount val="3"\/><c:pt idx="0"><c:v>4<\/c:v><\/c:pt><c:pt idx="2"><c:v>12<\/c:v>/);
  const [bookPath] = await names(saved, 'word/embeddings/');
  const book = await JSZip.loadAsync(await (await JSZip.loadAsync(saved)).file(bookPath)!.async('uint8array'));
  const sheet = await book.file('xl/worksheets/sheet1.xml')!.async('string');
  assert.match(sheet, /<c r="A2" t="inlineStr"><is><t xml:space="preserve">Spring<\/t><\/is><\/c><c r="B2"><v>11.5<\/v><\/c>/);
  assert.match(sheet, /<c r="B1" t="inlineStr"><is><t xml:space="preserve">Income<\/t>/);
  assert.match(sheet, /<c r="C3"\/>/);
  assert.match(await book.file('xl/tables/table1.xml')!.async('string'), /<tableColumn\b[^>]*name="Income"/);
  assert.deepEqual(chartInfo(shapeOf((await open(saved)).content[0].attrs)!.objects!.o1)!.draft, next);
});

test('chart edits that cannot be written are refused and titles can come and go', async () => {
  const load = async (chart: string) => shapeOf((await open(await objectDocument(holding(standalone(chartData(), 5486400, 3200400, 'C')), { chart }))).content[0].attrs)!.objects!.o1;
  const object = await load(CHART);
  const { draft } = chartInfo(object)!;
  const xmlOf = (item: typeof object) => item.parts.find((entry) => entry.path.endsWith('chart1.xml'))!.data;
  assert.match((await chartProblem(object, draftFromTable(draft, '', '; Sales\nQ1; 1', chartNumber)))!, /số dòng/);
  assert.match((await chartProblem(object, draftFromTable(draft, '', '; Sales; Costs\nQ1; x; 4\nQ2; 20; 8\nQ3; 3; 1', chartNumber)))!, /phải là số/);
  const bare = await writeChart(object, { ...draft, title: '' });
  assert.match(xmlOf(bare), /<c:chart><c:autoTitleDeleted val="1"\/><c:plotArea>/);
  const titled = await writeChart(bare, { ...draft, title: 'Back' });
  assert.equal(chartInfo(titled)!.draft.title, 'Back');
  assert.match(xmlOf(titled), /<c:overlay val="0"\/><\/c:title><c:autoTitleDeleted val="0"\/>/);
});

test('SmartArt opens with editable words in place, alone and in a group', async () => {
  for (const [body, first] of [[holding(standalone(diagramRef(), 4400000, 1600000, 'Diagram 1')), ''], [holding(diagramGroup()), 'Note']] as const) {
    const json = await open(await objectDocument(body));
    assert.deepEqual(kinds(json), [`shapeGroup:${first}PlanBuildCheckTestReview`]);
    accepted(json);
    assert.equal(json.content[0].content.length, first ? 5 : 4);
    const plan = memberOf(json.content[0], 'Plan');
    const area = readArea(plan.attrs.wordShape)!;
    assert.deepEqual([area.left, area.top, area.width, area.height].map(Math.round), [3, 34, 121, 89]);
    assert.equal(area.anchor, 'ctr');
    assert.deepEqual(plan.content[0].content[0].marks.map((mark: any) => mark.attrs?.fontSize ?? mark.type).sort(), ['16pt', 'bold']);
    assert.equal(memberOf(json.content[0], 'TestReview').content[0].type, 'bulletList');
    const svg = decodeURIComponent(shapeScene(shapeOf(json.content[0].attrs)!).art!.src);
    assert.ok(!svg.includes('<text'));
    assert.match(svg, /fill="#ED7D31"/i);
  }
});

test('a diagram whose words did not change keeps every part byte for byte', async () => {
  const json = await open(await objectDocument(holding(diagramGroup())));
  setText(json.content[0], 'Other note');
  const { diagrams: [diagram] } = await linked(await save(json));
  assert.equal(diagram.drawing, DRAWING);
  assert.equal(diagram.data, diagramData('rId25'));
});

test('edited SmartArt words are written to the data part and the drawing part', async () => {
  const json = await open(await objectDocument(holding(standalone(diagramRef(), 4400000, 1600000, 'Diagram 1'))));
  setText(memberOf(json.content[0], 'Plan'), 'Kế hoạch & <mục tiêu>');
  setText(memberOf(json.content[0], 'TestReview').content[0].content[1], 'Second');
  const saved = await save(json);
  const { diagrams: [{ data, drawing, rest }] } = await linked(saved);
  assert.equal(rest.length, 3);
  assert.equal(pointText(data, POINTS.ONE), 'Kế hoạch &amp; &lt;mục tiêu&gt;');
  assert.equal(wordsIn(drawnShape(drawing, POINTS.V_ONE)), 'Kế hoạch &amp; &lt;mục tiêu&gt;');
  assert.deepEqual([POINTS.CHILD_A, POINTS.CHILD_B, POINTS.TWO].map((id) => pointText(data, id)), ['Test', 'Second', 'Build']);
  assert.equal(wordsIn(drawnShape(drawing, POINTS.V_LIST)), 'Test|Second');
  assert.equal(drawnShape(drawing, POINTS.V_TWO), drawnShape(DRAWING, POINTS.V_TWO));
  assert.equal(drawnShape(drawing, POINTS.V_ONE).split('<dsp:txBody>')[0], drawnShape(DRAWING, POINTS.V_ONE).split('<dsp:txBody>')[0]);
  assert.deepEqual(kinds(await open(saved)), ['shapeGroup:Kế hoạch & <mục tiêu>BuildCheckTestSecond']);
});

test('formatting, extra paragraphs and emptied words in SmartArt are saved', async () => {
  const json = await open(await objectDocument(holding(standalone(diagramRef(), 4400000, 1600000, 'Diagram 1'))));
  memberOf(json.content[0], 'Plan').content = [{ type: 'paragraph', attrs: { textAlign: 'right' }, content: [{ type: 'text', text: 'Big', marks: [{ type: 'textStyle', attrs: { fontSize: '20pt', color: '#ff0000' } }] }] }, { type: 'paragraph', attrs: { textAlign: 'center' }, content: [{ type: 'text', text: 'More' }] }];
  memberOf(json.content[0], 'Build').content = [{ type: 'paragraph', attrs: { textAlign: 'center' } }];
  const saved = await save(json);
  const { diagrams: [{ data, drawing }] } = await linked(saved);
  assert.equal(pointText(data, POINTS.ONE), 'Big|More');
  assert.equal(pointText(data, POINTS.TWO), '');
  const written = drawnShape(drawing, POINTS.V_ONE);
  assert.match(written, /algn="r"/);
  assert.match(written, /<a:rPr\b[^>]*sz="2000"[^>]*><a:solidFill><a:srgbClr val="FF0000"\/><\/a:solidFill>/i);
  const again = await open(saved);
  assert.deepEqual(kinds(again), ['shapeGroup:BigMoreCheckTestReview']);
  assert.equal(again.content[0].content.length, 4);
});

test('merging keeps untouched objects as they were and replaces only the edited ones', async () => {
  const original = await objectDocument(text('Intro') + holding(standalone(chartData(), 5486400, 3200400, 'Chart 1')) + holding(diagramGroup()) + holding(standalone(diagramRef(31), 4400000, 1600000, 'Diagram 2')) + text('End'), { diagrams: 2 });
  const json = await open(original);
  assert.deepEqual(json.content.map((node: any) => node.type), ['paragraph', 'shapeGroup', 'shapeGroup', 'shapeGroup', 'paragraph']);
  const blocks = (await stampDocBlocks(original, json.content))!;
  assert.ok(blocks);

  const wordsOnly = structuredClone(json);
  setText(wordsOnly.content[0], 'Intro changed');
  const first = await merged(original, blocks, wordsOnly);
  for (const path of [...await names(original, 'word/charts/'), ...await names(original, 'word/diagrams/')]) assert.equal(await read(first, path), await read(original, path), path);
  assert.deepEqual(await names(first, 'word/diagrams/'), await names(original, 'word/diagrams/'));

  const beside = structuredClone(json);
  setText(beside.content[2], 'Note changed');
  const second = await merged(original, blocks, beside);
  assert.match((await linked(second)).documentXml, /Note changed/);
  assert.deepEqual(await names(second, 'word/diagrams/'), await names(original, 'word/diagrams/'));
  for (const path of await names(original, 'word/diagrams/')) assert.equal(await read(second, path), await read(original, path), path);

  const inside = structuredClone(json);
  setText(memberOf(inside.content[2], 'Build'), 'Make');
  const third = await merged(original, blocks, inside);
  const { charts, diagrams } = await linked(third);
  assert.deepEqual(charts, [CHART]);
  assert.deepEqual(diagrams.map(({ data, drawing }) => [pointText(data, POINTS.TWO), wordsIn(drawnShape(drawing, POINTS.V_TWO))]), [['Make', 'Make'], ['Build', 'Build']]);
  assert.equal(diagrams[1].data, diagramData('rId35'));
  assert.equal((await names(third, 'word/diagrams/')).length, 10);
  assert.deepEqual(kinds(await open(third)), kinds(inside));
  const files = Object.keys((await JSZip.loadAsync(third)).files);
  for (const [, path] of (await read(third, '[Content_Types].xml'))!.matchAll(/PartName="\/([^"]+)"/g)) assert.ok(files.includes(path), path);

  const model = shapeOf(json.content[1].attrs)!;
  const { draft } = chartInfo(model.objects!.o1)!;
  const edited = structuredClone(json);
  Object.assign(edited.content[1].attrs, shapeAttributes({ ...model, objects: { o1: await writeChart(model.objects!.o1, { ...draft, values: [['77', '20', '30'], draft.values[1]] }) } }));
  const fourth = await merged(original, blocks, edited);
  assert.match((await linked(fourth)).charts[0], /<c:v>77<\/c:v>/);
  assert.equal((await names(fourth, 'word/charts/')).length, 3);
  assert.equal((await names(fourth, 'word/embeddings/')).length, 1);
});

test('malformed charts and diagrams open the old way without failing', async () => {
  const flat = async (body: string, parts = {}) => {
    const json = await open(await objectDocument(body, parts));
    assert.ok(!JSON.stringify(json).includes('graphicFrame'));
    return json;
  };
  const beside = shape('Beside', 0, 0, 1500000, 1000000);
  for (const chart of ['', '<c:chartSpace', '<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"/>', CHART.replace('</c:chart>', ''), CHART.replace(/<c:barChart>.*<\/c:barChart>/s, '')]) {
    const json = await flat(holding(chartGroup()), { chart });
    assert.match(decodeURIComponent(json.content[0].content[0].attrs.src), />Beside<\/text>/);
  }
  await flat(holding(group(beside + frame(chartData('rId404'), 0, 0, 100, 100))));
  await flat(holding(group(`${beside}<wpg:graphicFrame/>`)));
  for (const parts of [{ data: '<dgm:dataModel' }, { drawing: '' }, { drawing: '<dsp:drawing' }, { drawing: DRAWING.replace(/modelId="[^"]*"/g, 'modelId="{same}"') }]) {
    await flat(holding(standalone(diagramRef(), 4400000, 1600000, 'D')), parts);
    await flat(holding(diagramGroup()), parts);
  }
  const huge = await open(await objectDocument(holding(chartGroup()), { chart: CHART.replaceAll('<c:ptCount val="3"/>', '<c:ptCount val="999999999"/>') }));
  const object = huge.content[0].type === 'shapeGroup' ? shapeOf(huge.content[0].attrs)!.objects!.o1 : undefined;
  assert.ok(!object || chartInfo(object)!.editable === false);
});

test('vertical words are shown in their direction and keep it when saved', async () => {
  const body = ['vert', 'vert270', 'eaVert'].map((vert) => holding(single(shape(vert, 0, 0, 900000, 1800000, `rot="0" vert="${vert}" lIns="0" tIns="95250" rIns="190500" bIns="285750" anchor="t"`, false, 'rect'), 900000, 1800000))).join('');
  const json = await open(await objectDocument(body));
  assert.deepEqual(kinds(json), ['textBox:vert', 'textBox:vert270', 'textBox:eaVert']);
  const areas = json.content.map((node: any) => shapeScene(shapeOf(node.attrs)!).areas[0]);
  assert.deepEqual(areas.map((area: any) => [area.vertical, area.angle]), [[true, 0], [true, 180], [true, 0]]);
  assert.deepEqual([areas[0].padding, areas[1].padding], [[10, 20, 30, 0], [30, 0, 10, 20]]);
  const doc = PMNode.fromJSON(schema, unstyled(json));
  assert.match(JSON.stringify(shapeSpec(doc.child(1), {}, 'data-text-box')), /writing-mode: vertical-rl; text-orientation: sideways; transform: rotate\(180deg\)/);
  assert.ok(!JSON.stringify(shapeSpec(doc.child(2), {}, 'data-text-box')).includes('sideways'));
  const { documentXml } = await linked(await save(json));
  assert.deepEqual([...documentXml.matchAll(/<wps:bodyPr[^>]*\bvert="(\w+)"/g)].map((match) => match[1]), ['vert', 'vert270', 'eaVert']);
  const grouped = await open(await objectDocument(holding(group(shape('Side', 0, 0, 900000, 1800000, 'vert="vert270"') + frame(chartData(), 1700000, 0, 3700000, 2700000)))));
  assert.equal(readArea(grouped.content[0].content[0].attrs.wordShape)!.vertical, true);
});

test('other formats get one picture with the chart and the edited SmartArt words', async () => {
  const json = await open(await objectDocument(holding(chartGroup()) + holding(standalone(diagramRef(), 4400000, 1600000, 'D'))));
  setText(memberOf(json.content[1], 'Plan'), 'Drawn');
  const pictures = JSON.stringify(shapesAsPictures(json));
  const sources = pictures.match(/data:image\/svg[^"]*/g)!.map(decodeURIComponent);
  assert.equal(sources.length, 2);
  assert.match(sources[0], /Year &amp; result/);
  assert.match(sources[0], />Beside</);
  assert.match(sources[1], />Drawn<\/text>/);
  assert.match(sources[1], /• Test/);
  assert.ok(!pictures.includes('shapeGroup'));
});

const rezipped = async (bytes: Uint8Array, change: (zip: JSZip) => Promise<void> | void) => {
  const zip = await JSZip.loadAsync(bytes);
  await change(zip);
  return zip.generateAsync({ type: 'uint8array' });
};
const replaced = async (zip: JSZip, path: string, change: (xml: string) => string) => zip.file(path, change(await zip.file(path)!.async('string')));
const BOOK = 'word/embeddings/Microsoft_Excel_Worksheet.xlsx';
const CHART_RELS = 'word/charts/_rels/chart1.xml.rels';
const oneChart = (parts = {}) => objectDocument(text('Before') + holding(standalone(chartData(), 5486400, 3200400, 'Chart 1')) + text('After'), parts);
const chartOf = async (bytes: Uint8Array, at = 1) => shapeOf((await open(bytes)).content[at].attrs)!.objects!.o1;
const chartXml = (object: Chart) => object.parts.find((item) => item.path.endsWith('chart1.xml'))!.data;
const bookFile = async (object: Chart, path: string) => (await JSZip.loadAsync(object.parts.find((item) => item.binary)!.data, { base64: true })).file(path)!.async('string');
const withBook = async (change: (book: JSZip) => Promise<void> | void, chart = CHART) => rezipped(await oneChart({ chart }), async (zip) => {
  zip.file(BOOK, await rezipped(await zip.file(BOOK)!.async('uint8array'), change));
});
const SHEET1 = 'xl/worksheets/sheet1.xml';
const firstValue = (draft: Draft, value: string): Draft => ({ ...draft, values: [[value, ...draft.values[0].slice(1)], ...draft.values.slice(1)] });

test('workbooks with unusual but legal part names stay with their chart in a full export', async () => {
  const base = await oneChart();
  for (const [path, target] of [['embeddings/book.xlsx', '/embeddings/book.xlsx'], ['word/embeddings/Book..v2.xlsx', '../embeddings/Book..v2.xlsx'], ['word/embeddings/Q1 & Q2.xlsx', '../embeddings/Q1 &amp; Q2.xlsx'], ['word/embeddings/Số liệu.xlsx', '../embeddings/S%E1%BB%91%20li%E1%BB%87u.xlsx']]) {
    const bytes = await rezipped(base, async (zip) => {
      zip.file(path, await zip.file(BOOK)!.async('uint8array'));
      zip.remove(BOOK);
      await replaced(zip, CHART_RELS, (xml) => xml.replace('../embeddings/Microsoft_Excel_Worksheet.xlsx', () => target));
    });
    const json = await open(bytes);
    const object = shapeOf(json.content[1].attrs)!.objects!.o1;
    assert.ok(object.parts.some((item) => item.path === path), path);
    assert.equal(await chartProblem(object, firstValue(chartInfo(object)!.draft, '11')), null, path);
    const saved = await save(json);
    assert.deepEqual((await linked(saved)).charts, [CHART], path);
    const again = await chartOf(saved);
    assert.equal(again.parts.find((item) => item.binary)?.data, object.parts.find((item) => item.binary)!.data, path);
  }
  const object = await chartOf(base);
  for (const path of ['word/../x.xlsx', './x.xlsx', '[Content_Types].xml', 'word/_rels/document.xml.rels', 'word//x.xlsx', '']) assert.equal(isShapeObject({ ...object, parts: [...object.parts, { path, type: '', data: '' }] }), false, path);
});

test('a damaged workbook or endless nesting never stops the document from opening', async () => {
  const bytes = await rezipped(await oneChart(), (zip) => { zip.file(BOOK, 'x'.repeat(4000), { compression: 'DEFLATE' }); });
  const start = Buffer.from(bytes).indexOf(BOOK) + BOOK.length;
  const damaged = Uint8Array.from(bytes);
  damaged.fill(0xff, start, start + 12);
  await assert.rejects(async () => (await JSZip.loadAsync(damaged)).file(BOOK)!.async('base64'));
  const json = await open(damaged);
  assert.deepEqual(kinds(json).filter((item: string) => !item.endsWith(':')), ['paragraph:Before', 'paragraph:After']);
  assert.match(decodeURIComponent(JSON.stringify(json)), /Year &amp; result/);

  const depth = 4000;
  const nested = `${'<wpg:grpSp><wpg:cNvPr id="1" name="g"/><wpg:cNvGrpSpPr/><wpg:grpSpPr/>'.repeat(depth)}${frame(chartData(), 0, 0, 10, 10)}${'</wpg:grpSp>'.repeat(depth)}`;
  const deep = await open(await objectDocument(text('Before') + holding(group(nested)) + text('After')));
  assert.equal(textOf(deep), 'BeforeAfter');
});

test('edits go to every place of the workbook that feeds the chart, or are refused', async () => {
  const load = async (bytes: Uint8Array | Promise<Uint8Array>) => {
    const object = await chartOf(await bytes);
    return { object, draft: chartInfo(object)!.draft };
  };
  const range = (formula: string) => CHART.replaceAll('Sheet1!$B$2:$B$4', () => formula);
  for (const [formula, names] of [['(Sheet1!$B$2,Sheet1!$B$3:$B$4)', ''], ['Sheet1!SalesList', '<definedNames><definedName name="SalesList">Sheet1!$B$2:$B$4</definedName></definedNames>']]) {
    const { object, draft } = await load(withBook((book) => replaced(book, 'xl/workbook.xml', (xml) => xml.replace('</sheets>', `</sheets>${names}`)), range(formula)));
    const next = { ...draft, values: [['11', '20', '33'], draft.values[1]] };
    assert.equal(await chartProblem(object, next), null, formula);
    const written = await writeChart(object, next);
    assert.match(await bookFile(written, SHEET1), /<c r="B2"><v>11<\/v><\/c>.*<c r="B4"><v>33<\/v><\/c>/s);
    assert.deepEqual(chartInfo(written)!.draft.values[0], ['11', '20', '33']);
  }

  const refused: [string, Uint8Array | Promise<Uint8Array>, RegExp][] = [
    ['a formula in a charted cell', withBook((book) => replaced(book, SHEET1, (xml) => xml.replace('<c r="B3"><v>', '<c r="B3"><f>B2*2</f><v>'))), /công thức/],
    ['an array formula over the cells', withBook((book) => replaced(book, SHEET1, (xml) => xml.replace('<c r="B2"><v>', '<c r="B2"><f t="array" ref="B2:B4">C2:C4</f><v>'))), /công thức/],
    ['a computed name', withBook((book) => replaced(book, 'xl/workbook.xml', (xml) => xml.replace('</sheets>', '</sheets><definedNames><definedName name="SalesList">OFFSET(Sheet1!$B$2,0,0,3,1)</definedName></definedNames>')), range('Sheet1!SalesList')), /Vùng số liệu/],
    ['a linked workbook', rezipped(await oneChart(), (zip) => replaced(zip, CHART_RELS, (xml) => xml.replace('Target="../embeddings/Microsoft_Excel_Worksheet.xlsx"', 'Target="file:///C:/book.xlsx" TargetMode="External"'))), /liên kết/],
    ['a binary workbook', rezipped(await oneChart(), async (zip) => { zip.file('word/embeddings/book.xlsb', await zip.file(BOOK)!.async('uint8array')); await replaced(zip, CHART_RELS, (xml) => xml.replace('Microsoft_Excel_Worksheet.xlsx', 'book.xlsb')); }), /liên kết/],
    ['a workbook that is no archive', rezipped(await oneChart(), (zip) => { zip.file(BOOK, 'not a workbook'); }), /liên kết/],
  ];
  for (const [name, bytes, message] of refused) {
    const { object, draft } = await load(bytes);
    const next = firstValue(draft, '99');
    assert.match((await chartProblem(object, next)) ?? '', message, name);
    assert.equal(await writeChart(object, next), object, name);
    const titled = await writeChart(object, { ...draft, title: 'Only the title' });
    assert.equal(chartInfo(titled)!.draft.title, 'Only the title', name);
    assert.deepEqual(titled.parts.filter((item) => item.binary), object.parts.filter((item) => item.binary), name);
  }

  const shared = await load(oneChart({ chart: CHART.replace('Sheet1!$C$1', 'Sheet1!$B$1') }));
  assert.match((await chartProblem(shared.object, { ...shared.draft, names: ['One', 'Two'] })) ?? '', /cùng một giá trị/);
  const used = await load(withBook((book) => replaced(book, SHEET1, (xml) => xml.replace('</row></sheetData>', '</row><row r="9"><c r="E9"><f>SUM(Table1[Sales])</f><v>60</v></c></row></sheetData>'))));
  assert.match((await chartProblem(used.object, { ...used.draft, names: ['Income', 'Costs'] })) ?? '', /tên cột/);
  const summed = await writeChart(used.object, firstValue(used.draft, '12'));
  assert.match(await bookFile(summed, 'xl/workbook.xml'), /<\/sheets><calcPr fullCalcOnLoad="1"\/>/);
  const loose = await load(oneChart({ chart: CHART.replace(/<c:externalData.*<\/c:externalData>/, '') }));
  assert.equal(chartInfo(await writeChart(loose.object, firstValue(loose.draft, '12')))!.draft.values[0][0], '12');
});

test('charted formulas become numbers only when the user asks for it', async () => {
  const chained = async (book: JSZip, cells: string) => {
    book.file('xl/calcChain.xml', `<calcChain xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${cells}</calcChain>`);
    await replaced(book, 'xl/_rels/workbook.xml.rels', (xml) => xml.replace('</Relationships>', '<Relationship Id="rId9" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/calcChain" Target="calcChain.xml"/></Relationships>'));
    await replaced(book, '[Content_Types].xml', (xml) => xml.replace('</Types>', '<Override PartName="/xl/calcChain.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.calcChain+xml"/></Types>'));
  };
  const cases: [string, (xml: string) => string, RegExp[]][] = [
    ['single formulas', (xml) => xml.replace('<c r="B3"><v>', '<c r="B3"><f>B2*2</f><v>').replace('<c r="B4"><v>', '<c r="B4" cm="1"><f>B3+1</f><v>'), [/<c r="B2"><v>11<\/v><\/c>/, /<c r="B3"><v>[\d.]+<\/v>/, /<c r="B4"><v>[\d.]+<\/v>/]],
    ['an array formula', (xml) => xml.replace('<c r="B2"><v>', '<c r="B2"><f t="array" ref="B2:B4">C2:C4</f><v>'), [/<c r="B2"><v>11<\/v><\/c>/]],
    ['shared formulas with a follower outside the chart', (xml) => xml.replace('<c r="B2"><v>', '<c r="B2"><f t="shared" ref="B2:B9" si="0">C2&amp;"&lt;"</f><v>').replace('<c r="B3"><v>', '<c r="B3"><f t="shared" si="0"/><v>').replace('</row></sheetData>', '</row><row r="9"><c r="B9"><f t="shared" si="0"/><v>1</v></c></row></sheetData>'), [/<c r="B9"><f>C9&amp;(?:"|&quot;)&lt;(?:"|&quot;)<\/f><v>1<\/v>/]],
  ];
  for (const [name, change, expected] of cases) {
    const object = await chartOf(await withBook(async (book) => { await replaced(book, SHEET1, change); await chained(book, '<c r="B2" i="1"/>'); }));
    const book = await openChartBook(chartWorkbook(object));
    const { draft } = chartInfo(object)!;
    const next = firstValue(draft, '11');
    assert.equal(chartCountsByFormula(object, book), true, name);
    assert.match(problemOf(object, next, book) ?? '', /công thức/, name);
    assert.equal(problemOf(object, next, book, true), null, name);
    const written = await writtenChart(object, next, book, true);
    const xml = await bookFile(written, SHEET1);
    for (const pattern of expected) assert.match(xml, pattern, name);
    assert.doesNotMatch(xml.replace(/<row r="9">.*?<\/row>/s, ''), /<f\b|cm=/, name);
    assert.deepEqual(chartInfo(written)!.draft, next, name);
    const archive = await JSZip.loadAsync(written.parts.find((item) => item.binary)!.data, { base64: true });
    assert.equal(archive.file('xl/calcChain.xml'), null, name);
    for (const path of ['[Content_Types].xml', 'xl/_rels/workbook.xml.rels']) assert.doesNotMatch(await archive.file(path)!.async('string'), /calcChain/, name);
    assert.equal(chartCountsByFormula(written, await openChartBook(chartWorkbook(written))), false, name);
    const titled = await writtenChart(object, { ...draft, title: 'Only the title' }, book, true);
    assert.deepEqual(titled.parts.filter((item) => item.binary), object.parts.filter((item) => item.binary), name);
  }
  const plain = await chartOf(await oneChart());
  assert.equal(chartCountsByFormula(plain, await openChartBook(chartWorkbook(plain))), false);
});

test('a sheet name with an apostrophe is found', async () => {
  const chart = CHART.replaceAll('Sheet1!', "'Year''s'!");
  const object = await chartOf(await withBook((book) => replaced(book, 'xl/workbook.xml', (xml) => xml.replace('name="Sheet1"', 'name="Year&apos;s"')), chart));
  const written = await writeChart(object, firstValue(chartInfo(object)!.draft, '12'));
  assert.match(await bookFile(written, SHEET1), /<c r="B2"><v>12<\/v>/);
});

test('a new title is well formed when the chart declares the drawing prefix only inside', async () => {
  const main = ' xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"';
  const bare = CHART.replace(main, '').replace(/<c:(rich|spPr)>/g, `<c:$1>`).replace(/<a:(bodyPr|lstStyle|p|solidFill)(?=[ />])/g, `<a:$1${main}`);
  for (const chart of [bare, bare.replace(/<c:title>.*<\/c:title>/, '')]) {
    const object = await chartOf(await oneChart({ chart }));
    const written = chartXml(await writeChart(object, { ...chartInfo(object)!.draft, title: 'New title' }));
    const strict = new (Object.getPrototypeOf(QuietParser))({ onError: (_level: string, message: string) => { throw new Error(message); } }).parseFromString(written, 'application/xml');
    const words = Array.from(strict.getElementsByTagNameNS('http://schemas.openxmlformats.org/drawingml/2006/main', 't')) as any[];
    assert.deepEqual(words.map((item) => item.textContent), ['New title']);
    for (const name of ['a:p', 'a:r', 'a:rPr', 'a:bodyPr', 'a:lstStyle']) for (const item of Array.from(strict.getElementsByTagName(name)) as any[]) assert.ok(item.namespaceURI, name);
  }
});

test('a full export keeps the colours of the source theme', async () => {
  const source = await rezipped(await oneChart(), (zip) => replaced(zip, 'word/theme/theme1.xml', (xml) => xml.replace('4472C4', 'AA1144').replace('ED7D31', '118855')));
  const json = await open(source);
  const saved = await save(json);
  const theme = (await read(saved, 'word/theme/theme1.xml'))!;
  assert.match(theme, /<a:accent1><a:srgbClr val="AA1144"\/><\/a:accent1><a:accent2><a:srgbClr val="118855"\/>/);
  assert.deepEqual((await linked(saved)).charts, [CHART]);
  assert.deepEqual((await chartOf(saved)).colors, (await chartOf(source)).colors);
  const picture = decodeURIComponent(shapeScene(shapeOf((await open(saved)).content[1].attrs)!).art!.src);
  assert.match(picture, /#AA1144/);
});

test('moving and resizing a chart does not store its parts again', async () => {
  const json = await open(await objectDocument(holding(chartGroup())));
  let doc = PMNode.fromJSON(schema, unstyled(json));
  const steps: any[] = [];
  const state = () => EditorState.create({ doc });
  const editor: any = { get state() { return state(); }, view: { dispatch: (tr: any) => { steps.push(...tr.steps.map((step: any) => step.toJSON())); doc = tr.doc; } } };
  const heavy = json.content[0].attrs.wordObjects.length;
  assert.ok(heavy > 5000);
  assert.ok(!json.content[0].attrs.wordShape.includes('embeddings'));
  for (let turn = 0; turn < 10; turn += 1) commitShape(editor, 0, resizedShape(movedShape(shapeOf(doc.child(0).attrs)!, 5, 5), 300 + turn, 200));
  assert.ok(JSON.stringify(steps).length < 60_000);
  assert.ok(!JSON.stringify(steps).includes('embeddings'));
  assert.equal(doc.child(0).attrs.wordObjects, json.content[0].attrs.wordObjects);
  const model = shapeOf(doc.child(0).attrs)!;
  assert.equal(model.width, 309);
  const changed = await writeChart(model.objects!.o1, firstValue(chartInfo(model.objects!.o1)!.draft, '12'));
  commitShape(editor, 0, { ...model, objects: { o1: changed } });
  assert.equal(chartInfo(shapeOf(doc.child(0).attrs)!.objects!.o1)!.draft.values[0][0], '12');
});

test('charts beyond the limits open as pictures with a notice and the file keeps them', async () => {
  const noise = () => { let seed = 7; return Uint8Array.from({ length: 1_200_000 }, () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed >> 16; }); };
  const heavy = await withBook((book) => { book.file('xl/media/image1.png', noise()); });
  const many = await rezipped(heavy, (zip) => replaced(zip, 'word/document.xml', (xml) => xml.replace(/<w:p><w:r><w:drawing>.*?<\/w:drawing><\/w:r><\/w:p>/s, (block) => block.repeat(9))));
  const result = await importDocxFull(many.buffer.slice(many.byteOffset, many.byteOffset + many.byteLength) as ArrayBuffer);
  assert.match(result.notice ?? '', /dưới dạng ảnh/);
  const json = toJson(result.html);
  const live = json.content.filter((node: any) => node.type === 'shapeGroup');
  assert.equal(live.length, 7);
  assert.ok(live.reduce((sum: number, node: any) => sum + node.attrs.wordObjects.length, 0) < 13_000_000);
  const pictures = json.content.filter((node: any) => node.content?.some((item: any) => item.type === 'image'));
  assert.equal(pictures.length, 2);
  assert.match(decodeURIComponent(pictures[0].content[0].attrs.src), /Year &amp; result/);

  const huge = await withBook((book) => { book.file('xl/media/image1.png', noise()); book.file('xl/media/image2.png', noise()); });
  const over = await open(huge);
  assert.deepEqual(over.content.map((node: any) => node.content?.[0]?.type), ['text', 'image', 'text']);
  assert.match(decodeURIComponent(over.content[1].content[0].attrs.src), /Year &amp; result/);
  const blocks = (await stampDocBlocks(huge, over.content))!;
  setText(over.content[0], 'Changed');
  const kept = await merged(huge, blocks, over);
  assert.deepEqual((await linked(kept)).charts, [CHART]);
  assert.equal((await importDocxFull((await oneChart()).slice().buffer as ArrayBuffer)).notice, undefined);
});

test('two thousand values are written in one pass', async () => {
  const count = 2000;
  const list = (from: number) => Array.from({ length: count }, (_, index) => `<c:pt idx="${index}"><c:v>${index + from}</c:v></c:pt>`).join('');
  const chart = CHART.replace(/<c:ser><c:idx val="1"\/>.*?<\/c:ser>/s, '').replace(/<c:cat>.*?<\/c:cat>/s, '').replace(/<c:f>Sheet1!\$B\$2:\$B\$4<\/c:f>.*?<\/c:numCache>/s, () => `<c:f>Sheet1!$B$2:$B$${count + 1}</c:f><c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="${count}"/>${list(1)}</c:numCache>`);
  const object = await chartOf(await withBook((book) => replaced(book, SHEET1, (xml) => xml.replace(/<row r="2">.*<\/sheetData>/s, `${Array.from({ length: count }, (_, index) => `<row r="${index + 2}"><c r="A${index + 2}"><v>1</v></c>${index % 2 ? `<c r="B${index + 2}"><v>${index + 1}</v></c>` : ''}</row>`).join('')}</sheetData>`)), chart));
  const { draft } = chartInfo(object)!;
  const next = { ...draft, values: [draft.values[0].map((value) => String(Number(value) * 3))] };
  const start = performance.now();
  assert.equal(await chartProblem(object, next), null);
  const written = await writeChart(object, next);
  assert.ok(performance.now() - start < 3000);
  const sheet = await bookFile(written, SHEET1);
  assert.equal(sheet.match(/<c r="B\d+"><v>/g)?.length, count);
  assert.match(sheet, /<row r="2"><c r="A2"><v>1<\/v><\/c><c r="B2"><v>3<\/v><\/c><\/row>.*<c r="B2001"><v>6000<\/v><\/c><\/row><\/sheetData>/s);
  assert.deepEqual(chartInfo(written)!.draft, next);
});

test('date categories read as dates and accept dates back', async () => {
  const dated = (epoch: string) => CHART.replace('<c:date1904 val="0"/>', epoch).replace(/<c:cat>.*?<\/c:cat>/gs, () => '<c:cat><c:numRef><c:f>Sheet1!$A$2:$A$4</c:f><c:numCache><c:formatCode>m/d/yyyy</c:formatCode><c:ptCount val="3"/><c:pt idx="0"><c:v>46388</c:v></c:pt><c:pt idx="1"><c:v>46389.5</c:v></c:pt><c:pt idx="2"><c:v>46390</c:v></c:pt></c:numCache></c:numRef></c:cat>');
  const object = await chartOf(await oneChart({ chart: dated('<c:date1904 val="0"/>') }));
  const { draft } = chartInfo(object)!;
  assert.deepEqual(draft.categories, ['01/01/2027', '02/01/2027 12:00', '03/01/2027']);
  assert.match(decodeURIComponent(shapeScene(shapeOf((await open(await oneChart({ chart: dated('') }))).content[1].attrs)!).art!.src), />01\/01\/2027</);
  assert.equal(await writeChart(object, draft), object);
  const next = draftFromTable(draft, draft.title, chartTable(draft).replace('01/01/2027', '31/12/2026').replace('03/01/2027', '2027-01-04'), chartNumber);
  assert.equal(await chartProblem(object, next), null);
  const written = await writeChart(object, next);
  assert.deepEqual([...chartXml(written).split('<c:cat>')[1].split('</c:cat>')[0].matchAll(/<c:v>([^<]*)/g)].map((item) => item[1]), ['46387', '46389.5', '46391']);
  assert.match(await bookFile(written, SHEET1), /<c r="A2"><v>46387<\/v><\/c>/);
  assert.match((await chartProblem(object, { ...draft, categories: ['31/02/2027', ...draft.categories.slice(1)] })) ?? '', /phải là ngày/);
  assert.equal(chartInfo(await chartOf(await oneChart({ chart: dated('<c:date1904/>') })))!.draft.categories[0], '02/01/2031');
  for (const value of ['1', '59', '61', '46388', '46388.25']) for (const from1904 of [false, true]) assert.equal(dateSerial(dateText(value, from1904), from1904), value);
  assert.deepEqual(['m/d/yyyy', 'mmm-yy', 'General', '#,##0', '[Red]0.0', 'h:mm', '0 "days"'].map(isDateFormat), [true, true, false, false, false, false, false]);
});

test('an empty row survives when the table is separated by tabs', () => {
  const draft: Draft = { title: '', names: ['A; B'], categories: ['Q1', '', 'Q3'], values: [['1', '', '3']] };
  assert.ok(chartTable(draft).includes('\t'));
  assert.deepEqual(draftFromTable(draft, '', chartTable(draft), chartNumber), draft);
});

test('an inline chart returns to its place in the line in a full export', async () => {
  const run = (value: string, bold = false) => `<w:r>${bold ? '<w:rPr><w:b/></w:rPr>' : ''}<w:t xml:space="preserve">${value}</w:t></w:r>`;
  const chart = `<w:r>${standalone(chartData(), 1000000, 800000, 'C')}</w:r>`;
  const order = async (json: any) => [...(await linked(await save(json))).documentXml.split('<w:body>')[1].matchAll(/<w:t\b[^>]*>([^<]*)<\/w:t>|<w:drawing>/g)].map((item) => item[1] ?? '#').join('|');
  const orderIn = async (body: string) => order(await open(await objectDocument(body)));
  assert.equal(await orderIn(`<w:p>${run('left ')}${chart}${run(' right')}</w:p>`), 'left |#| right');
  assert.equal(await orderIn(`<w:p>${chart}${run('after it')}</w:p>`), '#|after it');
  assert.equal(await orderIn(`<w:p>${run('one ')}${chart}${run('two ', true)}${chart}${run('three')}</w:p>`), 'one |#|two |#|three');
  const json = await open(await objectDocument(`<w:p>${run('same same ')}${chart}${run('same &amp; end')}</w:p>`));
  assert.equal(await order(json), 'same same |#|same &amp; end');
  json.content[0].content.unshift({ type: 'text', text: 'New start. ' });
  assert.equal(await order(json), 'New start. |same same |#|same &amp; end');
  assert.equal(hostShapes(json.content).length, 1);
});

test('text copied out of a shape leaves its data behind', async () => {
  const doc = PMNode.fromJSON(schema, unstyled(await open(await objectDocument(holding(chartGroup())))));
  let at = 0;
  doc.descendants((node, pos) => { if (node.isText) at = pos; });
  const slice = doc.slice(at + 1, at + 4, true);
  assert.ok(JSON.stringify(slice.toJSON()).includes('wordObjects'));
  const copied = copiedShapeText(slice);
  assert.equal(copied.content.textBetween(0, copied.content.size), 'esi');
  assert.ok(!/wordObjects|wordShape/.test(JSON.stringify(copied.toJSON())));
});
