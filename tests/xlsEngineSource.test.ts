import assert from 'node:assert/strict';
import test from 'node:test';
import { dropUnwrittenRules, localizeWorkbookStream } from '../src/lib/xlsEngineSource.ts';

const record = (type: number, data: number[]) => [type & 255, type >> 8, data.length & 255, data.length >> 8, ...data];
const word = (value: number) => [value & 255, value >> 8];
const bof = record(0x809, [0, 6, 5, 0]);
const cell = [2, 0, 5, 0, 15, 0];
const globals = (sheetAt: number) => [...bof, ...record(0x85, [...word(sheetAt), 0, 0, 0, 0]), ...record(0xe0, [0, 0, 14, 0]), ...record(0x0a, [])];

const read = (bytes: Uint8Array) => {
  const list: { type: number; data: number[]; at: number }[] = [];
  for (let at = 0; at < bytes.length;) {
    const size = bytes[at + 2] | (bytes[at + 3] << 8);
    list.push({ type: bytes[at] | (bytes[at + 1] << 8), data: [...bytes.subarray(at + 4, at + 4 + size)], at });
    at += 4 + size;
  }
  return list;
};

test('built-in date formats are written out and sheet offsets follow', () => {
  const start = globals(0).length;
  const result = read(localizeWorkbookStream(Uint8Array.from([...globals(start), ...bof, ...record(0x0a, [])]), false));
  const date = result.find(({ type, data }) => type === 0x41e && data[0] === 14)!;
  assert.equal(String.fromCharCode(...date.data.slice(5).filter((_, index) => index % 2 === 0)), 'dd/mm/yyyy');
  const sheet = result.find(({ type }) => type === 0x85)!;
  assert.equal(sheet.data[0] | (sheet.data[1] << 8), result.filter(({ type }) => type === 0x809)[1].at);
});

test('array formulas keep the results saved in the file when only shown', () => {
  const nine = [...new Uint8Array(new Float64Array([9]).buffer)];
  const formula = (value: number[]) => record(6, [...cell, ...value, 0, 0, 0, 0, 0, 0, 5, 0, 1, 0, 0, 5, 0]);
  const sheet = [...bof, ...formula(nine), ...record(0x221, [0, 0]), ...formula([0, 0, 0, 0, 0, 0, 255, 255]), ...record(0x207, [2, 0, 0, 72, 105]), ...record(0x0a, [])];
  const stream = Uint8Array.from([...globals(globals(0).length), ...sheet]);
  const shown = read(localizeWorkbookStream(stream, true));
  assert.deepEqual(shown.find(({ type }) => type === 0x203)?.data, [...cell, ...nine]);
  assert.deepEqual(shown.find(({ type }) => type === 0x204)?.data, [...cell, 2, 0, 0, 72, 105]);
  assert.ok(!shown.some(({ type }) => type === 0x221 || type === 6));
  assert.ok(read(localizeWorkbookStream(stream, false)).some(({ type }) => type === 0x221));
});

test('protected or older workbooks are left alone', () => {
  const locked = Uint8Array.from([...bof, ...record(0x2f, [0, 0]), ...record(0xe0, [0, 0, 14, 0])]);
  assert.equal(localizeWorkbookStream(locked, true), locked);
});

test('rules the xls format cannot hold leave no broken records behind', () => {
  const group = (count: number) => record(0x1b0, [...word(count), 1, 0]);
  const broken = record(0xffff, []);
  const first = [...bof, ...group(1), ...broken, ...group(2), ...record(0x1b1, [7]), ...broken, ...record(0x0a, [])];
  const heads = (second: number) => [...bof, ...record(0x85, [...word(second), 0, 0, 0, 0]), ...record(0x0a, [])];
  const start = heads(0).length + first.length;
  const result = read(dropUnwrittenRules(Uint8Array.from([...heads(start), ...first, ...bof, ...record(0x0a, [])])));
  assert.equal(result.some(({ type }) => type === 0xffff), false);
  assert.deepEqual(result.filter(({ type }) => type === 0x1b0).map(({ data }) => data[0]), [1]);
  assert.equal(result.filter(({ type }) => type === 0x1b1).length, 1);
  const sheet = result.find(({ type }) => type === 0x85)!;
  assert.equal(sheet.data[0] | (sheet.data[1] << 8), result.filter(({ type }) => type === 0x809)[2].at);
  const clean = Uint8Array.from([...bof, ...record(0x0a, [])]);
  assert.equal(dropUnwrittenRules(clean), clean);
});
