import assert from 'node:assert/strict';
import test from 'node:test';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import JSZip from 'jszip';
import { getSchema } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { DOMParser as SchemaParser } from '@tiptap/pm/model';
import { EditorState } from '@tiptap/pm/state';

const proto: any = Object.getPrototypeOf(new DOMParser().parseFromString('<a/>', 'application/xml').documentElement);
Object.defineProperty(proto, 'children', { get() { return Array.from(this.childNodes).filter((n: any) => n.nodeType === 1); }, configurable: true });
Object.defineProperty(proto, 'parentElement', { get() { return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null; }, configurable: true });
const originalNS = proto.getAttributeNS;
proto.getAttributeNS = function (ns: string, name: string) { return this.hasAttributeNS(ns, name) ? originalNS.call(this, ns, name) : null; };
const originalAttr = proto.getAttribute;
proto.getAttribute = function (name: string) { return this.hasAttribute(name) ? originalAttr.call(this, name) : null; };
Object.assign(globalThis, { DOMParser, XMLSerializer });
const { extractHtmlBody, importDocxFull } = await import('../src/lib/docxImport.ts');
const { exportDocx, wordBookmark } = await import('../src/lib/docxConvert.ts');
const { mergeDocument, stampDocBlocks, xmlText } = await import('../src/lib/docxPreserve.ts');
const { colorHex } = await import('../src/lib/docColors.ts');
const { exportEpub, exportOdt, exportRtf } = await import('../src/lib/docExports.ts');
const { exportLatex, jsonToText } = await import('../src/lib/docOtherFormats.ts');
const { jsonToMarkdown } = await import('../src/lib/docMarkdown.ts');
const { ommlToLatex } = await import('../src/lib/ommlLatex.ts');
const { flattenForExport } = await import('../src/editors/doc/docFlatten.ts');
const { testCondition } = await import('../src/editors/doc/mailMerge.ts');
const { parseDelimited } = await import('../src/editors/doc/docTools.ts');
const { DeletionMark, InsertionMark } = await import('../src/editors/doc/trackChanges.ts');
const { AutoCorrect, ListStyles } = await import('../src/editors/doc/extensionsExtra.ts');

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const page: any = { size: 'A4', orientation: 'portrait', margins: { top: 96, right: 96, bottom: 96, left: 96 }, header: '', footer: '', pageNumbers: false };
const t = (text: string, ...marks: any[]) => ({ type: 'text', text, ...(marks.length ? { marks: marks.map((mark) => (typeof mark === 'string' ? { type: mark } : mark)) } : {}) });
const p = (...content: any[]) => ({ type: 'paragraph', content: content.map((item) => (typeof item === 'string' ? t(item) : item)) });
const li = (...content: any[]) => ({ type: 'listItem', content });
const ol = (attrs: any, ...content: any[]) => ({ type: 'orderedList', attrs, content });
const doc = (...content: any[]): any => ({ type: 'doc', content });
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const fldChar = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
const field = (code: string, shown = '1') => `${fldChar('begin')}<w:r><w:instrText xml:space="preserve"> ${code} </w:instrText></w:r>${fldChar('separate')}${shown.startsWith('<') ? shown : run(shown)}${fldChar('end')}`;
const rels = (entries: [string, string, string, string?][]) => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${entries.map(([id, kind, target, mode]) => `<Relationship Id="${id}" Type="${REL}/${kind}" Target="${target}"${mode ? ` TargetMode="${mode}"` : ''}/>`).join('')}</Relationships>`;

async function pack(body: string, parts: Record<string, string> = {}, main = 'word/document.xml') {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>');
  zip.file(main, `<?xml version="1.0"?><w:document ${NS}><w:body>${body}</w:body></w:document>`);
  for (const [name, content] of Object.entries(parts)) zip.file(name, content);
  return zip.generateAsync({ type: 'uint8array' });
}
const open = (bytes: Uint8Array) => importDocxFull(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
const read = async (body: string, parts: Record<string, string> = {}, main?: string) => open(await pack(body, parts, main));
const partsOf = async (blob: Blob | Uint8Array) => {
  const zip = await JSZip.loadAsync(blob instanceof Blob ? await blob.arrayBuffer() : blob);
  return (name: string) => zip.file(name)?.async('string') ?? Promise.resolve('');
};
const exported = async (json: any, comments: any[] = []) => partsOf(await exportDocx(json, page, 'T', comments));
const reopened = async (json: any) => (await importDocxFull(await (await exportDocx(json, page, 'T')).arrayBuffer())).html;

test('a tracked deletion is read before a plain strike', () => {
  const rules: any[] = SchemaParser.fromSchema(getSchema([StarterKit, InsertionMark, DeletionMark] as any)).rules;
  assert.equal(rules.find((rule) => /^(?:del|s)\b/.test(rule.tag ?? ''))?.mark, 'deletion');
});

test('colours of every CSS notation reach Word as six digits', async () => {
  assert.deepEqual(['#abc', '#A1B2C3', '#a1b2c380', 'rgb(255, 0, 16)', 'rgba(1,2,3,0)', 'red', 'inherit', 'auto', ''].map(colorHex), ['aabbcc', 'a1b2c3', 'a1b2c3', 'ff0010', null, 'ff0000', null, null, null]);
  const xml = await (await exported(doc(p(t('x', { type: 'textStyle', attrs: { color: 'rgb(255, 0, 16)' } })))))('word/document.xml');
  assert.match(xml, /<w:color w:val="FF0010"\/>/);
  const named = await (await exported(doc(p(t('x', { type: 'textStyle', attrs: { color: 'red' } }), t('y', { type: 'textStyle', attrs: { color: '#abc' } })))))('word/document.xml');
  assert.deepEqual([...named.matchAll(/<w:color w:val="(\w+)"/g)].map((match) => match[1]), ['FF0000', 'AABBCC']);
});

const autoCorrected = (typed: string) => {
  const schema = getSchema([StarterKit]);
  const rules: any[] = (AutoCorrect.config.addInputRules as any).call({ storage: (AutoCorrect.config.addStorage as any)(), options: {} });
  let state = EditorState.create({ schema, doc: schema.node('doc', null, [schema.node('paragraph')]) });
  for (const char of typed) {
    const { from, to, $from } = state.selection;
    const before = $from.parent.textBetween(0, $from.parentOffset) + char;
    let next: any = null;
    for (const rule of rules) {
      const match = rule.find instanceof RegExp ? rule.find.exec(before) : null;
      if (!match) continue;
      const tr = state.tr;
      const live = Object.create(state, { tr: { get: () => tr }, doc: { get: () => tr.doc } });
      if (rule.handler({ state: live, range: { from: from - (match[0].length - char.length), to }, match }) !== null && tr.steps.length) { next = tr; break; }
    }
    state = state.apply(next ?? state.tr.insertText(char, from, to));
  }
  return state.doc.textContent;
};

test('autocorrect leaves dates, web addresses and mail addresses alone', () => {
  assert.equal(autoCorrected('Ngày 11/2/2026 '), 'Ngày 11/2/2026 ');
  assert.equal(autoCorrected('Lấy 1/2 cốc'), 'Lấy ½ cốc');
  assert.equal(autoCorrected('https://a.vn/x--y/1/2 x'), 'https://a.vn/x--y/1/2 x');
  assert.equal(autoCorrected('nam@b.vn '), 'nam@b.vn ');
  assert.equal(autoCorrected('xin chào. bạn'), 'Xin chào. Bạn');
});

test('endnotes leave as Word endnotes and return', async () => {
  const json = doc(p('a', { type: 'footnote', attrs: { kind: 'end', text: 'cuối' } }, { type: 'footnote', attrs: { text: 'chân' } }));
  const part = await exported(json);
  assert.match(await part('word/document.xml'), /<w:endnoteReference w:id="1"\/>[\s\S]*<w:footnoteReference w:id="1"\/>/);
  assert.match(await part('word/endnotes.xml'), /cuối/);
  assert.match(await reopened(json), /data-footnote="cuối"[^>]*data-kind="end"/);
});

test('an edited original gains the endnote and comment parts it never had', async () => {
  const original = await pack('<w:p><w:r><w:t>one</w:t></w:r></w:p><w:p><w:r><w:t>two</w:t></w:r></w:p>', { 'word/_rels/document.xml.rels': rels([['rId1', 'styles', 'styles.xml']]), 'word/styles.xml': `<w:styles ${NS}/>` });
  const blocks = await stampDocBlocks(original, [p('one'), p('two')]);
  assert.ok(blocks);
  const edited = doc(p('one'), p(t('two', { type: 'comment', attrs: { commentId: 'c' } }), { type: 'footnote', attrs: { kind: 'end', text: 'cuối' } }));
  const generated = new Uint8Array(await (await exportDocx(edited, page, 'T', [{ id: 'c', author: 'Nam', text: 'góp ý', createdAt: 5, resolved: false }] as any)).arrayBuffer());
  const part = await partsOf(await mergeDocument(original, generated, blocks, edited.content));
  const xml = await part('word/document.xml');
  const [, note] = /<w:endnoteReference w:id="(\d+)"/.exec(xml)!;
  const [, comment] = /<w:commentReference w:id="(\d+)"/.exec(xml)!;
  assert.match(await part('word/endnotes.xml'), new RegExp(`w:id="${note}"[\\s\\S]*cuối`));
  assert.match(await part('word/comments.xml'), new RegExp(`w:id="${comment}"[\\s\\S]*góp ý`));
  assert.match(await part('word/_rels/document.xml.rels'), /endnotes\.xml[\s\S]*comments\.xml|comments\.xml[\s\S]*endnotes\.xml/);
  assert.match(await part('[Content_Types].xml'), /endnotes\+xml/);
  assert.match(await part('[Content_Types].xml'), /comments\+xml/);
});

test('comments and replies cover their text once in Word', async () => {
  const mark = { type: 'comment', attrs: { commentId: 'c' } };
  const part = await exported(doc(p('a', t('b', mark), t('c', mark, 'bold')), p(t('d', mark))), [{ id: 'c', author: 'Lê Nam', text: 'x\ny', createdAt: 5, resolved: true, replies: [{ id: 'r', author: 'B', text: 'trả lời', createdAt: 6 }] }]);
  const xml = await part('word/document.xml');
  for (const tag of ['commentRangeStart', 'commentRangeEnd', 'commentReference']) assert.deepEqual([...xml.matchAll(new RegExp(`<w:${tag} w:id="(\\d)"`, 'g'))].map((match) => match[1]), ['0', '1'], tag);
  assert.ok(xml.indexOf('commentRangeStart') < xml.indexOf('>b<') && xml.indexOf('commentRangeEnd') > xml.indexOf('>d<'));
  const comments = await part('word/comments.xml');
  assert.match(comments, /w:author="Lê Nam"/);
  assert.match(comments, /trả lời/);
  assert.doesNotMatch(await (await exported(doc(p(t('b', mark)))))('word/document.xml'), /commentRange/);
});

test('table column widths come in under the attribute the editor reads', async () => {
  const cell = (text: string) => `<w:tc><w:p>${run(text)}</w:p></w:tc>`;
  const { html } = await read(`<w:tbl><w:tblGrid><w:gridCol w:w="1500"/><w:gridCol w:w="6000"/></w:tblGrid><w:tr>${cell('a')}${cell('b')}</w:tr></w:tbl>`);
  assert.deepEqual([...html.matchAll(/ colwidth="(\d+)"/g)].map((match) => match[1]), ['100', '400']);
});

test('indented HTML is collapsed like a browser and preformatted text is not', () => {
  assert.equal(extractHtmlBody('<html><body>\n  <p>\n    Họ   tên:\n <b>Nam</b> <i>A</i>\n  </p>\n  <ul>\n <li> x </li>\n</ul><pre> a\n   b </pre>\n</body></html>'), '<p>Họ tên: <b>Nam</b> <i>A</i></p><ul><li>x</li></ul><pre> a\n   b </pre>');
  assert.equal(extractHtmlBody('<p>a <br> b <!-- c -->d &lt; 3 < 4</p>'), '<p>a<br>b d &lt; 3 < 4</p>');
});

const region = async (footer: string, sect = '') => (await read(`<w:p>${run('x')}</w:p><w:sectPr><w:footerReference w:type="default" r:id="rId1"/>${sect}</w:sectPr>`, { 'word/_rels/document.xml.rels': rels([['rId1', 'footer', 'footer1.xml']]), 'word/footer1.xml': `<w:ftr ${NS}>${footer}</w:ftr>` })).page;

test('tabs of a footer decide the left, centre and right parts', async () => {
  assert.equal((await region(`<w:p>${run('Trái')}<w:r><w:tab/></w:r>${run('Giữa')}<w:r><w:tab/></w:r>${run('Phải')}</w:p>`)).footer, 'Trái\tGiữa\tPhải');
  assert.equal((await region(`<w:p><w:pPr><w:tabs><w:tab w:val="right" w:pos="9000"/></w:tabs></w:pPr>${run('Trái')}<w:r><w:tab/><w:t>Phải</w:t></w:r></w:p>`)).footer, 'Trái\t\tPhải');
  assert.equal((await region(`<w:p><w:pPr><w:jc w:val="center"/></w:pPr>${run('Giữa')}</w:p>`)).footer, '\tGiữa');
});

test('page numbers beside footer text and in dashes keep place and shape', async () => {
  const beside = await region(`<w:p>${run('Công ty')}<w:r><w:tab/></w:r><w:r><w:tab/></w:r>${field('PAGE')}</w:p>`);
  assert.deepEqual([beside.footer, beside.pageNumbers, beside.pageNumberPosition, beside.pageNumberFormat], ['Công ty', true, 'bottom-right', 'plain']);
  const dashed = await region(`<w:p><w:pPr><w:jc w:val="center"/></w:pPr>${run('- ')}${field('PAGE')}${run(' -')}</w:p>`);
  assert.deepEqual([dashed.footer, dashed.pageNumberPosition, dashed.pageNumberFormat], ['', 'bottom-center', 'dash']);
  assert.equal((await region(`<w:p>${field('PAGE')}</w:p>`, '<w:pgNumType w:start="0"/>')).pageNumberStart, 0);
  assert.equal((await region(`<w:p>${field('PAGE')}</w:p>`, '<w:pgNumType w:fmt="decimal"/>')).pageNumberStart, undefined);
});

test('document defaults and the default paragraph style shape unstyled paragraphs', async () => {
  const styles = `<w:styles ${NS}><w:docDefaults><w:pPrDefault><w:pPr><w:spacing w:before="40" w:after="160" w:line="259" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Thuong"><w:name w:val="Normal"/><w:pPr><w:jc w:val="both"/></w:pPr><w:rPr><w:b/><w:sz w:val="26"/></w:rPr></w:style></w:styles>`;
  const { html, page: opened } = await read(`<w:p>${run('x')}</w:p>`, { 'word/styles.xml': styles });
  assert.match(html, /text-align: ?justify/);
  assert.match(html, /<strong>x<\/strong>/);
  assert.doesNotMatch(html, /font-size/);
  const { before, after, line } = opened.styles!.normal;
  assert.deepEqual([before, after, line], [2, 8, 1.08]);
});

