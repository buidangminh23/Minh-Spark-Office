import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import JSZip from 'jszip';

const proto: any = Object.getPrototypeOf(new DOMParser().parseFromString('<a/>', 'application/xml').documentElement);
Object.defineProperty(proto, 'children', { get() { return Array.from(this.childNodes).filter((node: any) => node.nodeType === 1); }, configurable: true });
const originalNS = proto.getAttributeNS;
proto.getAttributeNS = function (space: string, name: string) { return this.hasAttributeNS(space, name) ? originalNS.call(this, space, name) : null; };
const originalAttribute = proto.getAttribute;
proto.getAttribute = function (name: string) { return this.hasAttribute(name) ? originalAttribute.call(this, name) : null; };
Object.assign(globalThis, { DOMParser, XMLSerializer });
const unzip = createRequire(import.meta.url)('mammoth/lib/unzip');
const openZip = unzip.openZip;
unzip.openZip = (options: { arrayBuffer: ArrayBuffer }) => openZip({ buffer: Buffer.from(options.arrayBuffer) });
const { exportDocx, importDocx, jsonToMarkdown } = await import('../src/lib/docxConvert.ts');
const { exposeDocxText } = await import('../src/lib/docxConversionText.ts');
const { includeDocxConversionRegions } = await import('../src/lib/docxConversionRegions.ts');

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"';
const RELATIONS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const relations = (type: string, target: string) => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${RELATIONS}/${type}" Target="${target}"/></Relationships>`;
const STYLES = '<w:style w:type="character" w:styleId="An"><w:name w:val="An"/><w:rPr><w:vanish/></w:rPr></w:style><w:style w:type="character" w:styleId="AnCon"><w:name w:val="AnCon"/><w:basedOn w:val="An"/></w:style><w:style w:type="paragraph" w:styleId="DoanAn"><w:name w:val="DoanAn"/><w:rPr><w:vanish/></w:rPr></w:style>';
const run = (text: string, properties = '') => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const paragraph = (content: string, style = '') => `<w:p>${style && `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>`}${content}</w:p>`;

function wordZip(body: string, styles = STYLES) {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/></Types>');
  zip.file('_rels/.rels', relations('officeDocument', 'word/document.xml'));
  zip.file('word/_rels/document.xml.rels', relations('styles', 'styles.xml'));
  zip.file('word/styles.xml', `<w:styles ${NS}>${styles}</w:styles>`);
  zip.file('word/document.xml', `<w:document ${NS}><w:body>${body}</w:body></w:document>`);
  return zip;
}

const html = async (body: string, styles = STYLES) => importDocx(await wordZip(body, styles).generateAsync({ type: 'arraybuffer' }));
const lines = async (body: string, styles = STYLES) => [...(await html(body, styles)).matchAll(/<p[^>]*>(.*?)<\/p>/gs)].map(([, line]) => line.replace(/<br \/>/g, '|').replace(/<[^>]+>/g, ''));

test('simple fields keep their saved text and links', async () => {
  const field = (instruction: string, text: string) => `<w:fldSimple w:instr="${instruction}">${run(text)}</w:fldSimple>`;
  assert.deepEqual(await lines(paragraph(run('Hình ') + field(' SEQ Hình ', '1') + run(': Sơ đồ')) + paragraph(field(' MERGEFIELD Ten ', '«Tên»') + run(' ngày ') + field(' DATE ', '24/12/2026'))), ['Hình 1: Sơ đồ', '«Tên» ngày 24/12/2026']);
  assert.match(await html(paragraph(field(' HYPERLINK &quot;https://a.vn&quot; ', 'trang'))), /<a href="https:\/\/a\.vn">trang<\/a>/);
});

