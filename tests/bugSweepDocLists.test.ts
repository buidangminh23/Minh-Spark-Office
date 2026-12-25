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

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const RELATIONS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const page: any = { size: 'A4', orientation: 'portrait', margins: { top: 96, right: 96, bottom: 96, left: 96 }, header: '', footer: '', pageNumbers: false };
const elements = (parent: any): any[] => Array.from(parent.childNodes).filter((child: any) => child.nodeType === 1);

const level = (at: number, format: string, text: string) => `<w:lvl w:ilvl="${at}"><w:start w:val="1"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${text}"/></w:lvl>`;
const abstract = (id: number, ...levels: string[]) => `<w:abstractNum w:abstractNumId="${id}">${levels.join('')}</w:abstractNum>`;
const instance = (id: number, abstractId: number, override = '') => `<w:num w:numId="${id}"><w:abstractNumId w:val="${abstractId}"/>${override}</w:num>`;
const PLAIN = abstract(0, level(0, 'decimal', '%1.'), level(1, 'decimal', '%1.%2.'));
const RESTART = '<w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride>';
const plain = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const item = (text: string, numId = 1, at = 0) => `<w:p><w:pPr><w:numPr><w:ilvl w:val="${at}"/><w:numId w:val="${numId}"/></w:numPr></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;

async function word(body: string, numbering: string, styles = '') {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/></Types>');
  zip.file('word/document.xml', `<w:document ${NS}><w:body>${body}<w:sectPr/></w:body></w:document>`);
  zip.file('word/numbering.xml', `<w:numbering ${NS}>${numbering}</w:numbering>`);
  zip.file('word/styles.xml', `<w:styles ${NS}>${styles}</w:styles>`);
  zip.file('word/_rels/document.xml.rels', `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${RELATIONS}/styles" Target="styles.xml"/><Relationship Id="rId2" Type="${RELATIONS}/numbering" Target="numbering.xml"/></Relationships>`);
  return zip.generateAsync({ type: 'uint8array' });
}

