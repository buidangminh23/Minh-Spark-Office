import type JSZip from 'jszip';
import { tableStyleHides } from './docxTableStyleHiding';
import { ommlToText } from './ommlText';

const PARTS = /^word\/(?:document|footnotes|endnotes|header\d*|footer\d*)\.xml$/;
const VISIBLE_PARTS = ['t', 'sym', 'drawing', 'pict', 'object', 'oMath', 'noBreakHyphen', 'footnoteReference', 'endnoteReference'];
const FIELD_PARTS = ['rPr', 'fldChar', 'instrText'];
const REWRITTEN = /<(?:\w+:)?(?:fldSimple|oMath|ruby|dir|bdo|ptab|cr)\b/;
const parse = (source: string) => new DOMParser().parseFromString(source, 'application/xml');
const children = (element: Element | undefined) => (element ? Array.from(element.childNodes).filter((node): node is Element => node.nodeType === 1) : []);
const child = (element: Element | undefined, name: string) => children(element).find((node) => node.localName === name);
const value = (element: Element | undefined, name = 'val') => (element && Array.from(element.attributes).find((attribute) => attribute.localName === name)?.value) || undefined;
const enabled = (element: Element | undefined) => (element ? !['0', 'false', 'off'].includes(value(element) ?? '') : undefined);

function hiddenStyles(source: string | undefined) {
  const root = source ? parse(source).documentElement : undefined;
  const styles = children(root).filter((node) => node.localName === 'style');
  const byId = new Map(styles.map((style) => [value(style, 'styleId') ?? '', style]));
  const defaults = new Map(styles.filter((style) => ['1', 'true', 'on'].includes(value(style, 'default') ?? '')).map((style) => [value(style, 'type'), value(style, 'styleId') ?? '']));
  const everywhere = enabled(child(child(child(child(root, 'docDefaults'), 'rPrDefault'), 'rPr'), 'vanish')) ?? false;
  const known = new Map<string, boolean>();
  const hides = (id: string, seen = new Set<string>()): boolean => {
    const before = known.get(id);
    if (before !== undefined || seen.has(id)) return before ?? false;
    seen.add(id);
    const style = byId.get(id);
    const parent = value(child(style, 'basedOn'));
    const result = enabled(child(child(style, 'rPr'), 'vanish')) ?? (parent !== undefined && hides(parent, seen));
    known.set(id, result);
    return result;
  };
  const inTable = tableStyleHides(byId, defaults.get('table'));
  return (run: Element) => {
    if (everywhere) return true;
    const style = (type: string, id: string | undefined) => hides(id ?? defaults.get(type) ?? '');
    const levels = [inTable(run), style('paragraph', value(child(child(paragraphOf(run), 'pPr'), 'pStyle'))), style('character', value(child(child(run, 'rPr'), 'rStyle')))];
    return levels.filter(Boolean).length % 2 === 1;
  };
}

type Hides = ReturnType<typeof hiddenStyles>;

function paragraphOf(run: Element) {
  let node = run.parentNode as Element | null;
  while (node && node.localName !== 'p') node = node.parentNode as Element | null;
  return node ?? undefined;
}

function dropHiddenRuns(root: Element, word: string | null, hides: Hides) {
  for (const run of Array.from(root.getElementsByTagNameNS(word, 'r'))) {
    const properties = child(run, 'rPr');
    if (!(enabled(child(properties, 'vanish')) ?? hides(run))) continue;
    for (const node of children(run)) if (!FIELD_PARTS.includes(node.localName)) run.removeChild(node);
  }
}

function dropHiddenRows(root: Element, word: string | null) {
  for (const row of Array.from(root.getElementsByTagNameNS(word, 'tr')).reverse()) {
    if (!enabled(child(child(row, 'trPr'), 'hidden')) || VISIBLE_PARTS.some((name) => row.getElementsByTagNameNS('*', name).length)) continue;
    const table = row.parentNode as Element;
    table.removeChild(row);
    if (table.localName === 'tbl' && !table.getElementsByTagNameNS(word, 'tr').length) table.parentNode!.removeChild(table);
  }
}