test('equations become linear text', async () => {
  const r = (text: string) => `<m:r><m:t xml:space="preserve">${text}</m:t></m:r>`;
  const math = (content: string) => paragraph(run('S = ') + `<m:oMath>${content}</m:oMath>` + run(' m'));
  const fraction = (num: string, den: string) => `<m:f><m:num>${num}</m:num><m:den>${den}</m:den></m:f>`;
  const power = (base: string, sup: string) => `<m:sSup><m:e>${base}</m:e><m:sup>${sup}</m:sup></m:sSup>`;
  const parts = [
    [fraction(r('a+b'), r('2')), '(a+b)/2'],
    [fraction(r('1'), r('2a')), '1/(2a)'],
    [fraction(`<m:d><m:e>${r('a+b')}</m:e></m:d>`, r('c')), '(a+b)/c'],
    [power(r('x'), r('2')) + r('+') + power(r('ab'), r('n+1')), 'x^2+(ab)^(n+1)'],
    [`<m:sSub><m:e>${r('x')}</m:e><m:sub>${r('i')}</m:sub></m:sSub>`, 'x_i'],
    [`<m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/><m:e>${r('x+1')}</m:e></m:rad>`, '√(x+1)'],
    [`<m:rad><m:deg>${r('3')}</m:deg><m:e>${r('x')}</m:e></m:rad>`, '∛x'],
    [`<m:nary><m:naryPr><m:chr m:val="∑"/></m:naryPr><m:sub>${r('i=1')}</m:sub><m:sup>${r('n')}</m:sup><m:e>${r('i')}</m:e></m:nary>`, '∑_(i=1)^n i'],
  ];
  assert.deepEqual(await lines(parts.map(([content]) => math(content)).join('')), parts.map(([, text]) => `S = ${text} m`));
  assert.deepEqual(await lines(paragraph(`<m:oMathPara><m:oMath>${r('a')}</m:oMath><m:oMath>${r('b')}</m:oMath></m:oMathPara>`)), ['a|b']);
});

test('limits, matrices and accents become linear text', async () => {
  const r = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;
  const e = (content: string) => `<m:e>${content}</m:e>`;
  const row = (...cells: string[]) => `<m:mr>${cells.map((cell) => e(r(cell))).join('')}</m:mr>`;
  const matrix = `<m:m><m:mPr/>${row('a', 'b')}${row('c', 'd')}</m:m>`;
  const accent = (properties: string, content: string) => `<m:acc><m:accPr>${properties}</m:accPr>${e(content)}</m:acc>`;
  const parts = [
    [`<m:func><m:fName><m:limLow>${e(r('lim'))}<m:lim>${r('x→0')}</m:lim></m:limLow></m:fName>${e(r('f(x)'))}</m:func>`, 'lim_(x→0) f(x)'],
    [`<m:limUpp>${e(r('='))}<m:lim>${r('n')}</m:lim></m:limUpp>`, '=^n'],
    [`<m:d><m:dPr><m:begChr m:val="["/><m:endChr m:val="]"/></m:dPr>${e(matrix)}</m:d>`, '[a, b; c, d]'],
    [`<m:d>${e(matrix)}</m:d>`, '(a, b; c, d)'],
    [accent('', r('x')), 'x\u0302'],
    [accent('<m:chr m:val="\u20d7"/>', r('v')), 'v\u20d7'],
    [accent('<m:chr m:val="\u20d7"/>', r('AB')), 'AB'],
    [`<m:bar><m:barPr><m:pos m:val="top"/></m:barPr>${e(r('y'))}</m:bar>`, 'y\u0304'],
  ];
  assert.deepEqual(await lines(parts.map(([content]) => paragraph(`<m:oMath>${content}</m:oMath>`)).join('')), parts.map(([, text]) => text));
});

test('hidden Word text stays out, whether hidden directly or through a style', async () => {
  const body = paragraph(run('Thấy') + run('ẨN', '<w:vanish/>') + run('ẨN', '<w:rStyle w:val="AnCon"/>') + run(' hiện', '<w:vanish w:val="0"/>') + run(' rõ', '<w:rStyle w:val="An"/><w:vanish w:val="0"/>'))
    + paragraph(run('ẨN') + run('còn', '<w:vanish w:val="false"/>'), 'DoanAn') + paragraph(run('ẨN'), 'DoanAn');
  assert.deepEqual(await lines(body), ['Thấy hiện rõ', 'còn']);
});

test('headers and notes are treated like the body', async () => {
  const zip = wordZip(paragraph(run('thân')));
  const part = (root: string) => `<w:${root} ${NS}>${paragraph(run('A') + run('ẨN', '<w:vanish/>') + `<w:fldSimple w:instr=" DATE ">${run('B')}</w:fldSimple><m:oMath><m:r><m:t>C</m:t></m:r></m:oMath>`)}</w:${root}>`;
  zip.file('word/header1.xml', part('hdr'));
  zip.file('word/footnotes.xml', part('footnotes'));
  assert.equal(await exposeDocxText(zip), true);
  for (const name of ['header1', 'footnotes']) {
    const xml = await zip.file(`word/${name}.xml`)!.async('string');
    assert.equal([...xml.matchAll(/<w:t [^>]*>([^<]*)</g)].map(([, text]) => text).join(''), 'ABC');
  }
  assert.equal(await exposeDocxText(wordZip(paragraph(run('thân')))), true);
});

