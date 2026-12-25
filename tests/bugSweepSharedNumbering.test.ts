import assert from 'node:assert/strict';
import test from 'node:test';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import JSZip from 'jszip';

const proto: any = Object.getPrototypeOf(new DOMParser().parseFromString('<a/>', 'application/xml').documentElement);
Object.defineProperty(proto, 'children', { get() { return Array.from(this.childNodes).filter((n: any) => n.nodeType === 1); }, configurable: true });
Object.defineProperty(proto, 'parentElement', { get() { return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null; }, configurable: true });
const originalNS = proto.getAttributeNS;
proto.getAttributeNS = function (ns: string, name: string) { return this.hasAttributeNS(ns, name) ? originalNS.call(this, ns, name) : null; };
const originalAttr = proto.getAttribute;
proto.getAttribute = function (name: string) { return this.hasAttribute(name) ? originalAttr.call(this, name) : null; };
Object.assign(globalThis, { DOMParser, XMLSerializer });
const { importDocxFull } = await import('../src/lib/docxImport.ts');
const { exportDocx } = await import('../src/lib/docxConvert.ts');
const { mergeDocument, stampDocBlocks } = await import('../src/lib/docxPreserve.ts');
const { labelWith, listLabel, numberText } = await import('../src/lib/docxNumbering.ts');
const { markNumberedParagraphs } = await import('../src/lib/docxConversionNumbers.ts');
const { exportLatex, jsonToText } = await import('../src/lib/docOtherFormats.ts');
const { jsonToMarkdown } = await import('../src/lib/docMarkdown.ts');
const { conversionDocumentHtml } = await import('../src/lib/officeConversionDocument.ts');
const { layoutConversionPages } = await import('../src/lib/officeConversionLayout.ts');

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const RELATIONS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const page: any = { size: 'A4', orientation: 'portrait', margins: { top: 96, right: 96, bottom: 96, left: 96 }, header: '', footer: '', pageNumbers: false };
const CSS: Record<string, string> = { decimal: 'decimal', decimalZero: 'decimal-leading-zero', lowerLetter: 'lower-alpha', upperLetter: 'upper-alpha', lowerRoman: 'lower-roman', upperRoman: 'upper-roman', none: 'none' };
const kids = (parent: any, name?: string): any[] => Array.from(parent?.childNodes ?? []).filter((child: any) => child.nodeType === 1 && (!name || child.localName === name));
const val = (element: any, name = 'val'): string | null => element?.getAttribute(`w:${name}`) ?? null;

const level = (at: number, format: string, text: string, extra = '', start = 1) => `<w:lvl w:ilvl="${at}"><w:start w:val="${start}"/><w:numFmt w:val="${format}"/>${extra}<w:lvlText w:val="${text}"/></w:lvl>`;
const abstract = (id: number, ...levels: string[]) => `<w:abstractNum w:abstractNumId="${id}">${levels.join('')}</w:abstractNum>`;
const instance = (id: number, abstractId: number, override = '') => `<w:num w:numId="${id}"><w:abstractNumId w:val="${abstractId}"/>${override}</w:num>`;
const restart = (at: number, start: number) => `<w:lvlOverride w:ilvl="${at}"><w:startOverride w:val="${start}"/></w:lvlOverride>`;
const plain = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const item = (text: string, numId = 1, at = 0) => `<w:p><w:pPr><w:numPr><w:ilvl w:val="${at}"/><w:numId w:val="${numId}"/></w:numPr></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;

async function docx(body: string, numbering: string): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/></Types>');
  zip.file('word/document.xml', `<w:document ${NS}><w:body>${body}<w:sectPr/></w:body></w:document>`);
  zip.file('word/numbering.xml', `<w:numbering ${NS}>${numbering}</w:numbering>`);
  zip.file('word/styles.xml', `<w:styles ${NS}><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>`);
  zip.file('word/_rels/document.xml.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${RELATIONS}/styles" Target="styles.xml"/><Relationship Id="rId2" Type="${RELATIONS}/numbering" Target="numbering.xml"/></Relationships>`);
  return zip.generateAsync({ type: 'uint8array' });
}

