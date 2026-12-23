import type JSZip from 'jszip';

const list = (names: string) => names.split(' ');

const paragraph = list('pStyle keepNext keepLines pageBreakBefore framePr widowControl numPr suppressLineNumbers pBdr shd tabs suppressAutoHyphens kinsoku wordWrap overflowPunct topLinePunct autoSpaceDE autoSpaceDN bidi adjustRightInd snapToGrid spacing ind contextualSpacing mirrorIndents suppressOverlap jc textDirection textAlignment textboxTightWrap outlineLvl divId cnfStyle rPr sectPr pPrChange');
const run = list('ins del moveFrom moveTo rStyle rFonts b bCs i iCs caps smallCaps strike dstrike outline shadow emboss imprint noProof snapToGrid vanish webHidden color spacing w kern position sz szCs highlight u effect bdr shd fitText vertAlign rtl cs em lang eastAsianLayout specVanish oMath rPrChange');
const level = list('start numFmt lvlRestart pStyle isLgl suff lvlText lvlPicBulletId legacy lvlJc pPr rPr');
const font = list('b i strike condense extend outline shadow u vertAlign sz color name family charset scheme');
const presentation = list('sldMasterIdLst notesMasterIdLst handoutMasterIdLst sldIdLst sldSz notesSz smartTags embeddedFontLst custShowLst photoAlbum custDataLst kinsoku defaultTextStyle modifyVerifier extLst');

type Orders = Record<string, readonly string[]>;

const WORD: Orders = { 'w:pPr': paragraph, 'w:rPr': run, 'w:lvl': level };
const SHEET: Orders = { font };
const SLIDES: Orders = { 'p:presentation': presentation };

const PARTS: readonly (readonly [RegExp, Orders])[] = [
  [/^word\/(?:document|styles|numbering|footnotes|endnotes|comments|header\d*|footer\d*|glossary\/(?:document|styles|numbering))\.xml$/, WORD],
  [/^xl\/styles\.xml$/, SHEET],
  [/^ppt\/presentation\.xml$/, SLIDES],
];

interface Child { name: string; start: number; end: number }
interface Open { name: string; start: number; inner: number; order?: readonly string[]; children: Child[] }

const TOKEN = /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|<(\/?)([\w:.-]+)((?:"[^"]*"|'[^']*'|[^"'>])*)>/g;

function arranged(xml: string, open: Open, end: number): string | null {
  const prefix = open.name.includes(':') ? `${open.name.split(':')[0]}:` : '';
  const ranks = open.children.map((child) => (child.name.startsWith(prefix) ? open.order!.indexOf(child.name.slice(prefix.length)) : -1));
  if (ranks.includes(-1)) return null;
  const last = new Map(open.children.map((child, index) => [child.name, index]));
  const kept = open.children.map((_, index) => index).filter((index) => last.get(open.children[index].name) === index);
  if (kept.length === ranks.length && ranks.every((rank, index) => !index || ranks[index - 1] <= rank)) return null;
  let cursor = open.inner;
  for (const child of open.children) {
    if (xml.slice(cursor, child.start).trim()) return null;
    cursor = child.end;
  }
  if (xml.slice(cursor, end).trim()) return null;
  return kept.sort((a, b) => ranks[a] - ranks[b] || a - b).map((index) => xml.slice(open.children[index].start, open.children[index].end)).join('');
}

function orderOnce(xml: string, orders: Orders): string {
  const stack: Open[] = [];
  const output: string[] = [];
  let copied = 0;
  for (const token of xml.matchAll(TOKEN)) {
    const [text, closing, name, attributes] = token;
    if (!name) continue;
    const start = token.index;
    const end = start + text.length;
    if (closing) {
      const open = stack.pop();
      if (open?.name !== name) return xml;
      if (open.order && open.inner >= copied) {
        const next = arranged(xml, open, start);
        if (next !== null) {
          output.push(xml.slice(copied, open.inner), next);
          copied = start;
        }
      }
      stack.at(-1)?.children.push({ name, start: open.start, end });
    } else if (attributes.endsWith('/')) {
      stack.at(-1)?.children.push({ name, start, end });
    } else {
      stack.push({ name, start, inner: end, order: Object.hasOwn(orders, name) ? orders[name] : undefined, children: [] });
    }
  }
  if (stack.length || !output.length) return xml;
  return output.join('') + xml.slice(copied);
}

function orderAll(xml: string, orders: Orders): string {
  let current = xml;
  for (let round = 0; round < 8; round++) {
    const next = orderOnce(current, orders);
    if (next === current) return current;
    current = next;
  }
  return current;
}

export function orderPart(path: string, xml: string): string {
  const orders = PARTS.find(([pattern]) => pattern.test(path))?.[1];
  if (!orders) return xml;
  const ordered = orderAll(xml, orders);
  return orders === WORD ? ordered.replace(/<w:shd\b(?![^>]*\sw:val=)/g, '<w:shd w:val="clear"') : ordered;
}

export async function orderPackage(zip: JSZip): Promise<boolean> {
  let changed = false;
  for (const entry of Object.values(zip.files)) {
    if (entry.dir || !PARTS.some(([pattern]) => pattern.test(entry.name))) continue;
    const xml = await entry.async('string');
    const ordered = orderPart(entry.name, xml);
    if (ordered === xml) continue;
    zip.file(entry.name, ordered);
    changed = true;
  }
  return changed;
}

export async function orderOfficeFile(blob: Blob): Promise<Blob> {
  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(await blob.arrayBuffer());
  return await orderPackage(zip) ? zip.generateAsync({ type: 'blob', mimeType: blob.type, compression: 'DEFLATE' }) : blob;
}
