import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PDFDocument } from 'pdf-lib';
import { readProperties, writeProperties } from '../src/editors/pdf/pdfTools.ts';

test('saving properties without touching keywords keeps the original keyword text', async () => {
  const doc = await PDFDocument.create();
  doc.addPage();
  doc.setKeywords(['machine learning, pdf']);
  const bytes = await doc.save();
  const properties = await readProperties(bytes);
  const saved = await writeProperties(bytes, { ...properties, title: 'Moi' });
  const reread = await readProperties(saved);
  assert.equal(reread.title, 'Moi');
  assert.equal(reread.keywords, properties.keywords);
});

test('changed keywords keep the commas the user typed', async () => {
  const doc = await PDFDocument.create();
  doc.addPage();
  const bytes = await doc.save();
  const saved = await writeProperties(bytes, { title: '', author: '', subject: '', keywords: 'a, b; c' });
  assert.equal((await readProperties(saved)).keywords, 'a, b; c');
});