async function printed(bytes: Uint8Array): Promise<string[]> {
  const zip = await JSZip.loadAsync(bytes);
  const xml = await zip.file('word/numbering.xml')!.async('string');
  const declared = new Set([...xml.matchAll(/xmlns:(\w+)=/g)].map((match) => match[1]));
  for (const [, prefix] of xml.matchAll(/[<\s/](\w+):\w+(?==|[\s/>])/g)) assert.ok(prefix === 'xmlns' || declared.has(prefix), `undeclared prefix ${prefix}`);
  const root = async (name: string) => new DOMParser().parseFromString(await zip.file(name)!.async('string'), 'application/xml').documentElement as any;
  const [numbering, body] = [await root('word/numbering.xml'), await root('word/document.xml')];
  const levelsOf = (parent: any) => kids(parent, 'lvl').map((lvl): [number, any] => [Number(val(lvl, 'ilvl')), { format: val(kids(lvl, 'numFmt')[0]) ?? 'decimal', text: val(kids(lvl, 'lvlText')[0]) ?? '', start: Number(val(kids(lvl, 'start')[0]) ?? 0), legal: kids(lvl, 'isLgl').some((mark) => !/^(0|false|off)$/.test(val(mark) ?? '')), restart: kids(lvl, 'lvlRestart')[0] && Number(val(kids(lvl, 'lvlRestart')[0])) }]);
  const abstracts = kids(numbering, 'abstractNum');
  const resolve = (id: string | null) => {
    const own = abstracts.find((entry) => val(entry, 'abstractNumId') === id);
    const link = val(kids(own, 'numStyleLink')[0]);
    return (link && abstracts.find((entry) => val(kids(entry, 'styleLink')[0]) === link)) || own;
  };
  const instances = new Map(kids(numbering, 'num').map((num) => {
    const own = resolve(val(kids(num, 'abstractNumId')[0]));
    const levels = new Map(levelsOf(own));
    const starts = new Map<number, number>();
    for (const override of kids(num, 'lvlOverride')) {
      for (const [at, lvl] of levelsOf(override)) levels.set(at, lvl);
      const start = val(kids(override, 'startOverride')[0]);
      if (start !== null) starts.set(Number(val(override, 'ilvl')), Number(start));
    }
    return [val(num, 'numId'), { id: val(own, 'abstractNumId'), levels, starts }];
  }));
  const counters = new Map<string | null, Map<number, number>>();
  return Array.from(body.getElementsByTagName('w:p')).map((paragraph: any) => {
    const text = Array.from(paragraph.getElementsByTagName('w:t')).map((run: any) => run.textContent).join('');
    const numPr = kids(kids(paragraph, 'pPr')[0], 'numPr')[0];
    const own = instances.get(val(kids(numPr, 'numId')[0]));
    if (!own) return `- ${text}`;
    const at = Number(val(kids(numPr, 'ilvl')[0]) ?? 0);
    const counts = counters.get(own.id) ?? new Map<number, number>();
    counters.set(own.id, counts);
    const current = own.levels.get(at);
    counts.set(at, own.starts.get(at) ?? (counts.get(at) ?? current.start - 1) + 1);
    own.starts.delete(at);
    for (const deeper of [...counts.keys()]) {
      const rule = own.levels.get(deeper)?.restart;
      if (deeper > at && (rule === undefined || (rule > 0 && at < rule))) counts.delete(deeper);
    }
    for (let parent = 0; parent < at; parent += 1) if (!counts.has(parent)) counts.set(parent, own.levels.get(parent)?.start ?? 1);
    const label = current.format === 'bullet' ? '*' : current.text.replace(/%(\d)/g, (_: string, digit: string) => numberText(CSS[current.legal ? 'decimal' : own.levels.get(Number(digit) - 1).format], counts.get(Number(digit) - 1)!));
    return `${label} ${text}`;
  });
}

