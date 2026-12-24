import assert from 'node:assert/strict';
import test from 'node:test';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import JSZip from 'jszip';
import { Schema } from 'prosemirror-model';
import { EditorState } from 'prosemirror-state';
import { history, redo, undo } from 'prosemirror-history';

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
const { HeadingNumbers } = await import('../src/editors/doc/headingNumbering.ts');

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const RELATIONS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const page: any = { size: 'A4', orientation: 'portrait', margins: { top: 96, right: 96, bottom: 96, left: 96 }, header: '', footer: '', pageNumbers: false };
const elements = (parent: any): any[] => Array.from(parent.childNodes).filter((child: any) => child.nodeType === 1);

const level = (at: number, format: string, text: string) => `<w:lvl w:ilvl="${at}"><w:start w:val="1"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${text}"/></w:lvl>`;
const abstract = (id: number, ...levels: string[]) => `<w:abstractNum w:abstractNumId="${id}">${levels.join('')}</w:abstractNum>`;
const instance = (id: number, abstractId: number, override = '') => `<w:num w:numId="${id}"><w:abstractNumId w:val="${abstractId}"/>${override}</w:num>`;
const plain = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const titled = (text: string, at: number) => `<w:p><w:pPr><w:pStyle w:val="Heading${at}"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;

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

const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    paragraph: { group: 'block', content: 'text*' },
    heading: { group: 'block', content: 'text*', defining: true, attrs: { level: { default: 1 }, numberLabel: { default: null } } },
    text: {},
  },
});
const heading = (text: string, at: number, numberLabel: string | null = null) => ({ type: 'heading', attrs: { level: at, numberLabel }, content: [{ type: 'text', text }] });
const paragraph = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const start = (doc: any): any => EditorState.create({ doc: schema.nodeFromJSON(doc), plugins: [...(HeadingNumbers.config.addProseMirrorPlugins as any).call({}), history({ newGroupDelay: 0 })] });
const labels = (doc: any): string[] => doc.content.filter((node: any) => node.type === 'heading').map((node: any) => `${node.attrs.numberLabel ?? '-'} ${node.content[0].text}`);
const numbers = (state: any) => labels(state.doc.toJSON());

function find(state: any, text: string) {
  let found = -1;
  state.doc.forEach((node: any, offset: number) => { if (node.textContent === text) found = offset; });
  return found;
}
const insert = (state: any, before: string, ...nodes: any[]) => state.apply(state.tr.insert(find(state, before), nodes.map((node) => schema.nodeFromJSON(node))));
const relevel = (state: any, text: string, at: number) => {
  const position = find(state, text);
  return state.apply(state.tr.setNodeMarkup(position, schema.nodes.heading, { ...state.doc.nodeAt(position).attrs, level: at }));
};
const remove = (state: any, text: string) => {
  const position = find(state, text);
  return state.apply(state.tr.delete(position, position + state.doc.nodeAt(position).nodeSize));
};
const run = (state: any, command: any) => {
  let next = state;
  command(state, (transaction: any) => { next = state.apply(transaction); });
  return next;
};

const SAMPLE = { type: 'doc', content: [heading('a', 1, 'Chương I.'), heading('b', 2, '1.1.'), heading('c', 2, '1.2.'), paragraph('text'), heading('d', 1, 'Chương II.'), heading('e', 2, '2.1.')] };

test('heading numbers follow inserts, deletes, promotions, demotions, undo and redo', () => {
  const before = start(SAMPLE);
  const added = insert(before, 'd', heading('new', 1));
  assert.deepEqual(numbers(added), ['Chương I. a', '1.1. b', '1.2. c', 'Chương II. new', 'Chương III. d', '3.1. e']);
  const undone = run(added, undo);
  assert.ok(undone.doc.eq(before.doc));
  assert.ok(run(undone, redo).doc.eq(added.doc));
  assert.deepEqual(numbers(remove(before, 'b')), ['Chương I. a', '1.1. c', 'Chương II. d', '2.1. e']);
  assert.deepEqual(numbers(relevel(before, 'c', 1)), ['Chương I. a', '1.1. b', 'Chương II. c', 'Chương III. d', '3.1. e']);
  assert.deepEqual(numbers(relevel(before, 'd', 2)), ['Chương I. a', '1.1. b', '1.2. c', '1.3. d', '1.4. e']);
});

test('pasted headings take the numbers of their new place', () => {
  const pasted = insert(start(SAMPLE), 'd', heading('x', 1, 'Chương II.'), heading('y', 2, '2.1.'));
  assert.deepEqual(numbers(pasted), ['Chương I. a', '1.1. b', '1.2. c', 'Chương II. x', '2.1. y', 'Chương III. d', '3.1. e']);
});

test('headings whose number is typed text are left alone', () => {
  const typed = { type: 'doc', content: [heading('Điều 1. Phạm vi', 1), heading('Điều 2. Đối tượng', 1)] };
  const state = insert(start(typed), 'Điều 2. Đối tượng', heading('Mới', 1));
  assert.deepEqual(numbers(state), ['- Điều 1. Phạm vi', '- Mới', '- Điều 2. Đối tượng']);
  const mixed = insert(start(SAMPLE), 'd', heading('Điều 7. Khác', 2));
  assert.deepEqual(numbers(mixed).slice(2, 5), ['1.2. c', '- Điều 7. Khác', 'Chương II. d']);
});

test('one edit in a document with 2,000 headings stays a single step and keeps every number right', () => {
  const content: any[] = [];
  for (let index = 0; index < 2000; index += 1) {
    const chapter = Math.floor(index / 10) + 1;
    content.push(index % 10 ? heading(`h${index}`, 2, `${chapter}.${index % 10}.`) : heading(`h${index}`, 1, `${chapter}.`), paragraph(`p${index}`));
  }
  const before = start({ type: 'doc', content });
  const { state, transactions } = before.applyTransaction(before.tr.insert(0, schema.nodeFromJSON(heading('new', 1))));
  assert.equal(transactions.reduce((total: number, transaction: any) => total + transaction.steps.length, 0), 2);
  assert.equal(numbers(state)[0], '1. new');
  assert.equal(numbers(state).at(-1), '201.9. h1999');
  assert.equal(before.applyTransaction(before.tr.insertText('x', before.doc.content.size - 1)).transactions.length, 1);
});

const HEADING_LEVELS = abstract(0, level(0, 'upperRoman', 'Chương %1.'), level(1, 'decimal', '%1.%2.').replace('<w:lvlText', '<w:isLgl/><w:lvlText'), level(2, 'lowerLetter', '%3)'));
const HEADING_STYLES = [1, 2, 3].map((at) => `<w:style w:type="paragraph" w:styleId="Heading${at}"><w:name w:val="heading ${at}"/><w:pPr><w:numPr><w:ilvl w:val="${at - 1}"/><w:numId w:val="1"/></w:numPr><w:outlineLvl w:val="${at - 1}"/></w:pPr></w:style>`).join('');

async function edited(edit: (state: any) => any) {
  const source = new Uint8Array(await word(['a:1', 'b:2', 'c:2', 'd:1', 'e:2', 'f:2'].map((entry) => titled(entry[0], Number(entry[2]))).join('') + plain('end'), HEADING_LEVELS + instance(1, 0), HEADING_STYLES));
  const opened = await open(source);
  const stamps = await stampDocBlocks(source, opened.content);
  const doc = edit(start(opened)).doc.toJSON();
  const fresh = new Uint8Array(await (await exportDocx(doc, page, 'T')).arrayBuffer());
  const saved = new Uint8Array(await mergeDocument(source, fresh, stamps!, doc.content));
  return { doc, fresh, saved };
}

test('saved and exported Word files reopen with the numbers the editor shows', async () => {
  const edits: [(state: any) => any, string[]][] = [
    [(state) => insert(state, 'd', heading('new', 1)), ['Chương I. a', '1.1. b', '1.2. c', 'Chương II. new', 'Chương III. d', '3.1. e', '3.2. f']],
    [(state) => relevel(remove(state, 'b'), 'e', 1), ['Chương I. a', '1.1. c', 'Chương II. d', 'Chương III. e', '3.1. f']],
    [(state) => insert(state, 'c', heading('deep', 3)), ['Chương I. a', '1.1. b', '- deep', '1.2. c', 'Chương II. d', '2.1. e', '2.2. f']],
  ];
  for (const [edit, expected] of edits) {
    const { doc, fresh, saved } = await edited(edit);
    assert.deepEqual(labels(doc), expected);
    assert.deepEqual(labels(await open(saved)), expected);
    assert.deepEqual(labels(await open(fresh)), expected);
  }
});

test('a heading without a number is saved with its style numbering switched off', async () => {
  const { saved } = await edited((state) => insert(state, 'c', heading('deep', 3)));
  const xml = await (await JSZip.loadAsync(saved)).file('word/document.xml')!.async('string');
  const written = xml.split('<w:p>').find((part) => part.includes('deep')) ?? xml.slice(xml.lastIndexOf('<w:p', xml.indexOf('deep')), xml.indexOf('deep'));
  assert.match(written, /<w:numId w:val="0"\/>/);
});

test('a heading that skips a level is exported with the number the editor shows', async () => {
  const doc = { type: 'doc', content: [heading('a', 2, 'Điều 1.'), heading('b', 1, 'Chương I'), heading('c', 3, 'b)'), heading('d', 2, 'Điều 1.')] };
  const fresh = new Uint8Array(await (await exportDocx(doc, page, 'T')).arrayBuffer());
  assert.deepEqual(labels(await open(fresh)), labels(doc));
});
