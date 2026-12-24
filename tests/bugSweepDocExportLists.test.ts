import assert from 'node:assert/strict';
import test from 'node:test';
import { DOMParser } from '@xmldom/xmldom';
import JSZip from 'jszip';
import { exportOdt, exportRtf } from '../src/lib/docExports.ts';
import { numberText } from '../src/lib/docxNumbering.ts';

const page: any = { size: 'A4', orientation: 'portrait', margins: { top: 96, right: 96, bottom: 96, left: 96 }, header: '', footer: '', pageNumbers: false };
const FORMATS: Record<string, string> = { 1: 'decimal', a: 'lower-alpha', A: 'upper-alpha', i: 'lower-roman', I: 'upper-roman' };
const paragraph = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const li = (text: string, ...nested: any[]) => ({ type: 'listItem', content: [paragraph(text), ...nested] });
const ol = (attrs: any, ...content: any[]) => ({ type: 'orderedList', attrs: { start: 1, listStyle: null, ...attrs }, content });
const ul = (...content: any[]) => ({ type: 'bulletList', attrs: {}, content });
const children = (parent: any, name?: string): any[] => Array.from(parent.childNodes).filter((child: any) => child.nodeType === 1 && (!name || child.localName === name));

async function odtNumbers(doc: any): Promise<string[]> {
  const zip = await JSZip.loadAsync(await (await exportOdt(doc, page, 'T')).arrayBuffer());
  const root = new DOMParser().parseFromString(await zip.file('content.xml')!.async('string'), 'application/xml').documentElement!;
  const styles = new Map<string, any[]>(Array.from(root.getElementsByTagName('text:list-style')).map((style): [string, any[]] => [style.getAttribute('style:name')!, children(style)]));
  const printed: string[] = [];
  const read = (list: any, inherited: string, path: number[]) => {
    const name = list.getAttribute('text:style-name') || inherited;
    let value = 0;
    for (const entry of children(list, 'list-item')) {
      value = Number(entry.getAttribute('text:start-value')) || value + 1;
      const at = [...path, value];
      const levels = styles.get(name)!;
      const own = levels[path.length];
      const attribute = (key: string) => own.getAttribute(key) || '';
      const shownLevels = Number(attribute('text:display-levels')) || 1;
      const text = at.slice(-shownLevels).map((number, index) => {
        const depth = at.length - shownLevels + index;
        return numberText(FORMATS[levels[depth].getAttribute('style:num-format')] ?? 'decimal', number);
      }).join('.');
      const label = own.localName.endsWith('bullet') ? '*' : `${attribute('style:num-prefix')}${text}${attribute('style:num-suffix')}`;
      printed.push(`${label} ${children(entry, 'p')[0].textContent}`);
      for (const nested of children(entry, 'list')) read(nested, name, at);
    }
  };
  for (const list of children(root.getElementsByTagName('office:text')[0], 'list')) read(list, '', []);
  return printed;
}

async function rtfNumbers(doc: any): Promise<string[]> {
  const rtf = await exportRtf(doc, page, 'T').text();
  return [...rtf.matchAll(/ ([^\s]*(?: [^\s\\]*)?)\\tab \{([^}]*)\}/g)].map(([, label, text]) => `${/^\\(?:u|bullet|')/.test(label) ? '*' : label} ${text}`);
}

const CASES: [string, any[], string[]][] = [
  ['default lists keep decimal numbers at every depth', [ol({}, li('a', ol({}, li('b', ol({}, li('c', ol({}, li('d'))))), li('e'))), li('f'))], ['1. a', '1. b', '1. c', '1. d', '2. e', '2. f']],
  ['legal numbering passes to nested default lists', [ol({ listStyle: 'multi-legal' }, li('a', ol({}, li('b', ol({}, li('c'), li('d'))), li('e'))), li('f', ol({ start: 4 }, li('g'))))], ['1. a', '1.1. b', '1.1.1. c', '1.1.2. d', '1.2. e', '2. f', '2.4. g']],
  ['outline numbering counts depth from its own list', [ol({ listStyle: 'multi-outline' }, li('a', ol({}, li('b', ol({}, li('c')))))), ol({}, li('x', ol({ listStyle: 'multi-outline' }, li('y', ol({}, li('z'))))))], ['1. a', 'a. b', 'i. c', '1. x', '1. y', 'a. z']],
  ['a legal list inside another list starts its own path', [ol({}, li('a'), li('b', ol({ listStyle: 'multi-legal' }, li('c', ol({}, li('d'))))))], ['1. a', '2. b', '1. c', '1.1. d']],
  ['starts and restarts are kept at both levels', [ol({ start: 5 }, li('a', ol({ start: 3 }, li('b'), li('c'))), li('d', ol({}, li('e')))), ol({}, li('f'))], ['5. a', '3. b', '4. c', '6. d', '1. e', '1. f']],
  ['custom labels keep their text, format and path', [ol({ listStyle: 'label:decimal:Art %N.' }, li('a', ol({ listStyle: 'label:decimal:%L)' }, li('b'), li('c'))), li('d', ol({ listStyle: 'label:lower-alpha:(%N)' }, li('e'), li('f'))))], ['Art 1. a', '1.1) b', '1.2) c', 'Art 2. d', '(a) e', '(b) f']],
  ['named formats and bullets mix', [ol({ listStyle: 'upper-roman' }, li('a', ol({ listStyle: 'lower-alpha', start: 2 }, li('b', ol({}, li('c')))), ul(li('x', ol({}, li('y'))))))], ['I. a', 'b. b', '1. c', '* x', '1. y']],
];

for (const [name, content, expected] of CASES) {
  test(`ODT and RTF: ${name}`, async () => {
    const doc = { type: 'doc', content };
    assert.deepEqual(await odtNumbers(doc), expected);
    assert.deepEqual(await rtfNumbers(doc), expected);
  });
}