function shown(doc: any): string[] {
  const lines: string[] = [];
  const text = (node: any): string => node.text ?? (node.content ?? []).map(text).join('');
  const label = (style: string, path: number[], depth: number) => {
    const own = path.at(-1)!;
    const custom = listLabel(style);
    if (custom) return labelWith(custom.text, numberText(custom.format, own), path.join('.'));
    if (style === 'multi-legal') return `${path.slice(-depth - 1).join('.')}.`;
    return `${numberText(style === 'multi-outline' ? ['decimal', 'lower-alpha', 'lower-roman'][depth] ?? 'decimal' : style || 'decimal', own)}.`;
  };
  const visit = (nodes: any[], path: number[], multi: string, depth: number) => {
    for (const node of nodes) {
      if (!/List$/.test(node.type)) {
        lines.push(`- ${text(node)}`);
        continue;
      }
      const ordered = node.type === 'orderedList';
      const own = node.attrs?.listStyle || '';
      const nested = ordered && multi && (!own || (own === 'multi-legal' && multi === own));
      const style = ordered ? (nested ? multi : own) : '';
      const at = nested ? depth + 1 : 0;
      node.content.forEach((entry: any, index: number) => {
        const value = (node.attrs?.start ?? 1) + index;
        lines.push(`${ordered ? label(style, [...path, value], at) : '*'} ${text(entry.content[0])}`);
        visit(entry.content.slice(1), ordered ? [...path, value] : [], style.startsWith('multi-') ? style : '', at);
      });
    }
  };
  visit(doc.content, [], '', 0);
  return lines;
}

function parsed(html: string): any {
  const root = new DOMParser().parseFromString(`<root>${html.replace(/<br>/g, '<br/>')}</root>`, 'application/xml').documentElement;
  const convert = (element: any): any => {
    const name = element.localName;
    if (name !== 'ol' && name !== 'ul') return { type: 'paragraph', content: element.textContent ? [{ type: 'text', text: element.textContent }] : [] };
    return {
      type: name === 'ol' ? 'orderedList' : 'bulletList',
      attrs: { start: Number(element.getAttribute('start') ?? 1), listStyle: element.getAttribute('data-list-style') },
      content: kids(element).map((entry) => {
        const content = kids(entry).map(convert);
        return { type: 'listItem', content: content[0]?.type === 'paragraph' ? content : [{ type: 'paragraph', content: [] }, ...content] };
      }),
    };
  };
  return { type: 'doc', content: kids(root).map(convert) };
}

const buffer = (bytes: Uint8Array) => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
const opened = async (bytes: Uint8Array) => parsed((await importDocxFull(buffer(bytes))).html as string);
const written = async (json: any) => new Uint8Array(await (await exportDocx(json, page, 'T')).arrayBuffer());
const visible = (lines: string[]) => lines.filter((line) => !line.endsWith(' '));

function randomizer(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
  return { chance: (part: number) => next() < part, below: (limit: number) => Math.floor(next() * limit), pick: <T>(from: T[]): T => from[Math.floor(next() * from.length)] };
}
type Random = ReturnType<typeof randomizer>;

function randomNumbering({ chance, below, pick }: Random): string {
  const start = () => (chance(0.15) ? 2 + below(3) : 1);
  const rule = (...values: number[]) => (chance(0.35) ? `<w:lvlRestart w:val="${pick(values)}"/>` : '');
  const abstracts = [1, 2, 3].map((id) => {
    const path = chance(0.5);
    const [first, firstText] = path ? pick([['decimal', '%1.'], ['decimal', 'Điều %1.']]) : pick([['decimal', '%1)'], ['upperRoman', 'Phần %1'], ['lowerLetter', '%1)'], ['bullet', '-']]);
    const [second, secondText] = path ? ['decimal', '%1.%2.'] : pick([['decimal', '%2.'], ['lowerLetter', '(%2)'], ['bullet', '-']]);
    const [third, thirdText] = path && chance(0.6) ? ['decimal', '%1.%2.%3.'] : pick([['lowerRoman', '%3.'], ['decimal', '%3)']]);
    return abstract(id, id === 3 ? '<w:styleLink w:val="Linked"/>' : '', level(0, first, firstText, '', start()), level(1, second, secondText, rule(0, 1), start()), level(2, third, thirdText, rule(0, 1, 2), start()));
  });
  const overrides = () => [0, 1, 2].filter(() => chance(0.25)).map((at) => restart(at, 1 + below(6))).join('');
  return `${abstracts.join('')}${abstract(4, '<w:numStyleLink w:val="Linked"/>')}${[1, 2, 3, 4, 5, 6].map((id) => instance(id, pick([1, 1, 2, 3, 4]), overrides())).join('')}`;
}

