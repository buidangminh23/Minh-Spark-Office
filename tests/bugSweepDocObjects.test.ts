import assert from 'node:assert/strict';
import test from 'node:test';
import JSZip from 'jszip';
import { DOMParser } from '@xmldom/xmldom';
import { tableNodes } from 'prosemirror-tables';
import { Schema } from 'prosemirror-model';

const xml = new DOMParser().parseFromString('<html/>', 'text/xml');
const styleOf = (element: any) => {
  element.values ??= new Map<string, string>();
  return {
    get width() { return element.values.get('width') ?? ''; },
    set width(value: string) { if (value) element.values.set('width', value); else element.values.delete('width'); },
    set minWidth(value: string) { element.values.set('min-width', value); },
    setProperty: (name: string, value: string) => element.values.set(name, value),
    removeProperty: (name: string) => element.values.delete(name),
  };
};
const proto = Object.getPrototypeOf(xml.createElement('p'));
Object.defineProperty(proto, 'style', { configurable: true, get() { return styleOf(this); } });
Object.defineProperty(proto, 'children', { configurable: true, get() { return Array.from(this.childNodes); } });
(globalThis as any).document ??= xml;
(globalThis as any).DOMParser ??= DOMParser;

const { DocTableView } = await import('../src/editors/doc/tableView.ts');
const { imageWidth } = await import('../src/editors/doc/extensions.ts');
const { exportDocx } = await import('../src/lib/docxConvert.ts');

const schema = new Schema({ nodes: { doc: { content: 'block+' }, paragraph: { group: 'block', content: 'text*' }, text: {}, ...tableNodes({ tableGroup: 'block', cellContent: 'block+', cellAttributes: {} }) } });
const tableOf = (...widths: (number | null)[]) => schema.nodes.table.create(null, schema.nodes.table_row.create(null, widths.map((width) => schema.nodes.table_cell.create({ colwidth: width ? [width] : null }, schema.nodes.paragraph.create()))));

test('undoing a column resize gives the column its old width on screen', () => {
  const view = new DocTableView(tableOf(null, null), 25, null as any);
  const shown = () => (Array.from(view.colgroup.children) as any[]).map((column) => column.style.width);
  assert.deepEqual(shown(), ['', '']);
  view.update(tableOf(308, null));
  assert.deepEqual(shown(), ['308px', '']);
  view.update(tableOf(null, null));
  assert.deepEqual(shown(), ['', '']);
  view.update(tableOf(308, 90));
  assert.deepEqual(shown(), ['308px', '90px']);
});

test('a copied picture keeps a width the exports can read', () => {
  assert.equal(imageWidth('293px'), 293);
  assert.equal(imageWidth('293'), 293);
  assert.equal(imageWidth('50%'), '50%');
  assert.equal(imageWidth(''), null);
});

const page: any = { size: 'A4', orientation: 'portrait', margins: { top: 97, right: 97, bottom: 97, left: 97 }, header: '', footer: '', pageNumbers: false };
const p = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
const cell = (content: any[], width?: number, attrs = {}) => ({ type: 'tableCell', attrs: { colwidth: width ? [width] : null, ...attrs }, content });
const table = (...rows: any[][]) => ({ type: 'table', content: rows.map((content) => ({ type: 'tableRow', content })) });
const grids = async (...content: any[]) => {
  const zip = await JSZip.loadAsync(await (await exportDocx({ type: 'doc', content }, page, 'T')).arrayBuffer());
  const body = await zip.file('word/document.xml')!.async('string');
  return [...body.matchAll(/<w:tblGrid>(.*?)<\/w:tblGrid>/g)].map((grid) => [...grid[1].matchAll(/w:w="(\d+)"/g)].map((column) => Math.round(Number(column[1]) / 15)));
};

test('columns without a width share what the sized ones leave', async () => {
  assert.deepEqual(await grids(table([cell([p('a')], 300), cell([p('b')]), cell([p('c')])])), [[300, 150, 150]]);
});

test('a nested table is no wider than its cell', async () => {
  const [, inner] = await grids(table([cell([p('a'), table([cell([p('x')], 120), cell([p('y')])])], 300), cell([p('b')], 300)]));
  assert.deepEqual(inner, [120, 164]);
});

test('a nested table under a merged cell takes the width of its own column', async () => {
  const [, inner] = await grids(table([cell([p('a')], 100, { rowspan: 2 }), cell([p('b')], 500)], [cell([table([cell([p('x')], 120), cell([p('y')])])], 500)]));
  assert.deepEqual(inner, [120, 364]);
});
