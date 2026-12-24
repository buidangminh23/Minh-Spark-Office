const RULE = 'office23-rule';
const CODE = 'office23-code';
const QUOTE = 'office23-quote';
const INLINE_CODE = 'office23-inline-code';
const MONOSPACED = /^(?:consolas|courier(?: new)?|lucida console|cascadia (?:code|mono)|menlo|monaco|sf mono|source code pro|fira (?:code|mono)|jetbrains mono|roboto mono|liberation mono|dejavu sans mono|ubuntu mono|andale mono)$/i;
const CODE_STYLES = /^(?:html preformatted|preformatted text)$/i;
const INLINE_CODE_STYLES = /^html code$/i;
const TEXT_PARTS = ['t', 'sym', 'noBreakHyphen'];
const VISIBLE = [...TEXT_PARTS, 'drawing', 'object', 'oMath', 'footnoteReference', 'endnoteReference', 'fldChar', 'br', 'AlternateContent'];
const SIDES = ['top', 'left', 'bottom', 'right'];
const MIN_QUOTE_BORDER = 12;

const children = (element: Element | null | undefined) => (element ? Array.from(element.childNodes).filter((node): node is Element => node.nodeType === 1) : []);
const child = (element: Element | null | undefined, name: string) => children(element).find((node) => node.localName === name);
const value = (element: Element | undefined, name = 'val') => (element && Array.from(element.attributes).find((attribute) => attribute.localName === name)?.value) || undefined;
const last = <T>(items: (T | undefined)[]) => items.filter((item): item is T => item !== undefined).at(-1);
const shaded = (properties: Element | null | undefined) => /^[0-9a-f]{6}$/i.test(value(child(properties, 'shd'), 'fill') ?? '');

export type StyleLayer = { name: string; pPr: Element | null; rPr: Element | null };
type StyleChain = (id: string | undefined) => StyleLayer[];

export const BLOCK_STYLE_MAP = [`p.${RULE} => hr:fresh`, `p.${CODE} => pre:separator('\n')`, `p.${QUOTE} => blockquote > p:fresh`, `r.${INLINE_CODE} => code`];

function borders(properties: (Element | null | undefined)[]) {
  const shown = new Map<string, number>();
  for (const item of properties) for (const side of children(child(item, 'pBdr'))) {
    if (/^(?:nil|none)$/.test(value(side) ?? 'none')) shown.delete(side.localName);
    else shown.set(side.localName, Number(value(side, 'sz')) || 0);
  }
  return shown;
}

function isHorizontalLine(paragraph: Element, shown: Map<string, number>) {
  const picture = paragraph.getElementsByTagNameNS('*', 'pict');
  if (VISIBLE.some((name) => paragraph.getElementsByTagNameNS('*', name).length)) return false;
  if (picture.length) return Array.from(picture).every((item) => children(item).some((shape) => /^(?:t|true)$/.test(value(shape, 'hr') ?? '')));
  return (shown.has('bottom') || shown.has('top')) && !shown.has('left') && !shown.has('right');
}

export function markDocxBlocks(paragraphs: readonly Element[], word: string | null, prefix: string, chain: StyleChain, runsOf: (paragraph: Element) => Element[]): { inlineCode: ReadonlySet<Element>; apply: () => boolean } {
  const blocks = new Map<Element, string>();
  const inlineCode = new Set<Element>();
  for (const paragraph of paragraphs) {
    const own = child(paragraph, 'pPr');
    const layers = chain(value(child(own, 'pStyle')));
    const properties = [...layers.map((layer) => layer.pPr), own];
    const shown = borders(properties);
    const runs = runsOf(paragraph).filter((run) => children(run).some((node) => TEXT_PARTS.includes(node.localName)));
    const listed = properties.some((item) => child(item, 'numPr'));
    if (!runs.length) {
      if (!listed && isHorizontalLine(paragraph, shown)) blocks.set(paragraph, RULE);
      continue;
    }
    const code = runs.map((run) => {
      const direct = child(run, 'rPr');
      const character = chain(value(child(direct, 'rStyle')) ?? '');
      const looks = [...layers.map((layer) => layer.rPr), ...character.map((layer) => layer.rPr), direct];
      const font = last(looks.map((look) => value(child(look, 'rFonts'), 'ascii')));
      const named = character.some((layer) => INLINE_CODE_STYLES.test(layer.name));
      return { run, fixed: named || MONOSPACED.test(font ?? ''), marked: named || looks.slice(layers.length).some(shaded) };
    });
    const heading = layers.some((layer) => /^(?:heading|title|subtitle|toc)\b/i.test(layer.name));
    if (!listed && !heading && (layers.some((layer) => CODE_STYLES.test(layer.name)) || (properties.some(shaded) && code.every((item) => item.fixed)))) {
      blocks.set(paragraph, CODE);
      continue;
    }
    for (const { run, fixed, marked } of code) if (fixed && marked) inlineCode.add(run);
    const indent = last(properties.map((item) => value(child(item, 'ind'), 'left') ?? value(child(item, 'ind'), 'start')));
    if (!listed && !heading && (shown.get('left') ?? 0) >= MIN_QUOTE_BORDER && SIDES.every((side) => side === 'left' || !shown.has(side)) && Number(indent) > 0) blocks.set(paragraph, QUOTE);
  }
  const setStyle = (holder: Element, container: string, tag: string, style: string) => {
    const document = holder.ownerDocument;
    const properties = child(holder, container) ?? holder.insertBefore(document.createElementNS(word, prefix + container), holder.firstChild);
    const old = child(properties, tag);
    if (old) properties.removeChild(old);
    const mark = document.createElementNS(word, prefix + tag);
    mark.setAttributeNS(word, `${prefix}val`, style);
    properties.insertBefore(mark, properties.firstChild);
  };
  return {
    inlineCode,
    apply: () => {
      for (const [paragraph, style] of blocks) {
        setStyle(paragraph, 'pPr', 'pStyle', style);
        if (style === RULE) for (const picture of Array.from(paragraph.getElementsByTagNameNS('*', 'pict'))) picture.parentNode!.removeChild(picture);
      }
      for (const run of inlineCode) setStyle(run, 'rPr', 'rStyle', INLINE_CODE);
      return blocks.size + inlineCode.size > 0;
    },
  };
}

export const restoreCodeLines = (html: string) => html.replace(/<pre>([\s\S]*?)<\/pre>/g, (_, code: string) => {
  const lines = code.replace(/^((?:<[^>]+>)*) ((?:<[^>]+>)*)$/gm, '$1$2');
  return `<pre>${/^(?:<[^>]+>)*\n/.test(lines) ? '\n' : ''}${lines}</pre>`;
});
