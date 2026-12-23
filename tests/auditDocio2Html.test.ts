import assert from 'node:assert/strict';
import test from 'node:test';
import { DOMParser } from '@xmldom/xmldom';
import { conversionHtmlFragment, conversionNodeText } from '../src/lib/officeConversionDocument.ts';
import { exportRtf } from '../src/lib/docExports.ts';

const proto: any = Object.getPrototypeOf(new DOMParser().parseFromString('<a/>', 'application/xml').documentElement);
Object.defineProperty(proto, 'children', { get() { return Array.from(this.childNodes).filter((n: any) => n.nodeType === 1); }, configurable: true });
proto.querySelectorAll = () => [];
const originalAttr = proto.getAttribute;
proto.getAttribute = function (name: string) { return this.hasAttribute(name) ? originalAttr.call(this, name) : null; };

const fragment = (markup: string) => new DOMParser().parseFromString(`<root>${markup}</root>`, 'application/xml').documentElement as unknown as DocumentFragment;

test('source newlines and indentation in HTML collapse to single spaces', () => {
  const { json } = conversionHtmlFragment(fragment('<p>\n    First line\n    second line\n  </p>'));
  assert.equal(conversionNodeText(json).trim(), 'First line second line');
  const texts: string[] = [];
  const walk = (node: any) => { if (typeof node.text === 'string') texts.push(node.text); (node.content ?? []).forEach(walk); };
  walk(json);
  assert.ok(texts.every((text) => !/[\n\t]| {2}/.test(text)));
});

test('RTF export of imported HTML does not emit a line break for source newlines', async () => {
  const { json } = conversionHtmlFragment(fragment('<p>alpha\nbeta</p>'));
  const rtf = await exportRtf(json as any, { size: 'A4', orientation: 'portrait', margins: { top: 96, right: 96, bottom: 96, left: 96 } } as any).text();
  assert.doesNotMatch(rtf, /\\line/);
  assert.match(rtf, /alpha beta/);
});