test('hidden table rows and text hidden by a table style stay out', async () => {
  const cell = (content: string) => `<w:tc>${paragraph(content)}</w:tc>`;
  const row = (content: string, properties = '') => `<w:tr>${properties && `<w:trPr>${properties}</w:trPr>`}${content}</w:tr>`;
  const table = (rows: string, properties = '') => `<w:tbl><w:tblPr>${properties}</w:tblPr>${rows}</w:tbl>`;
  const vanished = (text: string) => run(text, '<w:vanish/>');
  const rows = async (body: string, styles = '') => {
    const zip = wordZip(body);
    zip.file('word/styles.xml', `<w:styles ${NS}>${STYLES}${styles}</w:styles>`);
    const output = await importDocx(await zip.generateAsync({ type: 'arraybuffer' }));
    return [...output.matchAll(/<tr>(.*?)<\/tr>/gs)].map(([, content]) => [...content.matchAll(/<t[dh]\b[^>]*>(.*?)<\/t[dh]>/gs)].map(([, text]) => text.replace(/<[^>]+>/g, '')).join('|'));
  };
  const plain = row(cell(run('a')) + cell(run('b')));
  assert.deepEqual(await rows(table(plain + row(cell(vanished('ẨN')) + cell(vanished('ẨN')), '<w:hidden/>') + plain)), ['a|b', 'a|b']);
  assert.deepEqual(await rows(table(plain + row(cell(vanished('ẨN')) + cell(run('còn')), '<w:hidden/>') + row(cell(vanished('ẨN')) + cell(vanished('ẨN')), '<w:hidden w:val="0"/>'))), ['a|b', '|còn', '|']);
  assert.doesNotMatch(await html(paragraph(run('x')) + table(row(cell(vanished('ẨN')), '<w:hidden/>'))), /<table/);
  const vanish = '<w:rPr><w:vanish/></w:rPr>';
  const styles = `<w:style w:type="table" w:styleId="Het"><w:name w:val="Het"/>${vanish}</w:style><w:style w:type="table" w:styleId="Con"><w:name w:val="Con"/><w:basedOn w:val="Het"/></w:style>`
    + `<w:style w:type="table" w:styleId="Phan"><w:name w:val="Phan"/>${['firstRow', 'lastCol', 'band2Horz'].map((part) => `<w:tblStylePr w:type="${part}">${vanish}</w:tblStylePr>`).join('')}</w:style>`;
  assert.deepEqual(await rows(table(row(cell(run('ẨN')) + cell(run('còn', '<w:vanish w:val="0"/>'))), '<w:tblStyle w:val="Con"/>'), styles), ['|còn']);
  const numbered = ['1', '2', '3'].map((digit) => row(cell(run(`a${digit}`)) + cell(run(`b${digit}`)))).join('');
  const look = (attributes: string) => `<w:tblStyle w:val="Phan"/><w:tblLook ${attributes}/>`;
  assert.deepEqual(await rows(table(numbered, look('w:val="0620"')), styles), ['|', 'a2|b2', 'a3|b3']);
  assert.deepEqual(await rows(table(numbered, look('w:firstRow="0" w:lastColumn="1" w:noHBand="0" w:noVBand="1"')), styles), ['a1|', '|', 'a3|']);
});

test('ruby text, direction wrappers, position tabs and carriage returns are kept', async () => {
  const ruby = `<w:r><w:rPr><w:b/></w:rPr><w:t>A</w:t><w:ruby><w:rubyPr/><w:rt>${run('đọc')}</w:rt><w:rubyBase>${run('GỐC')}</w:rubyBase></w:ruby><w:t>B</w:t></w:r>`;
  const wrapped = `<w:dir w:val="rtl">${run('một ')}<w:bdo w:val="ltr">${run('hai')}</w:bdo></w:dir>`;
  assert.deepEqual(await lines(paragraph(ruby) + paragraph(wrapped) + paragraph('<w:r><w:t>a</w:t><w:cr/><w:t>b</w:t><w:ptab w:alignment="right"/><w:t>c</w:t></w:r>'), ''), ['AGỐC(đọc)B', 'một hai', 'a|b\tc']);
  assert.match(await html(paragraph(ruby)), /<strong>A<\/strong>GỐC\(đọc\)<strong>B<\/strong>/);
});

