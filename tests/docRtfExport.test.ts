import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { JSONContent } from '@tiptap/react';
import { exportRtf } from '../src/lib/docExports';
import type { PageSettings } from '../src/lib/storage';

const page = { size: 'A4', orientation: 'portrait', margins: { top: 72, right: 72, bottom: 72, left: 72 }, header: '', footer: '', pageNumbers: false } as PageSettings;
const text = (value: string, marks?: JSONContent['marks']): JSONContent => ({ type: 'text', text: value, ...(marks ? { marks } : {}) });
const rtfOf = (content: JSONContent[]) => exportRtf({ type: 'doc', content }, page).text();

test('RTF headings keep their alignment and indent', async () => {
  const rtf = await rtfOf([
    { type: 'heading', attrs: { level: 1, textAlign: 'center' }, content: [text('Giua')] },
    { type: 'heading', attrs: { level: 2, textAlign: 'right', indent: 1 }, content: [text('Phai')] },
    { type: 'heading', attrs: { level: 3 }, content: [text('Trai')] },
  ]);
  assert.match(rtf, /\{\\pard\\qc(?:\\[a-z]+\d*)*\\keepn(?:\\[a-z]+\d*)*\\b\\fs48\\cf\d+ \{Giua\}\\par\}/);
  assert.match(rtf, /\{\\pard\\qr\\li720(?:\\[a-z]+\d*)*\\keepn(?:\\[a-z]+\d*)*\\b\\fs36\\cf\d+ \{Phai\}\\par\}/);
  assert.match(rtf, /\{\\pard\\ql(?:\\[a-z]+\d*)*\\keepn(?:\\[a-z]+\d*)*\\b\\fs30\\cf\d+ \{Trai\}\\par\}/);
});

test('RTF table cells keep bold, italic, links and alignment', async () => {
  const cell = (type: string, content: JSONContent[]): JSONContent => ({ type, content });
  const rtf = await rtfOf([{
    type: 'table',
    content: [{
      type: 'tableRow',
      content: [
        cell('tableHeader', [{ type: 'paragraph', content: [text('Ten')] }]),
        cell('tableCell', [{ type: 'paragraph', attrs: { textAlign: 'right' }, content: [text('dam', [{ type: 'bold' }]), text(' nghieng', [{ type: 'italic' }])] }]),
        cell('tableCell', [
          { type: 'paragraph', content: [text('web', [{ type: 'link', attrs: { href: 'https://example.com' } }])] },
          { type: 'paragraph', content: [text('dong hai')] },
        ]),
      ],
    }],
  }]);
  assert.match(rtf, /\{\\pard\\intbl\\ql(?:\\[a-z]+\d*)* \{\\b Ten\}\\cell\}/);
  assert.match(rtf, /\{\\pard\\intbl\\qr(?:\\[a-z]+\d*)* \{\\b dam\}\{\\i  nghieng\}\\cell\}/);
  assert.ok(rtf.includes('HYPERLINK "https://example.com"'), rtf);
  assert.match(rtf, /\{web\}\}\}\}\\par\}\s*\{\\pard\\intbl(?:\\[a-z]+\d*)* \{dong hai\}\\cell\}/);
});

test('RTF ordered lists start from the stored number', async () => {
  const item = (value: string): JSONContent => ({ type: 'listItem', content: [{ type: 'paragraph', content: [text(value)] }] });
  const rtf = await rtfOf([
    { type: 'orderedList', attrs: { start: 5 }, content: [item('nam'), item('sau')] },
    { type: 'orderedList', content: [item('mot')] },
  ]);
  assert.ok(rtf.includes('5.\\tab {nam}'), rtf);
  assert.ok(rtf.includes('6.\\tab {sau}'), rtf);
  assert.ok(rtf.includes('1.\\tab {mot}'), rtf);
});
