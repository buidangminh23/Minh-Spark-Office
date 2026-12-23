import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { decodeTextFile } from '../src/lib/importTarget.ts';

const latin = (text: string) => Uint8Array.from(text, (char) => char.charCodeAt(0));

test('html declaring windows-1252 is decoded with that charset', () => {
  const bytes = latin('<html><head><meta http-equiv=Content-Type content="text/html; charset=windows-1252"></head><body>qu\u00fd</body></html>');
  assert.ok(decodeTextFile(bytes).includes('quý'));
});

test('xml declaration encoding is honoured, plain text keeps windows-1258, utf-8 and BOM win', () => {
  assert.ok(decodeTextFile(latin('<?xml version="1.0" encoding="ISO-8859-1"?><a>caf\u00e9</a>')).includes('café'));
  assert.equal(decodeTextFile(latin('qu\u00fd')), 'quư');
  const utf8 = new TextEncoder().encode('<meta charset="windows-1252">quý');
  assert.ok(decodeTextFile(utf8).endsWith('quý'));
  assert.ok(decodeTextFile(latin('<meta charset="bogus-label">x\u00fd')).endsWith('xư'));
});