const regions = async (footer: string, header = '') => {
  const zip = wordZip(`${paragraph(run('thân'))}<w:sectPr xmlns:r="${RELATIONS}"><w:headerReference r:id="h"/><w:footerReference r:id="f"/></w:sectPr>`, '');
  zip.file('word/_rels/document.xml.rels', `<Relationships><Relationship Id="h" Type="${RELATIONS}/header" Target="header1.xml"/><Relationship Id="f" Type="${RELATIONS}/footer" Target="footer1.xml"/></Relationships>`);
  zip.file('word/header1.xml', `<w:hdr ${NS}>${header}</w:hdr>`);
  zip.file('word/footer1.xml', `<w:ftr ${NS}>${footer}</w:ftr>`);
  await exposeDocxText(zip);
  return (await includeDocxConversionRegions(zip, { type: 'doc', content: [] })).content!.map((node) => (node.content ?? []).map((item) => item.text ?? '|').join(''));
};

test('a left, centre and right header keeps its tabs', async () => {
  const tab = '<w:ptab w:relativeTo="margin" w:alignment="center"/>';
  assert.deepEqual(await regions('', paragraph(`<w:r><w:t>TRAI</w:t>${tab}<w:t>GIUA</w:t>${tab}<w:t>PHAI</w:t></w:r>`)), ['TRAI\tGIUA\tPHAI']);
});

test('page number labels leave no stray footer line', async () => {
  const field = (name: string, result = '') => `<w:r><w:fldChar w:fldCharType="begin"/><w:instrText> ${name} </w:instrText><w:fldChar w:fldCharType="separate"/>${result && `<w:t>${result}</w:t>`}<w:fldChar w:fldCharType="end"/></w:r>`;
  const stops = '<w:pPr><w:tabs><w:tab w:val="center" w:pos="4000"/></w:tabs></w:pPr>';
  const tabs = '<w:r><w:tab/></w:r><w:r><w:tab/></w:r>';
  const label = (page: string, pages: string) => run('Trang ') + field('PAGE', page) + run(' / ') + field('NUMPAGES', pages);
  assert.deepEqual(await regions(paragraph(stops + tabs + label('', '')) + paragraph(label('1', '3')) + paragraph(field('PAGE', '7'))), []);
  assert.deepEqual(await regions(paragraph(run('Công ty A') + tabs + label('1', '3')) + paragraph(run('Phụ lục ') + field('PAGE', '2') + run(' của hồ sơ')) + paragraph(run('Trang bìa'))), ['Công ty A', 'Phụ lục 2 của hồ sơ', 'Trang bìa']);
});

test('code, quotes and rules survive a trip through Word', async () => {
  const text = (value: string, ...types: string[]) => ({ type: 'text', text: value, ...(types.length ? { marks: types.map((type) => ({ type })) } : {}) });
  const line = (...content: object[]) => ({ type: 'paragraph', content });
  const page = { size: 'A4' as const, orientation: 'portrait' as const, margins: { top: 72, right: 72, bottom: 72, left: 72 }, header: '', footer: '', pageNumbers: true };
  const json = { type: 'doc', content: [line(text('Gõ '), text('npm i', 'code'), text(' rồi '), text('chạy', 'bold')), { type: 'blockquote', content: [line(text('trích')), line(text('hai'))] }, { type: 'codeBlock', content: [text('\nif (a < b) {\n    thụt();\n\n}')] }, { type: 'horizontalRule' }, line(text('Kết'))] };
  const output = (await importDocx(await (await exportDocx(json, page, 'T')).arrayBuffer())).replace(/<\/?span[^>]*>/g, '');
  assert.equal(output, '<p>Gõ <code>npm i</code> rồi <strong>chạy</strong></p><blockquote><p>trích</p><p>hai</p></blockquote><pre>\n\nif (a &lt; b) {\n    thụt();\n\n}</pre><hr /><p>Kết</p>');
  assert.match(jsonToMarkdown(json), /`npm i`/);
});

test('ordinary Courier text, boxes and empty paragraphs are not taken for code or rules', async () => {
  const courier = '<w:rFonts w:ascii="Courier New"/>';
  const box = ['top', 'left', 'bottom', 'right'].map((side) => `<w:${side} w:val="single" w:sz="4"/>`).join('');
  const output = await html(paragraph(run('đơn', courier)) + `<w:p><w:pPr><w:pBdr>${box}</w:pBdr></w:pPr></w:p>` + '<w:p/>' + `<w:p><w:pPr><w:pBdr><w:bottom w:val="nil"/></w:pBdr></w:pPr></w:p><w:p><w:pPr><w:pBdr><w:bottom w:val="single"/></w:pBdr></w:pPr>${run('chữ')}</w:p>`);
  assert.doesNotMatch(output, /<pre|<code|<hr|<blockquote/);
});