async function open(bytes: Uint8Array) {
  const { html } = await importDocxFull(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
  const convert = (element: any): any => {
    const name = element.localName;
    if (name === 'ol' || name === 'ul') {
      const content = elements(element).map((entry) => {
        const blocks = elements(entry).map(convert);
        return { type: 'listItem', content: blocks[0]?.type === 'paragraph' ? blocks : [{ type: 'paragraph', content: [] }, ...blocks] };
      });
      return { type: name === 'ol' ? 'orderedList' : 'bulletList', attrs: { start: Number(element.getAttribute('start') ?? 1), listStyle: element.getAttribute('data-list-style') }, content };
    }
    if (/^h\d$/.test(name)) return { type: 'heading', attrs: { level: Number(name[1]), numberLabel: element.getAttribute('data-number-label') }, content: [{ type: 'text', text: element.textContent }] };
    return { type: 'paragraph', content: [{ type: 'text', text: element.textContent }] };
  };
  const root = new DOMParser().parseFromString(`<root>${html.replace(/<br>/g, '<br/>')}</root>`, 'application/xml').documentElement;
  return { type: 'doc', content: elements(root).map(convert) } as any;
}

function shown(json: any): string[] {
  const lines: string[] = [];
  const write = (label: string, node: any) => {
    const text = (node.content ?? []).map((part: any) => part.text ?? '').join('');
    if (text) lines.push(`${label}${text}`);
  };
  const visit = (nodes: any[], path: number[], outer: string) => {
    for (const node of nodes) {
      if (!/List$/.test(node.type)) {
        write(node.attrs?.numberLabel ? `${node.attrs.numberLabel} ` : '', node);
        continue;
      }
      const ordered = node.type === 'orderedList';
      const style = ordered ? node.attrs.listStyle || (outer === 'multi-legal' ? outer : '') : '';
      node.content.forEach((entry: any, index: number) => {
        const value = (node.attrs.start ?? 1) + index;
        const own = [...path, value];
        const label = listLabel(style);
        const text = label ? labelWith(label.text, numberText(label.format, value), own.join('.')) : style === 'multi-legal' ? `${own.join('.')}.` : `${numberText(style || 'decimal', value)}.`;
        write(`${ordered ? text : '*'} `, entry.content[0]);
        visit(entry.content.slice(1), own, style);
      });
    }
  };
  visit(json.content, [], '');
  return lines;
}

async function edited(source: Uint8Array, change: (json: any) => void) {
  const json = await open(source);
  const blocks = await stampDocBlocks(source, json.content);
  change(json);
  const bytes = await mergeDocument(source, new Uint8Array(await (await exportDocx(json, page, 'T')).arrayBuffer()), blocks!, json.content);
  const zip = await JSZip.loadAsync(bytes);
  const xml = await zip.file('word/document.xml')!.async('string');
  return { editor: shown(json), reopened: shown(await open(bytes)), xml, numbering: await zip.file('word/numbering.xml')!.async('string'), used: [...xml.matchAll(/<w:numId w:val="(\d+)"/g)].map((match) => match[1]) };
}

const textOf = (list: any, at = 0) => list.content[at].content[0].content[0];
const added = (text: string) => ({ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });
const CONTINUED = item('a') + item('b') + plain('giữa') + item('c') + item('d');

test('editing the text of a numbered list keeps the Word list that continues later', async () => {
  const result = await edited(await word(CONTINUED, PLAIN + instance(1, 0)), (json) => { textOf(json.content[0]).text = 'a sửa'; });
  assert.deepEqual(result.reopened, ['1. a sửa', '2. b', 'giữa', '3. c', '4. d']);
  assert.deepEqual(result.used, ['1', '1', '1', '1']);
  const later = await edited(await word(CONTINUED, PLAIN + instance(1, 0)), (json) => { textOf(json.content[2]).text = 'c sửa'; });
  assert.deepEqual(later.reopened, ['1. a', '2. b', 'giữa', '3. c sửa', '4. d']);
  assert.deepEqual(later.used, ['1', '1', '1', '1']);
});

test('items added to or removed from a list leave the numbers of the later list alone', async () => {
  const source = await word(CONTINUED, PLAIN + instance(1, 0));
  const changes: ((json: any) => void)[] = [
    (json) => json.content[0].content.push(added('mới')),
    (json) => json.content[0].content.pop(),
    (json) => json.content.shift(),
    (json) => json.content[2].content.unshift(added('mới')),
    (json) => { json.content[2].attrs.start = 7; },
    (json) => { json.content[0].attrs.listStyle = 'upper-roman'; },
    (json) => { json.content[0].type = 'bulletList'; json.content[0].attrs.listStyle = null; },
    (json) => { json.content[0].content.push(added('mới')); textOf(json.content[2], 1).text = 'd sửa'; },
  ];
  for (const change of changes) {
    const { editor, reopened, xml } = await edited(source, change);
    assert.deepEqual(reopened, editor);
    assert.doesNotMatch(xml, /[\u0001-\u0004]/);
  }
});

test('a changed number format gets its own Word list and the untouched one continues', async () => {
  const { reopened, used, numbering } = await edited(await word(CONTINUED, PLAIN + instance(1, 0)), (json) => { json.content[0].attrs.listStyle = 'upper-roman'; });
  assert.doesNotMatch(numbering, /w15:/);
  assert.deepEqual(reopened, ['I. a', 'II. b', 'giữa', '3. c', '4. d']);
  assert.notEqual(used[0], '1');
});

test('two Word lists on one definition keep their own and their shared counts', async () => {
  const shared = await word(item('a') + item('b') + plain('giữa') + item('c', 2) + item('d', 2), PLAIN + instance(1, 0) + instance(2, 0));
  const text = await edited(shared, (json) => { textOf(json.content[0]).text = 'a sửa'; });
  assert.deepEqual([text.reopened, text.used], [['1. a sửa', '2. b', 'giữa', '3. c', '4. d'], ['1', '1', '2', '2']]);
  const longer = await edited(shared, (json) => json.content[0].content.push(added('mới')));
  assert.deepEqual(longer.reopened, ['1. a', '2. b', '3. mới', 'giữa', '3. c', '4. d']);
  assert.equal(longer.used[3], longer.used[4]);
  const restarted = await word(item('a') + plain('giữa') + item('c', 2) + item('d', 2), PLAIN + instance(1, 0) + instance(2, 0, RESTART));
  const second = await edited(restarted, (json) => { textOf(json.content[2]).text = 'c sửa'; });
  assert.deepEqual([second.reopened, second.used], [['1. a', 'giữa', '1. c sửa', '2. d'], ['1', '2', '2']]);
});

test('a sublist continued after a paragraph keeps the number of its parent', async () => {
  const source = await word(item('a') + item('b') + plain('giữa') + item('b1', 1, 1) + item('b2', 1, 1), PLAIN + instance(1, 0));
  for (const change of [(json: any) => json.content[0].content.shift(), (json: any) => json.content.shift(), (json: any) => json.content[0].content.push(added('mới'))]) {
    const { editor, reopened } = await edited(source, change);
    assert.deepEqual(reopened, editor);
    assert.deepEqual(reopened.slice(-2), ['2.1. b1', '2.2. b2']);
  }
});

test('a list numbered by its paragraph style is renumbered in place', async () => {
  const styled = (text: string) => `<w:p><w:pPr><w:pStyle w:val="Muc"/><w:jc w:val="both"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const styles = '<w:style w:type="paragraph" w:styleId="Muc"><w:name w:val="Muc"/><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr></w:style>';
  const source = await word(styled('a') + plain('giữa') + styled('c'), PLAIN + instance(1, 0), styles);
  const { reopened, xml } = await edited(source, (json) => json.content[0].content.push(added('mới')));
  assert.deepEqual(reopened, ['1. a', '2. mới', 'giữa', '2. c']);
  assert.match(xml, /<w:pStyle w:val="Muc"\/><w:numPr>.*?<\/w:numPr><w:jc w:val="both"\/>/);
});

test('a label the editor simplifies is still the label of Word after a text edit', async () => {
  const mixed = abstract(0, level(0, 'decimal', '%1.'), level(1, 'lowerLetter', '%1.%2)'));
  const { used, numbering } = await edited(await word(item('a') + item('a1', 1, 1) + plain('giữa'), mixed + instance(1, 0)), (json) => { textOf(json.content[0]).text = 'a sửa'; });
  assert.deepEqual(used, ['1', '1']);
  assert.match(numbering, /w:lvlText w:val="%1\.%2\)"/);
});

test('numbers without a closing dot open, export and splice without one', async () => {
  const bare = abstract(0, level(0, 'decimal', '%1'), level(1, 'decimal', '%1.%2'));
  const source = await word(item('a') + item('a1', 1, 1) + item('b') + plain('giữa') + item('c'), bare + instance(1, 0));
  const json = await open(source);
  const labels = ['1 a', '1.1 a1', '2 b', 'giữa', '3 c'];
  assert.deepEqual(shown(json), labels);
  assert.deepEqual(shown(await open(new Uint8Array(await (await exportDocx(json, page, 'T')).arrayBuffer()))), labels);
  const { reopened, used } = await edited(source, (current) => { textOf(current.content[0]).text = 'a sửa'; });
  assert.deepEqual(reopened, ['1 a sửa', ...labels.slice(1)]);
  assert.deepEqual(used, ['1', '1', '1', '1']);
  const half = abstract(0, level(0, 'decimal', '%1.'), level(1, 'decimal', '%1.%2'));
  assert.deepEqual(shown(await open(await word(item('a') + item('a1', 1, 1), half + instance(1, 0)))), ['1. a', '1.1 a1']);
  assert.deepEqual(shown(await open(await word(item('a') + item('a1', 1, 1), PLAIN + instance(1, 0)))), ['1. a', '1.1. a1']);
});

const HEADING = '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr></w:style>';
const heading = (text: string) => `<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;

test('headings that share a level with list items keep their numbers when the items change', async () => {
  const source = await word(heading('A') + item('b') + item('c') + heading('D') + item('d1', 1, 1) + plain('cuối') + heading('E'), PLAIN + instance(1, 0), HEADING);
  assert.deepEqual(shown(await open(source)), ['1. A', '2. b', '3. c', '4. D', '4.1. d1', 'cuối', '5. E']);
  const changes: ((json: any) => void)[] = [
    (json) => json.content[1].content.push(added('mới')),
    (json) => json.content[1].content.pop(),
    (json) => json.content.splice(1, 1),
    (json) => { json.content[1].attrs.listStyle = 'upper-roman'; },
    (json) => { json.content[1].content.shift(); json.content[2].content[0].text = 'D sửa'; },
  ];
  for (const change of changes) {
    const { editor, reopened, xml } = await edited(source, change);
    assert.deepEqual(reopened, editor);
    assert.match(reopened.join('|'), /4\. D(?: sửa)?\|4\.1\. d1\|cuối\|5\. E$/);
    assert.doesNotMatch(xml, /[\u0001-\u0004]/);
  }
  const text = await edited(source, (json) => { textOf(json.content[1]).text = 'b sửa'; });
  assert.equal(text.numbering.match(/<w:num /g)?.length, 1);
});

test('a parent number typed under a heading replaces the number of the heading', async () => {
  const source = await word(heading('A') + item('a1', 1, 1) + item('a2', 1, 1), PLAIN + instance(1, 0), HEADING);
  const { reopened } = await edited(source, (json) => { json.content[1].attrs.start = 4; });
  assert.deepEqual(reopened, ['1. A', '4.1. a1', '4.2. a2']);
});

test('a list that starts at the second level after another list opens with its own numbers', async () => {
  const letters = abstract(1, level(0, 'lowerLetter', '%1)'), level(1, 'bullet', '-'));
  const outline = abstract(2, level(0, 'decimal', '%1.'), level(1, 'decimal', '%2.'));
  const definitions = PLAIN + letters + outline + instance(1, 0) + instance(2, 1) + instance(3, 2);
  assert.deepEqual(shown(await open(await word(item('a', 2) + item('b', 2) + item('c', 1, 1) + item('d', 1, 1) + item('e', 1), definitions))), ['a) a', 'b) b', '1.1. c', '1.2. d', '2. e']);
  assert.deepEqual(shown(await open(await word(item('a') + item('b') + item('c', 3, 1) + item('d'), definitions))), ['1. a', '2. b', '1. c', '3. d']);
  assert.deepEqual(shown(await open(await word(item('c', 1, 1) + plain('giữa') + item('d'), definitions))), ['1.1. c', 'giữa', '2. d']);
  const mixed = await word(item('a', 2) + item('c', 1, 1) + plain('giữa') + item('d', 1, 1), definitions);
  const { editor, reopened } = await edited(mixed, (json) => { textOf(json.content[0]).text = 'a sửa'; });
  assert.deepEqual([editor, reopened], [['a) a sửa', '1.1. c', 'giữa', '1.2. d'], ['a) a sửa', '1.1. c', 'giữa', '1.2. d']]);
});

test('a bullet of another list still nests under the item above it', async () => {
  const bullets = abstract(1, level(0, 'bullet', '-'), level(1, 'bullet', '-'));
  const json = await open(await word(item('a') + item('b', 2, 1) + item('c'), PLAIN + bullets + instance(1, 0) + instance(2, 1)));
  assert.equal(json.content.length, 1);
  assert.deepEqual(shown(json), ['1. a', '* b', '2. c']);
});

test('nested lists in the default style are numbered 1. in Word like in the editor', async () => {
  const list = (content: any[], start = 1) => ({ type: 'orderedList', attrs: { start, listStyle: null }, content });
  const nested = (text: string, ...inner: any[]) => ({ type: 'listItem', content: [...added(text).content, ...inner] });
  for (const start of [1, 3]) {
    const json = { type: 'doc', content: [list([nested('a', list([nested('b', list([added('c')]))], start)), added('d')])] };
    const bytes = new Uint8Array(await (await exportDocx(json as any, page, 'T')).arrayBuffer());
    const zip = await JSZip.loadAsync(bytes);
    const [numbering, xml] = await Promise.all(['numbering', 'document'].map((part) => zip.file(`word/${part}.xml`)!.async('string')));
    for (const [, at, numId] of xml.matchAll(/<w:ilvl w:val="(\d)"\/><w:numId w:val="(\d+)"/g)) {
      const own = new RegExp(`<w:num [^>]*w:numId="${numId}"[^>]*><w:abstractNumId w:val="(\\d+)"`).exec(numbering)![1];
      const definition = new RegExp(`<w:abstractNum [^>]*w:abstractNumId="${own}"[\\s\\S]*?</w:abstractNum>`).exec(numbering)![0];
      assert.match(definition, new RegExp(`<w:lvl w:ilvl="${at}"[^>]*>(?:(?!</w:lvl>).)*<w:numFmt w:val="decimal"/>(?:(?!</w:lvl>).)*<w:lvlText w:val="%${Number(at) + 1}\\."/>`));
    }
    assert.deepEqual(shown(await open(bytes)), shown(json));
  }
});
