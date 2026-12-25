import type JSZip from 'jszip';
import { levelLabel, linkedAbstract, NumberCounters, orderedStyle, type NumberInstance, type NumberLevel, type NumberLevels } from './docxNumbering';

export type ParagraphNumber = { value: number; label: string; style: string };
export type NumberedDocx = { buffer: ArrayBuffer; numbers: ParagraphNumber[] };

const BOOKMARK = 'office23-number-';
const CONTENT_TAGS = ['t', 'drawing', 'pict', 'object', 'sym', 'oMath', 'noBreakHyphen'];
const parse = (source: string) => new DOMParser().parseFromString(source, 'application/xml');
const children = (element: Element | undefined) => (element ? Array.from(element.childNodes).filter((node): node is Element => node.nodeType === 1) : []);
const child = (element: Element | undefined, name: string) => children(element).find((node) => node.localName === name);
const value = (element: Element | undefined, name = 'val') => (element && Array.from(element.attributes).find((attribute) => attribute.localName === name)?.value) || undefined;
const enabled = (element: Element | undefined) => !!element && !['0', 'false', 'off'].includes(value(element) ?? '');

type Numbering = { instances: Map<string, NumberInstance>; styleLevels: Map<string, { numId?: string; level: number }> };

function readLevel(element: Element): NumberLevel {
  const restart = value(child(element, 'lvlRestart'));
  return { format: value(child(element, 'numFmt')) ?? 'decimal', text: value(child(element, 'lvlText')) ?? '', start: Number(value(child(element, 'start')) ?? 1), ...(enabled(child(element, 'isLgl')) && { legal: true }), ...(restart !== undefined && { restart: Number(restart) }) };
}

function readNumbering(source: string): Numbering {
  const root = parse(source).documentElement;
  const abstracts = new Map(children(root).filter((node) => node.localName === 'abstractNum').map((node) => [value(node, 'abstractNumId') ?? '', node]));
  const links = new Map([...abstracts].map(([id, node]) => [id, { style: value(child(node, 'styleLink')), target: value(child(node, 'numStyleLink')) }]));
  const instances = new Map<string, NumberInstance>();
  const styleLevels: Numbering['styleLevels'] = new Map();
  for (const element of children(root).filter((node) => node.localName === 'num')) {
    const numId = value(element, 'numId') ?? '';
    const abstractId = linkedAbstract(value(child(element, 'abstractNumId')) ?? '', links);
    const levels: NumberLevels = new Map();
    for (const level of children(abstracts.get(abstractId)).filter((node) => node.localName === 'lvl')) {
      const index = Number(value(level, 'ilvl'));
      levels.set(index, readLevel(level));
      const style = value(child(level, 'pStyle'));
      if (style && !styleLevels.has(style)) styleLevels.set(style, { numId, level: index });
    }
    const starts = new Map<number, number>();
    for (const override of children(element).filter((node) => node.localName === 'lvlOverride')) {
      const index = Number(value(override, 'ilvl'));
      const replaced = child(override, 'lvl');
      if (replaced) levels.set(index, readLevel(replaced));
      const start = value(child(override, 'startOverride'));
      if (start !== undefined) starts.set(index, Number(start));
    }
    instances.set(numId, { abstractId, levels, starts });
  }
  return { instances, styleLevels };
}

function styleNumbers(source: string | undefined, { styleLevels }: Numbering) {
  const styles = new Map(source ? children(parse(source).documentElement).filter((node) => node.localName === 'style').map((node) => [value(node, 'styleId') ?? '', node]) : []);
  return (styleId: string | undefined) => {
    let numId: string | undefined;
    let level: number | undefined;
    const seen = new Set<string>();
    for (let id = styleId; id && styles.has(id) && !seen.has(id); id = value(child(styles.get(id), 'basedOn'))) {
      seen.add(id);
      const properties = child(child(styles.get(id), 'pPr'), 'numPr');
      const linked = styleLevels.get(id);
      numId ??= value(child(properties, 'numId'));
      const own = value(child(properties, 'ilvl'));
      level ??= own === undefined ? linked?.level : Number(own);
      if (numId !== undefined) break;
    }
    return { numId, level };
  };
}

function hasFallbackCopy(paragraph: Element): boolean {
  for (let node = paragraph.parentNode as Element | null; node?.nodeType === 1; node = node.parentNode as Element | null) {
    if (node.localName === 'Choice' && child(node.parentNode as Element, 'Fallback')?.getElementsByTagNameNS('*', 'p').length) return true;
  }
  return false;
}

