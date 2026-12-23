import assert from 'node:assert/strict';
import test from 'node:test';
import JSZip from 'jszip';
import { CORRUPT_FILE_MESSAGE, GENERIC_OPEN_MESSAGE, importErrorMessage } from '../src/lib/importErrors.ts';
import { detectWordXml, flatOpcToDocx } from '../src/lib/wordXml.ts';

test('library zip errors map to one Vietnamese message while app messages are kept', async () => {
  let thrown: unknown;
  try { await JSZip.loadAsync(new TextEncoder().encode('not a zip file at all, really not')); } catch (error) { thrown = error; }
  assert.match((thrown as Error).message, /central directory/i);
  assert.equal(importErrorMessage(thrown), CORRUPT_FILE_MESSAGE);
  assert.equal(importErrorMessage(new Error('Failed to parse PDF document (line:0 col:0 offset=0): No PDF header found')), CORRUPT_FILE_MESSAGE);
  assert.equal(importErrorMessage(new Error('Tệp vượt quá 100 MB.')), 'Tệp vượt quá 100 MB.');
  assert.equal(importErrorMessage(new Error('Mật khẩu không chính xác')), 'Mật khẩu không chính xác');
  assert.equal(importErrorMessage(new Error('boom')), GENERIC_OPEN_MESSAGE);
  assert.equal(importErrorMessage(undefined), GENERIC_OPEN_MESSAGE);
});

const flat = `<?xml version="1.0" standalone="yes"?><?mso-application progid="Word.Document"?><pkg:package xmlns:pkg="http://schemas.microsoft.com/office/2006/xmlPackage"><pkg:part pkg:name="/_rels/.rels" pkg:contentType="application/vnd.openxmlformats-package.relationships+xml"><pkg:xmlData><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships></pkg:xmlData></pkg:part><pkg:part pkg:name="/word/document.xml" pkg:contentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"><pkg:xmlData><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Xin chào</w:t></w:r></w:p></w:body></w:document></pkg:xmlData></pkg:part></pkg:package>`;

test('word xml flavours are detected by content and flat OPC becomes a real docx', async () => {
  const bytes = new TextEncoder().encode(flat);
  assert.equal(detectWordXml(bytes), 'flat-opc');
  assert.equal(detectWordXml(new TextEncoder().encode('<?xml version="1.0"?><w:wordDocument xmlns:w="http://schemas.microsoft.com/office/word/2003/wordml"><w:body/></w:wordDocument>')), 'word-2003');
  assert.equal(detectWordXml(new TextEncoder().encode('<?xml version="1.0"?><Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"></Workbook>')), null);
  const zip = await JSZip.loadAsync(await flatOpcToDocx(bytes));
  assert.ok((await zip.file('word/document.xml')!.async('string')).includes('Xin chào'));
  assert.ok((await zip.file('[Content_Types].xml')!.async('string')).includes('/word/document.xml'));
  assert.ok(zip.file('_rels/.rels'));
});
