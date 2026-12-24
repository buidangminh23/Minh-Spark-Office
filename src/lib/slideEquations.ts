import { localName, parseXml, type XmlNode } from './miniXml';
import { ommlToText } from './ommlText';

const MATH = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const DRAWING_2010 = 'http://schemas.microsoft.com/office/drawing/2010/main';
const COMPATIBILITY = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
const EQUATION_ROOTS = new Set(['m:oMath', 'm:oMathPara']);
const BODY_ROOT = 'p:txBody';

const escapeText = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttribute = (value: string) => escapeText(value).replace(/"/g, '&quot;').replace(/[\t\r\n]/g, (char) => `&#${char.charCodeAt(0)};`);
const allowed = (name: string) => /^(?:m|a):[\w.-]+$/.test(name) && !/^a:(?:hlink|blip|snd|extLst)/.test(name) || name === 'a14:m' || name === BODY_ROOT;

function serialize(node: XmlNode): string {
  if (!allowed(node.name)) return '';
  const attributes = Object.entries(node.attrs).filter(([name]) => /^(?:[a-zA-Z][\w-]*|m:[\w-]+|xml:space)$/.test(name) && name !== 'xmlns');
  const body = node.children.length ? node.children.map(serialize).join('') : escapeText(node.text);
  const open = `${node.name}${attributes.map(([name, value]) => ` ${name}="${escapeAttribute(value)}"`).join('')}`;
  return body ? `<${open}>${body}</${node.name}>` : `<${open}/>`;
}

export const equationXml = (node: XmlNode) => node.children.filter((item) => EQUATION_ROOTS.has(item.name)).map(serialize).join('');
export const equationBodyXml = (node: XmlNode) => serialize(node);

const withMath = (xml: string, root: string) => xml.replace(`<${root}`, `<${root} xmlns:m="${MATH}"`);

export function safeEquation(xml: unknown): string {
  if (typeof xml !== 'string') return '';
  const clean = equationXml(parseXml(xml));
  return clean && `<a14:m>${clean.replace(/<m:oMath(?:Para)?(?=[\s>/])/g, (tag) => `${tag} xmlns:m="${MATH}"`)}</a14:m>`;
}

export function safeEquationBody(xml: unknown): string {
  if (typeof xml !== 'string') return '';
  const root = parseXml(xml).children.find((node) => node.name === BODY_ROOT);
  const clean = root && root.children[0]?.name === 'a:bodyPr' ? serialize(root) : '';
  return clean.includes('<a14:m>') ? withMath(clean, BODY_ROOT) : '';
}

export const withEquationFallback = (choice: string, fallback: string) =>
  `<mc:AlternateContent xmlns:mc="${COMPATIBILITY}"><mc:Choice xmlns:a14="${DRAWING_2010}" Requires="a14">${choice}</mc:Choice><mc:Fallback>${fallback}</mc:Fallback></mc:AlternateContent>`;

const domLike = (node: XmlNode): Element => ({
  nodeType: 1,
  localName: localName(node.name),
  textContent: node.text,
  childNodes: node.children.map(domLike),
  attributes: Object.entries(node.attrs).map(([name, value]) => ({ localName: localName(name), value })),
}) as unknown as Element;

export const equationText = (node: XmlNode) =>
  node.children.filter((item) => EQUATION_ROOTS.has(item.name)).map((item) => ommlToText(domLike(item))).join(' ').replace(/\s*\n\s*/g, ' ').trim() || 'Phương trình';