export async function markNumberedParagraphs(zip: JSZip): Promise<NumberedDocx | undefined> {
  const [documentXml, numberingXml, stylesXml] = await Promise.all(['document', 'numbering', 'styles'].map((part) => zip.file(`word/${part}.xml`)?.async('string')));
  if (!documentXml || !numberingXml) return undefined;
  const numbering = readNumbering(numberingXml);
  const inherited = styleNumbers(stylesXml, numbering);
  const document = parse(documentXml);
  const word = document.documentElement.namespaceURI;
  const prefix = document.documentElement.prefix;
  const empty: NumberInstance = { abstractId: '', levels: new Map(), starts: new Map() };
  const counters = new NumberCounters((numId) => numbering.instances.get(numId) ?? empty);
  const numbers: ParagraphNumber[] = [];
  for (const paragraph of Array.from(document.getElementsByTagNameNS(word, 'p'))) {
    if (hasFallbackCopy(paragraph)) continue;
    const properties = child(paragraph, 'pPr');
    const own = child(properties, 'numPr');
    const style = inherited(value(child(properties, 'pStyle')));
    const numId = value(child(own, 'numId')) ?? style.numId;
    const levels = numId === undefined || numId === '0' ? undefined : numbering.instances.get(numId)?.levels;
    const level = Number(value(child(own, 'ilvl')) ?? style.level ?? 0);
    const definition = levels?.get(level);
    if (!numId || !levels || !definition) continue;
    const step = counters.next(numId, level);
    step.commit();
    if (definition.format === 'bullet' || !CONTENT_TAGS.some((tag) => paragraph.getElementsByTagNameNS('*', tag).length)) continue;
    const reached = new Map(Array.from({ length: level + 1 }, (_, at) => [at, step.at(at).value]));
    const bookmark = document.createElementNS(word, prefix ? `${prefix}:bookmarkStart` : 'bookmarkStart');
    bookmark.setAttributeNS(word, prefix ? `${prefix}:name` : 'name', BOOKMARK + numbers.length);
    numbers.push({ value: step.value, label: levelLabel(levels, level, reached).trim(), style: orderedStyle(levels, level) });
    paragraph.insertBefore(bookmark, properties ? properties.nextSibling : paragraph.firstChild);
  }
  if (!numbers.length) return undefined;
  zip.file('word/document.xml', new XMLSerializer().serializeToString(document));
  try {
    return { buffer: await zip.generateAsync({ type: 'arraybuffer' }), numbers };
  } finally { zip.file('word/document.xml', documentXml); }
}

export function numberedHtml(html: string, numbers: readonly ParagraphNumber[]): DocumentFragment {
  const template = document.createElement('template');
  template.innerHTML = html;
  const items = new Map<Element, ParagraphNumber>();
  for (const anchor of Array.from(template.content.querySelectorAll(`a[id^="${BOOKMARK}"]`))) {
    const number = numbers[Number(anchor.id.slice(BOOKMARK.length))];
    const block = anchor.closest('li,h1,h2,h3,h4,h5,h6,p');
    const list = block?.closest('li');
    if (number && list && !/^h/i.test(block!.tagName) && list.parentElement?.tagName === 'OL') {
      if (!items.has(list)) items.set(list, number);
    } else if (number?.label) anchor.before(`${number.label} `);
    anchor.replaceWith(...Array.from(anchor.childNodes));
  }
  for (const [item, { value: position, label, style }] of items) {
    if (label !== `${position}.`) item.setAttribute('data-marker', label);
    const list = item.parentElement!;
    const previous = item.previousElementSibling;
    const before = previous && items.get(previous);
    let own = list;
    if (previous && before && (before.value + 1 !== position || before.style !== style)) {
      own = list.cloneNode(false) as HTMLElement;
      for (let node: ChildNode | null = item; node;) { const next: ChildNode | null = node.nextSibling; own.append(node); node = next; }
      list.after(own);
    } else if (previous) continue;
    if (position === 1) own.removeAttribute('start');
    else own.setAttribute('start', String(position));
    if (style) own.setAttribute('data-list-style', style);
    else own.removeAttribute('data-list-style');
  }
  for (const [item, { label }] of items) if (item.closest('[data-list-style]')) item.setAttribute('data-marker', label);
  return template.content;
}
