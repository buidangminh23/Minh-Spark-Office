import { decodeXmlEntities, localName, type XmlNode } from './miniXml';

export interface SpanNode extends XmlNode {
  children: SpanNode[];
  start: number;
  end: number;
  inner: number;
  close: number;
}

export type Patch = { start: number; end: number; text: string };

const TOKEN = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<(\/?)([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>|[^<]+/g;
const ATTRIBUTE = /([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

export function parseSpans(source: string): SpanNode | undefined {
  const holder: SpanNode = { name: '', attrs: {}, children: [], text: '', start: 0, end: source.length, inner: 0, close: source.length };
  const stack = [holder];
  const tokens = new RegExp(TOKEN.source, 'y');
  tokens.lastIndex = source.charCodeAt(0) === 0xfeff ? 1 : 0;
  while (tokens.lastIndex < source.length) {
    const at = tokens.lastIndex;
    const match = tokens.exec(source);
    if (!match) return undefined;
    const current = stack[stack.length - 1];
    if (match[3] === undefined) {
      if (match[1] !== undefined) current.text += match[1];
      else if (!match[0].startsWith('<')) current.text += decodeXmlEntities(match[0]);
      continue;
    }
    if (match[2]) {
      if (stack.length < 2 || current.name !== match[3]) return undefined;
      current.close = at;
      current.end = tokens.lastIndex;
      stack.pop();
      continue;
    }
    const attrs = Object.fromEntries([...match[4].matchAll(ATTRIBUTE)].map((item) => [item[1], decodeXmlEntities(item[2] ?? item[3] ?? '')]));
    const node: SpanNode = { name: match[3], attrs, children: [], text: '', start: at, end: tokens.lastIndex, inner: tokens.lastIndex, close: tokens.lastIndex };
    current.children.push(node);
    if (!match[5]) stack.push(node);
  }
  return stack.length === 1 && holder.children.length === 1 ? holder.children[0] : undefined;
}

const allowed = (char: string) => char >= ' ' || char === '\t' || char === '\n' || char === '\r';

export const escapeXml = (value: string) => Array.from(value).filter(allowed).join('').replace(/[&<>"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char] ?? char);

export const part = (node: SpanNode | undefined, ...names: string[]): SpanNode | undefined =>
  names.reduce<SpanNode | undefined>((current, name) => current?.children.find((item) => localName(item.name) === name), node);

export const partsOf = (node: SpanNode | undefined, name: string): SpanNode[] => (node?.children ?? []).filter((item) => localName(item.name) === name);

export function applyPatches(source: string, patches: Patch[]): string {
  const pieces: string[] = [];
  let at = 0;
  for (const patch of [...patches].sort((left, right) => right.start - left.start || right.end - left.end).reverse()) {
    pieces.push(source.slice(at, patch.start), patch.text);
    at = Math.max(at, patch.end);
  }
  return [...pieces, source.slice(at)].join('');
}

export function withAttribute(tag: string, name: string, value: string | undefined): string {
  const known = new RegExp(`\\s${name}\\s*=\\s*(?:"[^"]*"|'[^']*')`);
  const bare = tag.replace(known, '');
  return value === undefined ? bare : bare.replace(/^<[\w:.-]+/, (head) => `${head} ${name}="${escapeXml(value)}"`);
}
