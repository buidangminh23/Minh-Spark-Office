import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import JSZip from 'jszip';
import * as XLSX from 'xlsx';
import { convertFile } from '../src/lib/fileConversion.ts';
import { decryptOfficeFile, isEncryptedOffice, WrongPasswordError } from '../src/lib/officeCrypto.ts';

const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/${name}`, import.meta.url)));
const opened = async (name: string, password: string) => {
  const bytes = fixture(name);
  assert.ok(isEncryptedOffice(bytes));
  await assert.rejects(decryptOfficeFile(bytes, 'sai mật khẩu'), WrongPasswordError);
  return decryptOfficeFile(bytes, password);
};

test('a Word 2007 file with standard encryption opens with its password', async () => {
  const zip = await JSZip.loadAsync(await opened('locked-standard.docx', 'Password1234_'), { checkCRC32: true });
  assert.match(await zip.file('word/document.xml')!.async('string'), /lorem ipsum/i);
});

test('an xls workbook with CryptoAPI RC4 opens with its password', async () => {
  const book = XLSX.read(await opened('locked-rc4-cryptoapi.xls', 'Password1234_'));
  assert.deepEqual(XLSX.utils.sheet_to_json(book.Sheets.Sheet1, { header: 1 }), [['lorem ipsum', 3]]);
});

test('an xls workbook locked with the built-in password is converted without asking', async () => {
  const book = XLSX.read(await opened('locked-rc4-default.xls', 'VelvetSweatshop'));
  assert.deepEqual(book.SheetNames, ['Bảng giá', 'Hai']);
  const { files } = await convertFile(new File([fixture('locked-rc4-default.xls')], 'gia.xls'), 'csv', { fidelity: 'editable' });
  const rows = (await files[0].blob.text()).trim().split(/\r?\n/);
  assert.equal(rows.length, 400);
  assert.equal(rows[399], 'Hàng số 399 đủ dài để qua nhiều khối,598.5');
});

test('an open xls workbook is not taken for a locked one', () => {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['mở']]), 'A');
  assert.equal(isEncryptedOffice(new Uint8Array(XLSX.write(book, { type: 'array', bookType: 'xls' }))), false);
});