test('mail merge text is flattened before it becomes Word files', () => {
  const editor: any = { getJSON: () => doc(p('gốc')), state: {}, storage: {} };
  const merged = doc(p('Kính gửi ', { type: 'smartChip', attrs: { value: 'Nam' } }), { type: 'endnoteList', attrs: {} });
  assert.deepEqual(flattenForExport(editor, { source: merged, realNotes: true }), doc(p('Kính gửi ', { ...t('Nam'), marks: undefined })));
  const heading = doc({ type: 'heading', attrs: { level: 1, numberLabel: 'Chương I.' }, content: [t('Mở đầu')] });
  assert.equal(jsonToText(flattenForExport(editor, { source: heading, numberedHeadings: true })).trim(), 'Chương I. Mở đầu');
});

const level = (index: number, format: string, text: string, extra = '') => `<w:lvl w:ilvl="${index}"><w:start w:val="1"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${text}"/>${extra}</w:lvl>`;
const numbering = (...levels: string[]) => ({ 'word/numbering.xml': `<w:numbering ${NS}><w:abstractNum w:abstractNumId="0">${levels.join('')}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>` });
const numbered = (text: string, at = 0, style = '') => `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ''}<w:numPr><w:ilvl w:val="${at}"/><w:numId w:val="1"/></w:numPr></w:pPr>${run(text)}</w:p>`;
const listStyles = (html: string) => [...html.matchAll(/<[ou]l( data-list-style="([^"]*)")?/g)].map((match) => match[2] ?? '');

test('list labels and bullet glyphs of Word are recognised', async () => {
  const styleOf = async (...levels: string[]) => listStyles((await read(numbered('a') + (levels.length > 1 ? numbered('b', 1) : ''), numbering(...levels))).html);
  assert.deepEqual(await styleOf(level(0, 'decimal', 'Điều %1.')), ['label:decimal:Điều %N.']);
  assert.deepEqual(await styleOf(level(0, 'lowerLetter', '%1)')), ['label:lower-alpha:%N)']);
  assert.deepEqual(await styleOf(level(0, 'decimal', '%1.'), level(1, 'decimal', '%1.%2.')), ['multi-legal', '']);
  assert.deepEqual(await styleOf(level(0, 'bullet', '\uf0a7', '<w:rPr><w:rFonts w:ascii="Wingdings"/></w:rPr>')), ['square']);
  assert.deepEqual(await styleOf(level(0, 'bullet', '\uf0b7', '<w:rPr><w:rFonts w:ascii="Symbol"/></w:rPr>')), ['']);
});

test('numbered headings show the number Word shows', async () => {
  const styles = `<w:styles ${NS}><w:style w:type="paragraph" w:styleId="H1"><w:name w:val="heading 1"/></w:style><w:style w:type="paragraph" w:styleId="H2"><w:name w:val="heading 2"/></w:style></w:styles>`;
  const { html } = await read(numbered('a', 0, 'H1') + numbered('b', 1, 'H2') + numbered('c', 1, 'H2') + numbered('d', 0, 'H1'), { 'word/styles.xml': styles, ...numbering(level(0, 'upperRoman', 'Chương %1'), level(1, 'decimal', '%2.')) });
  assert.deepEqual([...html.matchAll(/data-number-label="([^"]+)"/g)].map((match) => match[1]), ['Chương I', '1.', '2.', 'Chương II']);
});

test('labelled lists and headings survive a Word round trip and reach RTF and ODT', async () => {
  const json = doc({ type: 'heading', attrs: { level: 1, numberLabel: 'Chương I.' }, content: [t('Mở')] }, ol({ listStyle: 'label:decimal:Điều %N.' }, li(p('a')), li(p('b'))), ol({ listStyle: 'multi-legal' }, li(p('c'), ol({}, li(p('d'))))));
  const html = await reopened(json);
  assert.match(html, /data-number-label="Chương I\."/);
  assert.deepEqual(listStyles(html), ['label:decimal:Điều %N.', 'multi-legal', '']);
  const rtf = await exportRtf(json, page).text();
  assert.match(rtf, /i\\u7873\?u 2\./);
  assert.match(rtf, /1\.1\./);
  assert.match(await (await partsOf(await exportOdt(json, page, 'T')))('content.xml'), /style:num-prefix="Điều " style:num-suffix="\."/);
  const attribute: any = (ListStyles.config.addGlobalAttributes as any).call({ options: {} }).find((item: any) => item.attributes.listStyle).attributes.listStyle;
  assert.match(attribute.renderHTML({ listStyle: 'label:decimal:Điều %N.' }).style, /--list-marker: "Điều " counter\(list-item, decimal\) "\. "/);
});

test('text deleted under tracking is absent from every other format', async () => {
  const gone = { type: 'deletion', attrs: { author: 'A', date: 1 } };
  const json = doc(p('giữ', t('bỏđi', gone)), { type: 'bulletList', content: [li(p(t('bỏđi', { type: 'deletion', attrs: { scope: 'a' } }))), li(p('còn'))] });
  const epub = await JSZip.loadAsync(await (await exportEpub(json, page, 'T')).arrayBuffer());
  const book = (await Promise.all(Object.keys(epub.files).filter((name) => name.endsWith('.xhtml')).map((name) => epub.file(name)!.async('string')))).join('');
  const outputs = [await exportRtf(json, page).text(), await (await partsOf(await exportOdt(json, page, 'T')))('content.xml'), book, await jsonToMarkdown(json), jsonToText(json), await (await exportLatex(json, page, 'T')).blob.text()];
  for (const output of outputs) {
    assert.doesNotMatch(output, /bỏđi|b\\u7887\?/);
    assert.match(output, /còn|c\\u242\?n|c\\'f2n/);
  }
});

test('superscript and subscript reach EPUB', async () => {
  const epub = await JSZip.loadAsync(await (await exportEpub(doc(p('x', t('2', 'superscript'), t('i', 'subscript'))), page, 'T')).arrayBuffer());
  const book = (await Promise.all(Object.keys(epub.files).filter((name) => name.endsWith('.xhtml')).map((name) => epub.file(name)!.async('string')))).join('');
  assert.match(book, /x<sup>2<\/sup><sub>i<\/sub>/);
});

test('a tracked link keeps both the revision and the address', async () => {
  const link = { type: 'link', attrs: { href: 'https://a.vn' } };
  const xml = await (await exported(doc(p(t('mới', link, { type: 'insertion', attrs: { author: 'A', date: 5 } }), t('cũ', link, { type: 'deletion', attrs: { author: 'A', date: 5 } })))))('word/document.xml');
  assert.match(xml, /<w:hyperlink[^>]*><w:ins [\s\S]*?mới[\s\S]*?<\/w:ins><\/w:hyperlink>/);
  assert.match(xml, /<w:hyperlink[^>]*><w:del [\s\S]*?cũ[\s\S]*?<\/w:del><\/w:hyperlink>/);
});

test('hyperlink fields, bookmarks and anchors become working links', async () => {
  const { html } = await read(`<w:p><w:bookmarkStart w:id="1" w:name="moc"/>${run('đích')}<w:bookmarkEnd w:id="1"/></w:p><w:p>${field('HYPERLINK "https://a.vn/x"', 'web')}${field('HYPERLINK \\l "moc"', 'nhảy')}<w:hyperlink w:anchor="moc">${run('về')}</w:hyperlink><w:hyperlink r:id="rId9" w:anchor="p2">${run('xa')}</w:hyperlink></w:p>`, { 'word/_rels/document.xml.rels': rels([['rId9', 'hyperlink', 'https://b.vn/', 'External']]) });
  assert.match(html, /<span data-bookmark="moc"><\/span>đích/);
  assert.deepEqual([...html.matchAll(/<a href="([^"]+)">([^<]+)</g)].map((match) => [match[1], match[2]]), [['https://a.vn/x', 'web'], ['#bm-moc', 'nhảy'], ['#bm-moc', 'về'], ['https://b.vn/#p2', 'xa']]);
  const xml = await (await exported(doc(p({ type: 'bookmark', attrs: { name: 'phần 1' } }, 'a', t('b', { type: 'link', attrs: { href: '#bm-phần 1' } })))))('word/document.xml');
  assert.match(xml, /<w:bookmarkStart w:name="phần_1" w:id="\d+"\/>|<w:bookmarkStart w:id="\d+" w:name="phần_1"\/>/);
  assert.match(xml, /<w:hyperlink[^>]*w:anchor="phần_1"/);
  assert.equal(wordBookmark('1 a'), '_1_a');
});

test('merge conditions compare numbers with currency, thousands and decimals', () => {
  const compare = (value: string, op: string, other: string) => testCondition({ x: value } as any, { field: 'x', op, value: other } as any);
  assert.equal(compare('1.500.000 đ', 'gt', '200000'), true);
  assert.equal(compare('900.000 VND', 'lt', '1000000'), true);
  assert.equal(compare('0.125', 'lt', '1'), true);
  assert.equal(compare('1,234.56', 'gt', '1000'), true);
  assert.equal(compare('12,5', 'lt', '13'), true);
});

test('repeated column titles stay separate fields', () => {
  assert.deepEqual(parseDelimited('Tên,Tên,\nA,B,C').headers, ['Tên', 'Tên (2)', 'Cột 3']);
});

test('text Word hides is neither shown nor compared', async () => {
  const body = `<w:p><w:r><w:rPr><w:vanish/></w:rPr><w:t>ẩn</w:t></w:r><w:r><w:rPr><w:vanish w:val="0"/></w:rPr><w:t>hiện</w:t></w:r></w:p>`;
  const { html } = await read(body);
  assert.match(html, /hiện/);
  assert.doesNotMatch(html, /ẩn/);
  assert.equal(xmlText(body), 'hiện');
});

test('a row that starts late keeps its cells under the right columns', async () => {
  const cell = (text: string) => `<w:tc><w:p>${run(text)}</w:p></w:tc>`;
  const { html } = await read(`<w:tbl><w:tblGrid><w:gridCol w:w="1500"/><w:gridCol w:w="3000"/></w:tblGrid><w:tr>${cell('a')}${cell('b')}</w:tr><w:tr><w:trPr><w:gridBefore w:val="1"/></w:trPr>${cell('c')}</w:tr></w:tbl>`);
  assert.match(html.split('</tr>')[1], /<td colwidth="100" data-cell-borders="none"[^>]*><p><\/p><\/td><td colwidth="200"[^>]*>[\s\S]*c/);
});

test('stacked fractions in brackets are binomials', () => {
  const stack = '<m:f><m:fPr><m:type m:val="noBar"/></m:fPr><m:num><m:r><m:t>n</m:t></m:r></m:num><m:den><m:r><m:t>k</m:t></m:r></m:den></m:f>';
  const math = (inner: string) => ommlToLatex(new DOMParser().parseFromString(`<m:oMath ${NS}>${inner}</m:oMath>`, 'application/xml').documentElement as any);
  assert.equal(math(`<m:d><m:e>${stack}</m:e></m:d>`), '\\binom{n}{k}');
  assert.doesNotMatch(math(stack), /\\frac/);
});

test('the main part is found through the package relationships', async () => {
  const parts = { '_rels/.rels': rels([['rId1', 'officeDocument', 'word/document2.xml']]), 'word/_rels/document2.xml.rels': rels([['rId1', 'styles', 'styles2.xml']]), 'word/styles2.xml': `<w:styles ${NS}><w:style w:type="paragraph" w:styleId="H"><w:name w:val="heading 1"/></w:style></w:styles>` };
  assert.match((await read(`<w:p><w:pPr><w:pStyle w:val="H"/></w:pPr>${run('đầu')}</w:p>`, parts, 'word/document2.xml')).html, /<h1[^>]*>đầu<\/h1>/);
});

const headed = (extra = '') => `<w:styles ${NS}><w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/>${extra}</w:style><w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/></w:style></w:styles>`;
const headingNode = (text: string, numberLabel: string | null, at = 1) => ({ type: 'heading', attrs: { level: at, numberLabel }, content: [t(text)] });
const headingsOf = (html: string) => [...html.replace(/<\/?(?:span|strong)\b[^>]*>/g, '').matchAll(/<h\d(?: data-number-label="([^"]*)")?[^>]*>([^<]*)/g)].map((match) => `${match[1] ?? ''}|${match[2]}`);
const spliced = async (body: string, parts: Record<string, string>, nodes: any[], edited: any[]) => {
  const source = await pack(body, { 'word/_rels/document.xml.rels': rels([['rId1', 'styles', 'styles.xml'], ...(parts['word/numbering.xml'] ? [['rId2', 'numbering', 'numbering.xml'] as [string, string, string]] : [])]), ...parts });
  const blocks = await stampDocBlocks(source, nodes);
  return mergeDocument(source, new Uint8Array(await (await exportDocx(doc(...edited), page, 'T')).arrayBuffer()), blocks!, edited);
};

test('an edited heading stays in the numbered list of its Word file', async () => {
  const numPr = '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>';
  const nodes = [headingNode('Mot', '1.'), headingNode('Hai', '2.'), headingNode('Ba', '3.')];
  const edited = [nodes[0], headingNode('Hai sua', '2.'), nodes[2]];
  const plain = (text: string, own = '') => `<w:p><w:pPr><w:pStyle w:val="Heading1"/>${own}</w:pPr>${run(text)}</w:p>`;
  const styled = await spliced(['Mot', 'Hai', 'Ba'].map((text) => plain(text)).join(''), { 'word/styles.xml': headed(`<w:pPr>${numPr}</w:pPr>`), ...numbering(level(0, 'decimal', '%1.')) }, nodes, edited);
  assert.doesNotMatch(await (await partsOf(styled))('word/document.xml'), /<w:numPr>/);
  assert.deepEqual(headingsOf((await open(styled)).html), ['1.|Mot', '2.|Hai sua', '3.|Ba']);
  const direct = await spliced(['Mot', 'Hai', 'Ba'].map((text) => plain(text, numPr)).join(''), { 'word/styles.xml': headed(), ...numbering(level(0, 'decimal', '%1.')) }, nodes, edited);
  assert.equal((await (await partsOf(direct))('word/document.xml')).split(numPr).length, 4);
  assert.deepEqual(headingsOf((await open(direct)).html), ['1.|Mot', '2.|Hai sua', '3.|Ba']);
});

test('a labelled heading keeps its own label where the Word file has no list for it', async () => {
  const merged = await spliced(`<w:p>${run('mot')}</w:p><w:p>${run('hai')}</w:p>`, { 'word/styles.xml': headed() }, [p('mot'), p('hai')], [headingNode('A', '1.'), p('mot'), headingNode('B', '2.'), p('hai')]);
  assert.deepEqual(headingsOf((await open(merged)).html), ['1.|A', '2.|B']);
});

test('an edited heading whose number Word switched off stays unnumbered', async () => {
  const body = ['Mot', 'Hai'].map((text, index) => `<w:p><w:pPr><w:pStyle w:val="Heading1"/>${index ? '<w:numPr><w:numId w:val="0"/></w:numPr>' : ''}</w:pPr>${run(text)}</w:p>`).join('');
  const parts = { 'word/styles.xml': headed('<w:pPr><w:numPr><w:numId w:val="1"/></w:numPr></w:pPr>'), ...numbering(level(0, 'decimal', '%1.')) };
  const merged = await spliced(body, parts, [headingNode('Mot', '1.'), headingNode('Hai', null)], [headingNode('Mot', '1.'), headingNode('Hai sua', null)]);
  assert.deepEqual(headingsOf((await open(merged)).html), ['1.|Mot', '|Hai sua']);
});

const starts = (html: string) => [...html.matchAll(/<ol[^>]*?(?: start="(\d+)")?>/g)].map((match) => Number(match[1] ?? 1));

test('a list that continues below its first level keeps the outer numbers', async () => {
  const items = numbered('A') + numbered('a1', 1) + numbered('B') + numbered('b1', 1) + `<w:p>${run('giữa')}</w:p>` + numbered('b2', 1);
  for (const root of ['%1.', 'Điều %1.']) assert.deepEqual(starts((await read(items, numbering(level(0, 'decimal', root), level(1, 'decimal', '%1.%2.')))).html), [1, 1, 1, 2, 2], root);
  const { html } = await read(numbered('A', 0, 'Heading1') + numbered('B', 0, 'Heading1') + numbered('x', 1) + numbered('y', 1), { 'word/styles.xml': headed(), ...numbering(level(0, 'decimal', '%1.'), level(1, 'decimal', '%1.%2.')) });
  assert.deepEqual(starts(html), [2, 1]);
  const json = doc(ol({ listStyle: 'multi-legal', start: 2 }, li(ol({ start: 2 }, li(p('b2')), li(p('b3'))))));
  assert.deepEqual(starts(await reopened(json)), [2, 2]);
});

const wordLabels = async (json: any) => {
  const styles = headed().replace('</w:styles>', [3, 4].map((at) => `<w:style w:type="paragraph" w:styleId="Heading${at}"><w:name w:val="heading ${at}"/></w:style>`).join('') + '</w:styles>');
  const part = await exported(json);
  const body = (await part('word/document.xml')).replace(/^[\s\S]*?<w:body>|<w:sectPr[\s\S]*$/g, '').replace(/<w:pPr>/g, '<w:pPr><w:pStyle w:val="Heading1"/>');
  return headingsOf((await read(body, { 'word/styles.xml': styles, 'word/numbering.xml': await part('word/numbering.xml') })).html);
};
const DIEU = 'label:decimal:Điều %N.';
const LEGAL = 'label:decimal:%L.';
const ALPHA = 'label:lower-alpha:%N)';

test('every legal sublist follows the number of its own parent', async () => {
  const mixed = doc(ol({ listStyle: DIEU }, li(p('A'), ol({ listStyle: ALPHA }, li(p('a')))), li(p('B'), ol({ listStyle: LEGAL }, li(p('b')), li(p('c'))))));
  assert.deepEqual(await wordLabels(mixed), ['Điều 1.|A', 'a)|a', 'Điều 2.|B', '2.1.|b', '2.2.|c']);
  const restarted = doc(ol({ listStyle: DIEU }, li(p('A'), ol({ listStyle: LEGAL }, li(p('a')))), li(p('B'), ol({ listStyle: LEGAL, start: 3 }, li(p('b'))), ol({ listStyle: LEGAL }, li(p('c')))), li(p('C'), ol({ listStyle: LEGAL }, li(p('d'))))));
  assert.deepEqual(await wordLabels(restarted), ['Điều 1.|A', '1.1.|a', 'Điều 2.|B', '2.3.|b', '2.1.|c', 'Điều 3.|C', '3.1.|d']);
  const multi = doc(ol({ listStyle: 'multi-legal' }, li(p('A'), ol({}, li(p('a')))), li(p('B'), ol({ start: 3 }, li(p('b')), li(p('c'), ol({}, li(p('d')))))), li(p('C'))));
  assert.deepEqual(await wordLabels(multi), ['1.|A', '1.1.|a', '2.|B', '2.3.|b', '2.4.|c', '2.4.1.|d', '3.|C']);
  const roman = doc(ol({ listStyle: 'label:upper-roman:Phần %N' }, li(p('A')), li(p('B'), ol({ listStyle: 'multi-legal' }, li(p('b'))))));
  assert.deepEqual(await wordLabels(roman), ['Phần I|A', 'Phần II|B', '1.|b']);
  const under = doc(ol({ listStyle: DIEU }, li(p('A'), ol({ listStyle: LEGAL }, li(p('a')))), li(p('B'), ol({ listStyle: ALPHA }, li(p('b')), li(p('c'), ol({ listStyle: LEGAL }, li(p('d'))))))));
  assert.deepEqual(await wordLabels(under), ['Điều 1.|A', '1.1.|a', 'Điều 2.|B', 'a)|b', 'b)|c', '2.2.1.|d']);
});

test('restarted sublists reopen with the starts they were saved with', async () => {
  const json = doc(ol({ listStyle: DIEU }, li(p('A'), ol({ listStyle: LEGAL }, li(p('a')))), li(p('B'), ol({ listStyle: LEGAL, start: 3 }, li(p('b')))), li(p('C'), ol({ listStyle: LEGAL }, li(p('c'))))));
  const html = await reopened(json);
  assert.deepEqual(starts(html), [1, 1, 3, 1]);
  assert.deepEqual(listStyles(html), [DIEU, LEGAL, LEGAL, LEGAL]);
});

test('legal numbering levels write every number as a decimal', async () => {
  const parts = { 'word/styles.xml': headed(), ...numbering(level(0, 'upperRoman', 'Chương %1'), level(1, 'decimal', '%1.%2.', '<w:isLgl/>')) };
  assert.deepEqual(headingsOf((await read(numbered('a', 0, 'Heading1') + numbered('b', 1, 'Heading2'), parts)).html), ['Chương I|a', '1.1.|b']);
  const json = doc(headingNode('a', 'Chương I'), headingNode('b', '1.1.', 2), headingNode('c', 'Chương II'), headingNode('d', '2.1.', 2));
  assert.deepEqual(headingsOf(await reopened(json)), ['Chương I|a', '1.1.|b', 'Chương II|c', '2.1.|d']);
});

test('a heading deleted under tracking takes its number with it', async () => {
  const gone = { type: 'deletion', attrs: { author: 'A', date: 1, scope: 'a' } };
  const source = doc({ type: 'heading', attrs: { level: 1, numberLabel: '7.7' }, content: [t('Bỏ', gone)] }, p('còn'));
  const json = flattenForExport({ getJSON: () => source, state: {}, storage: {} } as any, { numberedHeadings: true });
  assert.equal(jsonToText(json).trim(), 'còn');
  const others = [await exportRtf(json, page).text(), await jsonToMarkdown(json), await (await partsOf(await exportOdt(json, page, 'T')))('content.xml')];
  for (const output of others) assert.doesNotMatch(output, /7\.7/);
});

test('numbered headings share one Word list and keep every label', async () => {
  const labels = ['Chương I', 'Điều 1.', 'Điều 2.', '2.1', 'Chương II', 'Điều 3.', '3.1', 'Phụ lục', 'Điều 9.', 'Điều 9.', 'A%1'];
  const ranks = [1, 2, 2, 3, 1, 2, 3, 1, 2, 2, 1];
  const sequence = doc(...labels.map((label, index) => headingNode(`h${index}`, label, ranks[index])));
  assert.deepEqual(headingsOf(await reopened(sequence)).slice(0, -1), labels.slice(0, -1).map((label, index) => `${label}|h${index}`));
  const many = await (await exported(doc(...Array.from({ length: 300 }, (_, index) => headingNode('x', `${index + 1}.`)))))('word/numbering.xml');
  assert.ok((many.match(/<w:abstractNum /g) ?? []).length <= 3);
  assert.ok(many.length < 20_000);
});
