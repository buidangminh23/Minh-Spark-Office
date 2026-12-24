const children = (element: Element | undefined) => (element ? Array.from(element.childNodes).filter((node): node is Element => node.nodeType === 1) : []);
const child = (element: Element | undefined, name: string) => children(element).find((node) => node.localName === name);
const value = (element: Element | undefined, name = 'val') => (element && Array.from(element.attributes).find((attribute) => attribute.localName === name)?.value) || undefined;
const enabled = (element: Element | undefined) => (element ? !['0', 'false', 'off'].includes(value(element) ?? '') : undefined);
const count = (element: Element | undefined, fallback: number) => Math.max(0, Number(value(element) ?? fallback) || fallback);
const above = (element: Element, name: string) => {
  let node = element.parentNode as Element | null;
  while (node && node.localName !== name) node = node.parentNode as Element | null;
  return node ?? undefined;
};

const LOOK_BITS = { firstRow: 0x20, lastRow: 0x40, firstColumn: 0x80, lastColumn: 0x100, noHBand: 0x200, noVBand: 0x400 };

function tableLook(table: Element) {
  const element = child(child(table, 'tblPr'), 'tblLook');
  const bits = parseInt(value(element) ?? '0', 16) || 0;
  return (name: keyof typeof LOOK_BITS) => {
    const own = value(element, name);
    return own === undefined ? (bits & LOOK_BITS[name]) !== 0 : ['1', 'true', 'on'].includes(own);
  };
}

export function tableStyleHides(styles: Map<string, Element>, defaultStyle: string | undefined) {
  const chain = (id: string | undefined) => {
    const found: Element[] = [];
    for (let style = styles.get(id ?? ''); style && !found.includes(style); style = styles.get(value(child(style, 'basedOn')) ?? '')) found.push(style);
    return found;
  };
  const cells = new Map<Element, boolean>();
  const cellHides = (cell: Element): boolean => {
    const row = above(cell, 'tr');
    const table = row && above(row, 'tbl');
    if (!row || !table) return false;
    const family = chain(value(child(child(table, 'tblPr'), 'tblStyle')) ?? defaultStyle);
    if (!family.length) return false;
    const look = tableLook(table);
    const rows = Array.from(table.getElementsByTagNameNS(row.namespaceURI, 'tr')).filter((node) => above(node, 'tbl') === table);
    const widths = Array.from(row.getElementsByTagNameNS(row.namespaceURI, 'tc')).filter((node) => above(node, 'tr') === row).map((node) => ({ node, span: count(child(child(node, 'tcPr'), 'gridSpan'), 1) }));
    const at = widths.findIndex(({ node }) => node === cell);
    const position = rows.indexOf(row);
    const column = count(child(child(row, 'trPr'), 'gridBefore'), 0) + widths.slice(0, at).reduce((sum, { span }) => sum + span, 0);
    const bandSize = (name: string) => count(family.map((style) => child(child(style, 'tblPr'), name)).find(Boolean), 1);
    const band = (index: number, size: number) => (Math.floor(index / size) % 2 ? 2 : 1);
    const [top, bottom] = [look('firstRow') && !position, look('lastRow') && position === rows.length - 1];
    const [left, right] = [look('firstColumn') && !at, look('lastColumn') && at === widths.length - 1];
    const parts = [
      'wholeTable',
      !look('noVBand') && !left && !right && `band${band(column - (look('firstColumn') ? 1 : 0), bandSize('tblStyleColBandSize'))}Vert`,
      !look('noHBand') && !top && !bottom && `band${band(position - (look('firstRow') ? 1 : 0), bandSize('tblStyleRowBandSize'))}Horz`,
      top && 'firstRow', bottom && 'lastRow', left && 'firstCol', right && 'lastCol',
      top && right && 'neCell', top && left && 'nwCell', bottom && right && 'seCell', bottom && left && 'swCell',
    ];
    const vanish = (properties: (style: Element) => Element | undefined) => family.map((style) => enabled(child(child(properties(style), 'rPr'), 'vanish'))).find((hidden) => hidden !== undefined);
    return parts.reduce<boolean>((hidden, part) => (part ? vanish((style) => children(style).find((node) => node.localName === 'tblStylePr' && value(node, 'type') === part)) : undefined) ?? hidden, vanish((style) => style) ?? false);
  };
  return (run: Element) => {
    const cell = above(run, 'tc');
    if (!cell) return false;
    const known = cells.get(cell) ?? cellHides(cell);
    cells.set(cell, known);
    return known;
  };
}
