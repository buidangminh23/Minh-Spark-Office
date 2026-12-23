import assert from 'node:assert/strict';
import { test } from 'node:test';
import { summarizeByProvince } from '../src/lib/vnProvinces';

test('province summary reads Vietnamese formatted text numbers', () => {
  const summary = summarizeByProvince(
    [
      ['Hà Nội', '1.500.000'],
      ['Hà Nội', 2500000],
      ['Hà Nội', '1,5'],
      ['Hà Nội', '0x10'],
      ['Hồ Chí Minh', '2.000.000,5'],
      ['Hồ Chí Minh', null],
    ],
    0,
    1
  );
  assert.equal(summary.regions.north, 4000001.5);
  assert.equal(summary.regions.south, 2000000.5);
});

import { parseVbFrame } from '../src/lib/vbaForms';

test('UserForm caption keeps apostrophes and still drops trailing comments', () => {
  const frame = parseVbFrame("Begin {C62A69F0-16DC-11CE-9E98-00AA00574A4F} F\r\n   Caption         =   \"Customer's list\"\r\n   ClientHeight    =   3015 ' note\r\n   ClientWidth     =   4560\r\n   StartUpPosition =   1  'CenterOwner\r\n");
  assert.equal(frame.caption, "Customer's list");
  assert.equal(frame.height, 3015 / 20);
  assert.equal(frame.width, 228);
  assert.equal(frame.startUpPosition, 1);
  assert.equal(parseVbFrame('Caption = "Say ""hi"""').caption, 'Say "hi"');
});

import { docSoTien } from '../src/lib/vietnamUtils';

test('docSoTien refuses amounts beyond exact integer range', () => {
  assert.equal(docSoTien(1e21), '');
  assert.equal(docSoTien(1500000), 'Một triệu năm trăm nghìn đồng chẵn');
});