function randomBody({ chance, below, pick }: Random): string {
  let count = 0;
  return Array.from({ length: 3 + below(5) }, () => {
    if (chance(0.25)) return plain(`p${count++}`);
    const numId = 1 + below(6);
    return Array.from({ length: 1 + below(4) }, () => item(`l${count++}`, numId, pick([0, 0, 1, 2]))).join('');
  }).join('');
}

const paragraph = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const li = (text: string, ...nested: any[]) => ({ type: 'listItem', content: [paragraph(text), ...nested] });
const ol = (attrs: any, ...content: any[]) => ({ type: 'orderedList', attrs: { start: 1, listStyle: null, ...attrs }, content });
const ul = (...content: any[]) => ({ type: 'bulletList', attrs: {}, content });
const doc = (...content: any[]) => ({ type: 'doc', content });

function randomDocument(random: Random): any {
  const { chance, below, pick } = random;
  let count = 0;
  const list = (depth: number): any => {
    const content = Array.from({ length: 1 + below(3) }, () => li(`i${count++}`, ...(depth < 4 && chance(0.45) ? Array.from({ length: chance(0.2) ? 2 : 1 }, () => list(depth + 1)) : [])));
    if (chance(0.15)) return ul(...content);
    return ol({ start: chance(0.25) ? 1 + below(6) : 1, listStyle: chance(0.45) ? null : pick(['multi-legal', 'multi-outline', 'upper-roman', 'lower-alpha', 'label:decimal:Điều %N.', 'label:decimal:%L)', 'label:lower-alpha:(%N)']) }, ...content);
  };
  return doc(...Array.from({ length: 2 + below(3) }, () => (chance(0.3) ? paragraph(`p${count++}`) : list(0))));
}

const SHARED = abstract(0, level(0, 'decimal', '%1.'), level(1, 'decimal', '%1.%2.'), level(2, 'lowerLetter', '%3)'));

test('lists on one definition share a counter and a start override counts once', async () => {
  const bytes = await docx(item('a') + item('b') + plain('x') + item('c', 2) + plain('y') + item('d', 3) + plain('z') + item('e', 2) + item('f', 4) + item('g', 1), `${SHARED}${abstract(1, level(0, 'decimal', '%1.'))}${instance(1, 0)}${instance(2, 0, restart(0, 5))}${instance(3, 0)}${instance(4, 1)}`);
  assert.deepEqual(shown(await opened(bytes)), ['1. a', '2. b', '- x', '5. c', '- y', '6. d', '- z', '7. e', '1. f', '8. g']);
});

test('a linked list style counts with the definition it points to', async () => {
  const linked = abstract(0, '<w:styleLink w:val="Linked"/>', level(0, 'decimal', 'Điều %1.')) + abstract(1, '<w:numStyleLink w:val="Linked"/>');
  assert.deepEqual(shown(await opened(await docx(item('a', 1) + plain('x') + item('b', 2), linked + instance(1, 0) + instance(2, 1)))), ['Điều 1. a', '- x', 'Điều 2. b']);
});

test('a level restarts only after the level its restart rule names', async () => {
  const rules = (rule: string) => abstract(0, level(0, 'decimal', '%1.'), level(1, 'lowerLetter', '%2)'), level(2, 'lowerRoman', '%3.', rule)) + instance(1, 0);
  const body = item('a') + item('b', 1, 1) + item('c', 1, 2) + item('d', 1, 1) + item('e', 1, 2) + item('f') + item('g', 1, 1) + item('h', 1, 2);
  const numbers = async (rule: string) => shown(await opened(await docx(body, rules(rule)))).filter((line) => /[ceh]$/.test(line));
  assert.deepEqual(await numbers(''), ['i. c', 'i. e', 'i. h']);
  assert.deepEqual(await numbers('<w:lvlRestart w:val="0"/>'), ['i. c', 'ii. e', 'iii. h']);
  assert.deepEqual(await numbers('<w:lvlRestart w:val="1"/>'), ['i. c', 'ii. e', 'i. h']);
});