function withoutRuby(outer: Element, textRun: (text: string) => Element): Element[] {
  const properties = child(outer, 'rPr');
  const output: Element[] = [];
  let open: Element | undefined;
  for (const node of children(outer)) {
    if (node === properties) continue;
    if (node.localName !== 'ruby') {
      if (!open) {
        open = outer.cloneNode(false) as Element;
        if (properties) open.appendChild(properties.cloneNode(true));
        output.push(open);
      }
      open.appendChild(node);
      continue;
    }
    open = undefined;
    const reading = child(node, 'rt')?.textContent?.trim();
    output.push(...children(child(node, 'rubyBase')), ...(reading ? [textRun(`(${reading})`)] : []));
  }
  return output;
}

export async function exposeDocxText(zip: JSZip, documentPath = 'word/document.xml'): Promise<boolean> {
  const styles = await zip.file('word/styles.xml')?.async('string');
  const styled = !!styles && /<(?:\w+:)?vanish\b/.test(styles);
  const hides = hiddenStyles(styled ? styles : undefined);
  let changed = false;
  for (const entry of zip.file(/\.xml$/).filter(({ name }) => name === documentPath || PARTS.test(name))) {
    const source = await entry.async('string');
    const hidden = styled || /<(?:\w+:)?vanish\b/.test(source);
    if (!hidden && !REWRITTEN.test(source)) continue;
    const document = parse(source);
    const root = document.documentElement;
    const word = root.namespaceURI;
    const make = (name: string, attributes: Record<string, string> = {}, text?: string) => {
      const prefix = root.prefix ? `${root.prefix}:` : '';
      const element = document.createElementNS(word, prefix + name);
      for (const [key, content] of Object.entries(attributes)) element.setAttributeNS(word, prefix + key, content);
      if (text !== undefined) {
        element.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
        element.appendChild(document.createTextNode(text));
      }
      return element;
    };
    const run = (content: Element) => {
      const element = make('r');
      element.appendChild(content);
      return element;
    };
    const replace = (node: Element, nodes: Element[]) => {
      for (const item of nodes) node.parentNode!.insertBefore(item, node);
      node.parentNode!.removeChild(node);
    };
    if (hidden) {
      dropHiddenRuns(root, word, hides);
      dropHiddenRows(root, word);
    }
    for (const outer of Array.from(root.getElementsByTagNameNS(word, 'r')).filter((node) => child(node, 'ruby'))) replace(outer, withoutRuby(outer, (text) => run(make('t', {}, text))));
    for (const name of ['dir', 'bdo']) for (const wrapper of Array.from(root.getElementsByTagNameNS(word, name))) replace(wrapper, children(wrapper));
    for (const [name, plain] of [['ptab', 'tab'], ['cr', 'br']]) for (const mark of Array.from(root.getElementsByTagNameNS(word, name))) replace(mark, [make(plain)]);
    for (const field of Array.from(root.getElementsByTagNameNS(word, 'fldSimple'))) replace(field, [
      run(make('fldChar', { fldCharType: 'begin' })),
      run(make('instrText', {}, value(field, 'instr') ?? '')),
      run(make('fldChar', { fldCharType: 'separate' })),
      ...children(field).filter((node) => node.localName !== 'fldData'),
      run(make('fldChar', { fldCharType: 'end' })),
    ]);
    for (const group of Array.from(root.getElementsByTagNameNS('*', 'oMathPara'))) replace(group, children(group).filter((node) => node.localName === 'oMath').flatMap((math, index) => (index ? [run(make('br')), math] : [math])));
    for (const math of Array.from(root.getElementsByTagNameNS('*', 'oMath'))) {
      const text = ommlToText(math);
      replace(math, text ? [run(make('t', {}, text))] : []);
    }
    zip.file(entry.name, new XMLSerializer().serializeToString(document));
    changed = true;
  }
  return changed;
}
