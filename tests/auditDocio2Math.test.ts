import assert from 'node:assert/strict';
import test from 'node:test';
import { DOMParser } from '@xmldom/xmldom';
import { ommlToLatex } from '../src/lib/ommlLatex.ts';
import { latexToMath } from '../src/lib/docxMath.ts';

const proto: any = Object.getPrototypeOf(new DOMParser().parseFromString('<a/>', 'application/xml').documentElement);
Object.defineProperty(proto, 'children', { get() { return Array.from(this.childNodes).filter((n: any) => n.nodeType === 1); }, configurable: true });
const originalAttr = proto.getAttribute;
proto.getAttribute = function (name: string) { return this.hasAttribute(name) ? originalAttr.call(this, name) : null; };

const omml = (inner: string) => {
  const doc = new DOMParser().parseFromString(`<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">${inner}</m:oMath>`, 'application/xml');
  return ommlToLatex(doc.documentElement as unknown as Element);
};
const run = (text: string) => `<m:r><m:t>${text}</m:t></m:r>`;

test('OMML text with LaTeX special characters is escaped', () => {
  assert.equal(omml(run('50%')), '50\\%');
  assert.equal(omml(run('a_b')), 'a\\_b');
  assert.equal(omml(run('{x}')), '\\{x\\}');
  assert.equal(omml(run('R&amp;D #1 $5')), 'R\\&D \\#1 \\$5');
});

test('OMML limLow and limUpp keep the limit', () => {
  assert.equal(omml(`<m:limLow><m:e>${run('lim')}</m:e><m:lim>${run('x→0')}</m:lim></m:limLow>`), '\\lim_{x\\to 0}');
  assert.equal(omml(`<m:limLow><m:e>${run('a')}</m:e><m:lim>${run('b')}</m:lim></m:limLow>`), '\\underset{b}{a}');
  assert.equal(omml(`<m:limUpp><m:e>${run('a')}</m:e><m:lim>${run('b')}</m:lim></m:limUpp>`), '\\overset{b}{a}');
});

test('OMML delimiters keep every element and braces', () => {
  assert.equal(omml(`<m:d><m:e>${run('a')}</m:e><m:e>${run('b')}</m:e></m:d>`), '\\left(a\\middle|b\\right)');
  assert.equal(omml(`<m:d><m:dPr><m:begChr m:val="{"/><m:endChr m:val=""/></m:dPr><m:e>${run('x')}</m:e></m:d>`), '\\left\\{x\\right.');
  assert.equal(omml(`<m:d><m:dPr><m:sepChr m:val=","/></m:dPr><m:e>${run('a')}</m:e><m:e>${run('b')}</m:e><m:e>${run('c')}</m:e></m:d>`), '\\left(a,b,c\\right)');
});

test('OMML accents and matrices are converted', () => {
  assert.equal(omml(`<m:acc><m:e>${run('x')}</m:e></m:acc>`), '\\hat{x}');
  assert.equal(omml(`<m:m><m:mr><m:e>${run('a')}</m:e><m:e>${run('b')}</m:e></m:mr><m:mr><m:e>${run('c')}</m:e><m:e>${run('d')}</m:e></m:mr></m:m>`), '\\begin{matrix}a & b \\\\ c & d\\end{matrix}');
});

const texts = (parts: any[]) => parts.map((part) => JSON.stringify(part)).join('');

test('fallback LaTeX reader renders blackboard bold and operator names', () => {
  const output = texts(latexToMath('\\mathbb{R} + \\operatorname{rank}'));
  assert.ok(output.includes('ℝ'));
  assert.ok(!output.includes('mathbb'));
  assert.ok(output.includes('rank'));
  assert.ok(!output.includes('operatorname'));
});