test('random numbering reads and survives edits with the numbers Word prints', async () => {
  const random = randomizer(20261224);
  for (let round = 0; round < 40; round += 1) {
    const source = await docx(randomBody(random), randomNumbering(random));
    const word = visible(await printed(source));
    const json = await opened(source);
    assert.deepEqual(visible(shown(json)), word, `round ${round}`);
    const converted = (await markNumberedParagraphs(await JSZip.loadAsync(source)))?.numbers.map(({ label }) => label) ?? [];
    assert.deepEqual(converted, (await printed(source)).filter((line) => !/^[-*] /.test(line)).map((line) => line.replace(/ l\d+$/, '')), `conversion, round ${round}`);
    const blocks = await stampDocBlocks(source, json.content);
    const edited = structuredClone(json);
    const lists = edited.content.filter((node: any) => node.type === 'orderedList');
    if (!lists.length) continue;
    const target = random.pick<any>(lists);
    const change = random.below(3);
    if (change === 0) target.content.splice(random.below(target.content.length + 1), 0, li('new'));
    else if (change === 1) target.attrs.start = 1 + random.below(7);
    else if (edited.content.length > 1) edited.content.splice(edited.content.indexOf(target), 1);
    const merged = await mergeDocument(source, await written(edited), blocks, edited.content);
    assert.deepEqual(visible(await printed(merged)), visible(shown(edited)), `word after edit, round ${round}`);
    assert.deepEqual(visible(shown(await opened(merged))), visible(shown(edited)), `reopened after edit, round ${round}`);
  }
});

test('a new document prints and reopens with the numbers of the editor', async () => {
  const random = randomizer(7);
  for (let round = 0; round < 40; round += 1) {
    const json = randomDocument(random);
    const bytes = await written(json);
    assert.deepEqual(await printed(bytes), shown(json), `word, round ${round}`);
    assert.deepEqual(visible(shown(await opened(bytes))), shown(json), `reopened, round ${round}`);
  }
});

const NESTED = doc(
  ol({ start: 3 }, li('a'), li('b', ol({ listStyle: 'multi-legal' }, li('c', ol({}, li('d', ol({ start: 2 }, li('e')))))))),
  paragraph('x'),
  ol({ listStyle: 'label:decimal:Điều %N.' }, li('f', ol({ listStyle: 'multi-outline' }, li('g', ol({}, li('h', ol({}, li('i', ol({}, li('j')))))))), ul(li('k', ol({ listStyle: 'label:upper-roman:%N -', start: 4 }, li('l')))))),
);
const NESTED_LABELS = ['3. a', '4. b', '1. c', '1.1. d', '1.1.2. e', 'Điều 1. f', '1. g', 'a. h', 'i. i', '1. j', 'IV - l'];

test('a multilevel list inside another list prints the numbers of the editor in every format', async () => {
  assert.deepEqual(shown(NESTED).filter((line) => !/^[-*] /.test(line)), NESTED_LABELS);
  assert.deepEqual((await printed(await written(NESTED))).filter((line) => !/^[-*] /.test(line)), NESTED_LABELS);
  const lines = jsonToText(NESTED).split('\n').map((line) => line.trim()).filter((line) => line && line !== 'x' && !line.startsWith('•'));
  assert.deepEqual(lines, NESTED_LABELS);
  const words: string[] = [];
  const context: any = { measure: (text: string) => text.length * 7, images: new Map() };
  for (const ops of layoutConversionPages(NESTED, context)) for (const op of ops as any[]) if (op.kind === 'text') words.push(op.text);
  for (const label of NESTED_LABELS) assert.ok(words.includes(label.slice(0, -2)), label);
  const html = conversionDocumentHtml(NESTED, 'T');
  for (const label of ['1.1.', '1.1.2.', 'Điều 1.', 'a.', 'i.', 'IV -']) assert.ok(html.includes(`data-marker="${label}"`), label);
  assert.match(jsonToMarkdown(NESTED), /^3\. a\n4\. b/);
  const latex = await (await exportLatex(NESTED, page, 'T')).blob.text();
  for (const part of ['\\setcounter{enumi}{2}', '\\renewcommand{\\labelenumii}{\\arabic{enumii}.}', '\\renewcommand{\\labelenumiii}{\\arabic{enumii}.\\arabic{enumiii}.}', '\\renewcommand{\\labelenumi}{Điều \\arabic{enumi}.}', '\\renewcommand{\\labelenumiii}{\\alph{enumiii}.}', '\\Roman{enumii} -']) assert.ok(latex.includes(part), part);
});
