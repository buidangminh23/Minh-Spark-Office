import JSZip from 'jszip';
import { PartCopier, mergeContentTypes, mergeNamespaces, readRelationships, relationshipsXml, relsPathOf, splitRoot, type Relationship } from './xlsxPreserve';
import { contentSignature } from './sourceFiles';
import { hostShapes, isShapeBox, stampable, withHostedShapes, type BlockNode } from './docShapeBlocks';
import { drawingReference, dropUnusedObjects, partPath, withDrawingReference } from './docxObjects';
import { joinList, labelNumbers, levelLabel, linkedAbstract, listStyleOf, NumberCounters, shownStyle, usesPath, type NumberInstance, type NumberLevel, type NumberLevels, type NumberStep, type OpenList } from './docxNumbering';
import { listStart } from './listFrames';
import { symbolFromXml } from './wordSymbols';

const DOCUMENT = 'word/document.xml';
const STYLES = 'word/styles.xml';
const NUMBERING = 'word/numbering.xml';
const RELATIONSHIP = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NUMBERING_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml';
const OBJECT_REFERENCE = /<(?:c:chart|dgm:relIds)\b[^>]*>/g;
const WEAK_JUMP = 3;
const MAX_SKIPPED = 6;

export type DocNode = { type?: string; text?: string; content?: DocNode[]; attrs?: Record<string, unknown> };
export type DocGroup = { from: number; count: number; nodes: number };
export type DocBlocks = { nodes: string[]; groups: DocGroup[] };
type Child = { name: string; xml: string };

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (value: string) => value.replace(/&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);/g, (whole, name: string) => {
  if (name[0] !== '#') return ENTITIES[name] ?? whole;
  return String.fromCodePoint(name[1] === 'x' ? parseInt(name.slice(2), 16) : Number(name.slice(1)));
});
const normalize = (value: string) => value.normalize('NFC').replace(/\u2011/g, '-').replace(/[\s​­﻿]/g, '');

const FLOATING_TEXT = /<w:r(?:\s[^>]*)?>\s*<w:rPr>(?:(?!<\/w:rPr>)[\s\S])*<w:vanish(?:\s+w:val="(?:1|true|on)")?\s*\/>(?:(?!<\/w:rPr>)[\s\S])*<\/w:rPr>[\s\S]*?<\/w:r>|<w:moveFrom\b(?:[^>]*[^/>])?>[\s\S]*?<\/w:moveFrom>|<w:txbxContent\b[\s\S]*?<\/w:txbxContent>|<mc:Fallback\b[\s\S]*?<\/mc:Fallback>|<w:rt>[\s\S]*?<\/w:rt>/g;
const TEXT_TOKEN = /<w:(t|delText)(?:\s[^>]*)?>([^<]*)<\/w:\1>|<w:noBreakHyphen\b|(<w:sym\b[^>]*>)|<w:fldChar\b[^>]*\bw:fldCharType="(\w+)"|(<\/w:p>)/g;

export function xmlText(xml: string) {
  let gathered = '';
  let fields: number[] = [];
  for (const [whole, , written, symbol, field, ended] of xml.replace(FLOATING_TEXT, '').matchAll(TEXT_TOKEN)) {
    if (ended) fields = [];
    else if (field === 'begin') fields.push(gathered.length);
    else if (field === 'separate') gathered = gathered.slice(0, fields.at(-1));
    else if (field === 'end') fields.pop();
    else if (symbol) gathered += symbolFromXml(symbol);
    else gathered += whole.startsWith('<w:noBreakHyphen') ? '-' : decode(written ?? '');
  }
  return normalize(gathered);
}

export function nodeText(node: DocNode): string {
  if (typeof node.text === 'string') return node.text;
  if (node.type === 'mergeField') return `«${String(node.attrs?.name ?? '')}»`;
  return (node.content ?? []).map(nodeText).join('');
}

const hasPicture = (node: DocNode): boolean => /image|figure|drawing|chart|shape/i.test(node.type ?? '') || (node.content ?? []).some(hasPicture);
const hasDrawing = (xml: string) => /<w:(drawing|pict|object)\b/.test(xml);

function takeEmpty(children: Child[], texts: string[], start: number, wantsDrawing: boolean) {
  for (let index = start; index < children.length && !texts[index]; index += 1) {
    if (hasDrawing(children[index].xml) === wantsDrawing) return index - start + 1;
  }
  return 0;
}

function takeText(texts: string[], start: number, target: string) {
  let gathered = '';
  for (let index = start; index < texts.length; index += 1) {
    gathered += texts[index];
    if (gathered === target) return { count: index - start + 1, nodes: 1 };
    if (!target.startsWith(gathered)) return gathered.startsWith(target) && index === start + leadingEmpty(texts, start) ? { count: index - start + 1, nodes: 0 } : null;
  }
  return null;
}

const leadingEmpty = (texts: string[], start: number) => {
  let count = 0;
  while (start + count < texts.length && !texts[start + count]) count += 1;
  return count;
};

function spanNodes(nodeTexts: string[], start: number, target: string) {
  let gathered = '';
  for (let index = start; index < nodeTexts.length; index += 1) {
    gathered += nodeTexts[index];
    if (gathered === target) return index - start + 1;
    if (!target.startsWith(gathered)) return 0;
  }
  return 0;
}

const withoutBoxes = (node: DocNode): DocNode => (node.content ? { ...node, content: node.content.filter((item) => item.type !== 'textBox').map(withoutBoxes) } : node);

const hosted = (nodes: DocNode[]) => hostShapes(nodes as BlockNode[]).map((block) => ({ ...block, node: block.node as DocNode }));

const withoutShapes = (node: DocNode): DocNode => {
  if (!node.content) return node;
  const content = node.content.filter((item) => !isShapeBox(item as BlockNode)).map(withoutShapes);
  const bare = { ...node, content };
  return content.length < node.content.length && !normalize(nodeText(bare)) ? { type: 'image' } : bare;
};

const labelledSignature = (node: DocNode) => contentSignature(stampable(node));

const withoutLabels = (node: DocNode): DocNode => {
  const attrs = node.type === 'heading' && (node.attrs?.numberLabel || node.attrs?.numberSlot) ? { ...node.attrs, ...(node.attrs.numberLabel ? { numberLabel: true } : {}), numberSlot: null } : node.attrs;
  const content = node.content?.map(withoutLabels);
  return attrs === node.attrs && !content?.some((item, index) => item !== node.content![index]) ? node : { ...node, attrs, ...(content ? { content } : {}) };
};

const signatureOf = (node: DocNode) => labelledSignature(withoutLabels(node));

function signaturesOf(nodes: DocNode[], stamped: string[]): string[] {
  const known = new Set(stamped);
  return nodes.map((node) => [signatureOf(node), labelledSignature(node)].find((signature) => known.has(signature)) ?? signatureOf(node));
}

export function alignSourceBlocks(source: DocNode[], children: Child[]): DocGroup[] | null {
  const blocks = hosted(source);
  const groups = alignHosted(blocks.map((block) => withoutShapes(block.node)), children);
  let index = 0;
  for (const group of groups ?? []) {
    const own = blocks.slice(index, index + group.nodes);
    index += group.nodes;
    group.nodes = own.reduce((sum, block) => sum + block.count, 0);
  }
  return groups;
}

function alignHosted(nodes: DocNode[], children: Child[]): DocGroup[] | null {
  const plain = nodes.flatMap((node, index) => {
    if (node.type === 'textBox') return [];
    const bare = withoutBoxes(node);
    return nodes[index + 1]?.type === 'textBox' && !normalize(nodeText(bare)) ? [{ type: 'image' }] : [bare];
  });
  const groups = alignBlocks(plain, children);
  if (!groups) return null;
  let index = 0;
  for (const group of groups) {
    for (let left = group.nodes; left > 0; index += 1) {
      if (nodes[index].type === 'textBox') group.nodes += 1;
      else left -= 1;
    }
    const first = index;
    while (nodes[index]?.type === 'textBox') index += 1;
    group.nodes += index - first;
    const boxed = nodes.slice(index - group.nodes, index).some((node) => node.type === 'textBox');
    if (boxed && !children.slice(group.from, group.from + group.count).some((child) => child.xml.includes('<w:txbxContent'))) return null;
  }
  return index === nodes.length ? groups : null;
}

export function alignBlocks(nodes: DocNode[], children: Child[]): DocGroup[] | null {
  const texts = children.map((child) => xmlText(child.xml));
  const nodeTexts = nodes.map((node) => normalize(nodeText(node)));
  const groups: DocGroup[] = [];
  let position = 0;
  for (let index = 0; index < nodes.length;) {
    if (!nodeTexts[index]) {
      const count = takeEmpty(children, texts, position, hasPicture(nodes[index]));
      groups.push({ from: position, count, nodes: 1 });
      position += count;
      index += 1;
      continue;
    }
    let skipped = 0;
    let taken = takeText(texts, position, nodeTexts[index]);
    while (!taken && skipped < MAX_SKIPPED && position + skipped + 1 < texts.length) {
      skipped += 1;
      taken = takeText(texts, position + skipped, nodeTexts[index]);
    }
    if (!taken) return null;
    const span = taken.nodes || spanNodes(nodeTexts, index, texts.slice(position + skipped, position + skipped + taken.count).join(''));
    if (!span) return null;
    groups.push({ from: position, count: taken.count + skipped, nodes: span });
    position += taken.count + skipped;
    index += span;
  }
  if (groups.length && position < children.length) groups[groups.length - 1].count += children.length - position;
  return groups;
}

const text = (zip: JSZip, path: string) => zip.file(path)?.async('string');
const located = (zip: JSZip, owner: string, target: string) => partPath(owner, target, (path) => Boolean(zip.file(path)));

function bodyOf(documentXml: string) {
  const body = splitRoot(documentXml, 'w:body');
  if (!body) throw new Error('Document body could not be read');
  const last = body.children[body.children.length - 1];
  const section = last?.name === 'w:sectPr' ? last.xml : '';
  return { body, children: section ? body.children.slice(0, -1) : body.children, section };
}

export async function stampDocBlocks(original: Uint8Array, nodes: DocNode[]): Promise<DocBlocks | undefined> {
  const documentXml = await text(await JSZip.loadAsync(original), DOCUMENT);
  if (!documentXml) return undefined;
  const groups = alignSourceBlocks(nodes, bodyOf(documentXml).children);
  return groups ? { nodes: nodes.map(signatureOf), groups } : undefined;
}

export function matchNodes(stamped: string[], current: string[], weak: boolean[]): number[] {
  const positions = new Map<string, number[]>();
  stamped.forEach((signature, index) => positions.set(signature, [...(positions.get(signature) ?? []), index]));
  let pointer = 0;
  return current.map((signature, index) => {
    const found = (positions.get(signature) ?? []).find((candidate) => candidate >= pointer);
    if (found === undefined || (weak[index] && found - pointer > WEAK_JUMP)) return -1;
    pointer = found + 1;
    return found;
  });
}

type Piece = { group: DocGroup } | { node: number };

function planBlocks(blocks: DocBlocks, matches: number[]): Piece[] {
  const owner: number[] = [];
  blocks.groups.forEach((group, index) => {
    for (let step = 0; step < group.nodes; step += 1) owner.push(index);
  });
  const starts = blocks.groups.reduce<number[]>((list, _group, index) => [...list, index ? list[index - 1] + blocks.groups[index - 1].nodes : 0], []);
  const pieces: Piece[] = [];
  for (let index = 0; index < matches.length;) {
    const group = matches[index] < 0 ? -1 : owner[matches[index]];
    const size = group < 0 ? 0 : blocks.groups[group].nodes;
    const whole = group >= 0 && matches[index] === starts[group] && Array.from({ length: size }, (_, step) => matches[index + step] === starts[group] + step).every(Boolean);
    if (!whole) {
      pieces.push({ node: index });
      index += 1;
      continue;
    }
    pieces.push({ group: blocks.groups[group] });
    index += size;
  }
  return pieces;
}

type HeadingNumber = { numId: string; level: string };
type SourceHeading = { rank: number; number?: HeadingNumber; direct: boolean; group: number; used: boolean };
type Gap = { after: number; before: number };

const PARAGRAPH_PROPERTIES = /<w:pPr>(?:(?!<\/w:pPr>)[\s\S])*<\/w:pPr>/g;
const NUMBER_PROPERTIES = /<w:numPr>[\s\S]*?<\/w:numPr>/;
const LEADING_PROPERTIES = /^<w:pPr>(?:<w:(?:pStyle|keepNext|keepLines|pageBreakBefore|widowControl)\b[^>]*\/>)*/;
const numberOf = (xml: string): HeadingNumber | undefined => {
  const own = NUMBER_PROPERTIES.exec(xml)?.[0] ?? '';
  const numId = /<w:numId\b[^>]*w:val="(\d+)"/.exec(own)?.[1];
  return numId === undefined ? undefined : { numId, level: /<w:ilvl\b[^>]*w:val="(\d+)"/.exec(own)?.[1] ?? '0' };
};
const headingLabels = (node: DocNode, listed = false): string[] => (node.type === 'heading' && !listed && node.attrs?.numberLabel ? [String(node.attrs.numberLabel)] : (node.content ?? []).flatMap((item, index) => headingLabels(item, node.type === 'listItem' && !index)));
const escapeXml = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const styleDefinition = (styles: string, id: string) => new RegExp(`<w:style\\b[^>]*w:styleId="${escapeRegExp(id)}"[\\s\\S]*?</w:style>`).exec(styles)?.[0];
const styleKey = (definition: string) => `${/^<w:style\b[^>]*\bw:type="([^"]*)"/.exec(definition)?.[1] ?? 'paragraph'}:${(/<w:name\b[^>]*w:val="([^"]*)"/.exec(definition)?.[1] ?? '').toLowerCase()}`;

type ScannedParagraph = { from: number; to: number; properties: string; number?: HeadingNumber; heading: boolean; text: string };
type SourceItem = ScannedParagraph & { shown: string; order: number; step?: NumberStep };
type ListItem = { heading: boolean; root: number; level: number; shown: string; value?: number; path: (number | undefined)[]; text: string; numId?: string; source?: SourceItem; model?: SourceItem };
type ListScope = { root: number; chain: { ordered: boolean; style: string }[]; path: (number | undefined)[] };
type Segment = { xml: string; origin: number; child?: number; labels?: string[] };

const MAX_LEVEL = 8;
const PARAGRAPH = /<w:p(?:\s(?:[^>]*[^>/])?)?(?:\/>|>(?:\s*(<w:pPr>[\s\S]*?<\/w:pPr>))?)/g;
const SET_ASIDE = /<w:pPrChange\b[\s\S]*?<\/w:pPrChange>|<w:txbxContent\b[\s\S]*?<\/w:txbxContent>|<mc:Fallback\b[\s\S]*?<\/mc:Fallback>/g;
const ITEM_MARK = /\s?\u0002(\d+)\u0002/;
const markValue = (xml: string, tag: string) => new RegExp(`<w:${tag}\\b[^>]*?w:val="([^"]*)"`).exec(xml)?.[1];
const parentsIn = (text: string, level: number) => [...new Set([...text.matchAll(/%(\d)/g)].map((match) => Number(match[1]) - 1))].filter((at) => at < level);
const withStart = (level: string, start: number) => level.replace(/<w:start\b[^>]*\/>/, '').replace(/^<w:lvl\b[^>]*>/, (open) => `${open}<w:start w:val="${start}"/>`);

function readLevels(xml: string): NumberLevels {
  const levels: NumberLevels = new Map();
  for (const [whole, at] of xml.matchAll(/<w:lvl\b[^>]*w:ilvl="(\d+)"[^>]*>[\s\S]*?<\/w:lvl>/g)) {
    const restart = markValue(whole, 'lvlRestart');
    const level: NumberLevel = { format: markValue(whole, 'numFmt') ?? 'decimal', text: decode(markValue(whole, 'lvlText') ?? ''), start: Number(markValue(whole, 'start') ?? 1), font: /<w:rFonts\b[^>]*w:ascii="([^"]*)"/.exec(whole)?.[1], legal: /<w:isLgl\b(?![^>]*w:val="(?:0|false|off)")/.test(whole), ...(restart !== undefined && { restart: Number(restart) }) };
    levels.set(Number(at), level);
  }
  return levels;
}

function listItems(nodes: DocNode[], scope: ListScope, items: ListItem[]): void {
  for (const node of nodes) {
    if (isShapeBox(node as BlockNode)) continue;
    if (node.type === 'heading' && node.attrs?.numberLabel) items.push({ heading: true, root: scope.root, level: 0, shown: '', path: [], text: '' });
    if (!/^(?:ordered|bullet|task)List$/.test(node.type ?? '')) {
      listItems(node.content ?? [], scope, items);
      continue;
    }
    const ordered = node.type === 'orderedList';
    const root = scope.chain.length ? scope.root : items.length;
    const chain = [...scope.chain, { ordered, style: node.type === 'taskList' ? '' : String(node.attrs?.listStyle ?? '') }];
    const start = listStart(node);
    (node.content ?? []).forEach((item, index) => {
      const value = ordered ? start + index : undefined;
      const path = [...scope.path, value];
      const [first, ...rest] = withHostedShapes((item.content ?? []) as BlockNode[]) as DocNode[];
      const led = node.type === 'taskList' || first?.type === 'paragraph' || first?.type === 'heading';
      if (led && node.type !== 'taskList') items.push({ heading: false, root, level: Math.min(MAX_LEVEL, chain.length - 1), shown: shownStyle(chain), value, path, text: normalize(nodeText(withoutShapes(first))) });
      listItems(led ? rest : first ? [first, ...rest] : [], { root, chain, path }, items);
    });
  }
}

function pairItems(items: { text: string; level: number; source?: SourceItem }[], sources: SourceItem[]): void {
  const anchors: [number, number][] = [];
  let pointer = 0;
  items.forEach((item, index) => {
    const found = item.text ? sources.findIndex((source, at) => at >= pointer && source.text === item.text && Number(source.number!.level) === item.level) : -1;
    if (found < 0) return;
    anchors.push([index, found]);
    pointer = found + 1;
  });
  let [item, source] = [0, 0];
  for (const [nextItem, nextSource] of [...anchors, [items.length, sources.length]]) {
    for (; item < nextItem && source < nextSource; item += 1) {
      const found = sources.slice(source, nextSource).findIndex((candidate) => Number(candidate.number!.level) === items[item].level);
      if (found < 0) continue;
      items[item].source = sources[source + found];
      source += found + 1;
    }
    if (nextItem < items.length) items[nextItem].source = sources[nextSource];
    [item, source] = [nextItem + 1, nextSource + 1];
  }
}

type NoteKind = 'footnote' | 'endnote' | 'comment';
type NoteStory = { source: string; fresh: string; used: Set<string> };

const NOTE_KINDS: NoteKind[] = ['footnote', 'endnote', 'comment'];
const notePath = (kind: NoteKind) => `word/${kind}s.xml`;
const noteReferences = (xml: string, kind: NoteKind) => [...xml.matchAll(new RegExp(`<w:${kind}Reference\\b[^>]*\\bw:id="(-?\\d+)"`, 'g'))].map((match) => match[1]);
const noteElements = (xml: string, kind: NoteKind) => [...xml.matchAll(new RegExp(`<w:${kind}\\b(?![^>]*\\bw:type=)[^>]*\\bw:id="(-?\\d+)"[^>]*>[\\s\\S]*?</w:${kind}>`, 'g'))].map((match) => ({ id: match[1], xml: match[0] }));

class Transplant {
  private readonly relIds = new Map<string, string>();
  private readonly numIds = new Map<string, string>();
  private readonly abstractIds = new Map<string, string>();
  private readonly headings: SourceHeading[] = [];
  private readonly source: JSZip;
  private readonly fresh: JSZip;
  readonly copier: PartCopier;
  private relationships: Relationship[] = [];
  private freshRelationships = new Map<string, Relationship>();
  private styles = '';
  private readonly styleInfo = new Map<string, { heading: boolean; number?: HeadingNumber }>();
  private readonly instances = new Map<string, NumberInstance>();
  private linked?: Map<string, { style?: string; target?: string }>;
  private readonly items: ListItem[] = [];
  private readonly sourceItems: SourceItem[][] = [];
  private freshStyles = '';
  private readonly ownStyles = new Map<string, string>();
  private numbering: string | undefined;
  private freshNumbering = '';
  private readonly notes = new Map<NoteKind, NoteStory>();
  private readonly newStories = new Set<NoteKind>();
  private readonly noteIds = new Map<string, string>();

  constructor(source: JSZip, fresh: JSZip, copier: PartCopier) {
    this.source = source;
    this.fresh = fresh;
    this.copier = copier;
  }

  async load() {
    this.relationships = readRelationships(await text(this.source, relsPathOf(DOCUMENT)));
    this.freshRelationships = new Map(readRelationships(await text(this.fresh, relsPathOf(DOCUMENT))).map((item) => [item.id, item]));
    this.styles = (await text(this.source, STYLES)) ?? '';
    this.freshStyles = (await text(this.fresh, STYLES)) ?? '';
    this.numbering = await text(this.source, NUMBERING);
    this.freshNumbering = (await text(this.fresh, NUMBERING)) ?? '';
    for (const kind of NOTE_KINDS) {
      const [source, fresh] = [await text(this.source, notePath(kind)), await text(this.fresh, notePath(kind))];
      if (source && fresh) this.notes.set(kind, { source, fresh, used: new Set() });
      else if (fresh) this.newStories.add(kind);
    }
  }

  reserveNotes(xml: string) {
    for (const [kind, story] of this.notes) noteReferences(xml, kind).forEach((id) => story.used.add(id));
  }

  private async adoptStories(xml: string) {
    for (const kind of [...this.newStories]) {
      if (!noteReferences(xml, kind).length) continue;
      this.newStories.delete(kind);
      const parts = [`/${kind}s`, ...(kind === 'comment' ? ['/commentsExtended', '/commentsIds'] : [])];
      for (const item of this.freshRelationships.values()) if (parts.some((part) => item.type.endsWith(part)) && !this.source.file(located(this.source, DOCUMENT, item.target))) await this.relationship(item.id);
      const story = (await text(this.source, notePath(kind))) ?? '';
      if (story) this.source.file(notePath(kind), this.restyled(story));
    }
  }

  private note(kind: NoteKind, id: string) {
    const known = this.noteIds.get(`${kind}:${id}`);
    if (known) return known;
    const moved = this.movedNote(kind, id);
    this.noteIds.set(`${kind}:${id}`, moved);
    return moved;
  }

  private movedNote(kind: NoteKind, id: string) {
    const story = this.notes.get(kind);
    const built = story && noteElements(story.fresh, kind).find((item) => item.id === id);
    if (!story || !built || /\br:(?:id|embed|link|pict)=|<w:numId\b/.test(built.xml)) throw new Error('Edited block uses notes that cannot be moved');
    const existing = noteElements(story.source, kind);
    const same = existing.find((item) => !story.used.has(item.id) && normalize(xmlText(item.xml)) === normalize(xmlText(built.xml)));
    if (same) {
      story.used.add(same.id);
      return same.id;
    }
    const next = String(existing.reduce((highest, item) => Math.max(highest, Number(item.id)), 0) + 1);
    const moved = this.restyled(built.xml).replace(/\bw:id="-?\d+"/, `w:id="${next}"`);
    const [root, freshRoot] = [new RegExp(`<w:${kind}s\\b[^>]*>`).exec(story.source)![0], new RegExp(`<w:${kind}s\\b[^>]*>`).exec(story.fresh)![0]];
    story.source = story.source.replace(root, () => mergeNamespaces(root, freshRoot)).replace(`</w:${kind}s>`, () => `${moved}</w:${kind}s>`);
    story.used.add(next);
    this.source.file(notePath(kind), story.source);
    return next;
  }

  private nextRelId() {
    const used = new Set(this.relationships.map((item) => item.id));
    let number = this.relationships.length + 1;
    while (used.has(`rId${number}`)) number += 1;
    return `rId${number}`;
  }

  private readonly objects = new Set<string>();

  reserveObjects(xml: string) {
    for (const [, id] of xml.matchAll(/\br:(?:id|dm|lo|qs|cs)="([^"]+)"/g)) this.objects.add(id);
  }

  private async sameObject(id: string): Promise<string | undefined> {
    const item = this.freshRelationships.get(id);
    for (const own of this.relationships) {
      if (!item || own.external || own.type !== item.type || this.objects.has(own.id)) continue;
      if (await this.sameParts(located(this.source, DOCUMENT, own.target), located(this.fresh, DOCUMENT, item.target))) return own.id;
    }
    return undefined;
  }

  private async objectRelationship(id: string): Promise<string> {
    const own = (await this.sameObject(id)) ?? (await this.relationship(id));
    this.objects.add(own);
    return own;
  }

  private async diagramData(id: string): Promise<string> {
    const read = async (zip: JSZip, item: Relationship | undefined) => (item && (await text(zip, located(zip, DOCUMENT, item.target)))) ?? '';
    const item = this.freshRelationships.get(id);
    const data = await read(this.fresh, item);
    const drawing = drawingReference(data);
    if (!item || !drawing || !this.freshRelationships.has(drawing)) return this.objectRelationship(id);
    for (const own of this.relationships) {
      if (own.external || own.type !== item.type || this.objects.has(own.id)) continue;
      const known = await read(this.source, own);
      const shown = this.relationships.find((other) => other.id === drawingReference(known));
      if (!shown || withDrawingReference(known, '') !== withDrawingReference(data, '')) continue;
      if (!(await this.sameParts(located(this.source, DOCUMENT, shown.target), located(this.fresh, DOCUMENT, this.freshRelationships.get(drawing)!.target)))) continue;
      this.objects.add(own.id);
      return own.id;
    }
    const [moved, shown] = [await this.relationship(id), await this.relationship(drawing)];
    const path = located(this.source, DOCUMENT, this.relationships.find((other) => other.id === moved)!.target);
    this.source.file(path, withDrawingReference(data, shown));
    this.objects.add(moved);
    return moved;
  }

  private async adaptObjects(xml: string): Promise<string> {
    let result = xml;
    for (const [tag] of xml.matchAll(OBJECT_REFERENCE)) {
      let moved = tag;
      for (const [whole, name, id] of tag.matchAll(/\br:(id|dm|lo|qs|cs)="([^"]+)"/g)) moved = moved.replace(whole, `r:${name}="\u0000${name === 'dm' ? await this.diagramData(id) : await this.objectRelationship(id)}"`);
      result = result.replace(tag, () => moved);
    }
    return result;
  }

  private async sameParts(own: string, other: string, seen = new Set<string>()): Promise<boolean> {
    if (seen.has(own)) return true;
    seen.add(own);
    const [left, right] = await Promise.all([this.source.file(own)?.async('base64'), this.fresh.file(other)?.async('base64')]);
    if (left === undefined || left !== right) return false;
    const [mine, theirs] = await Promise.all([text(this.source, relsPathOf(own)), text(this.fresh, relsPathOf(other))]);
    const links = readRelationships(theirs);
    const all = readRelationships(mine);
    if (links.length !== all.length) return false;
    for (const item of all) {
      const match = links.find((link) => link.id === item.id && link.type === item.type && link.external === item.external);
      if (!match || (item.external ? match.target !== item.target : !(await this.sameParts(located(this.source, own, item.target), located(this.fresh, other, match.target), seen)))) return false;
    }
    return true;
  }

  private async relationship(id: string) {
    const known = this.relIds.get(id);
    if (known) return known;
    const item = this.freshRelationships.get(id);
    if (!item) return id;
    const [moved] = await this.copier.retarget(DOCUMENT, [item]);
    if (!moved) return id;
    const renamed = this.nextRelId();
    this.relationships.push({ ...moved, id: renamed });
    this.relIds.set(id, renamed);
    return renamed;
  }

  private ownStyle(id: string): string {
    const known = this.ownStyles.get(id);
    if (known) return known;
    const wanted = styleDefinition(this.styles, id) ? undefined : styleDefinition(this.freshStyles, id);
    const same = !wanted || styleKey(wanted).endsWith(':') ? undefined : [...this.styles.matchAll(/<w:style\b[^>]*>[\s\S]*?<\/w:style>/g)].find(([definition]) => styleKey(definition) === styleKey(wanted))?.[0];
    const own = /\bw:styleId="([^"]+)"/.exec(same ?? '')?.[1] ?? id;
    this.ownStyles.set(id, own);
    return own;
  }

  private restyled(xml: string): string {
    return xml.replace(/(<w:(?:pStyle|rStyle|tblStyle|basedOn|link|next) w:val=")([^"]+)(")/g, (_, before: string, id: string, after: string) => {
      this.style(id);
      return `${before}${this.ownStyle(id)}${after}`;
    });
  }

  private style(id: string) {
    if (!id || this.ownStyle(id) !== id || styleDefinition(this.styles, id)) return;
    const definition = styleDefinition(this.freshStyles, id);
    if (!definition) return;
    const placed = definition.replace(/^<w:style\b[^>]*>/, (open) => {
      const type = /\bw:type="([^"]*)"/.exec(open)?.[1];
      const settled = [...this.styles.matchAll(/<w:style\b[^>]*\bw:default="(?:1|true|on)"[^>]*>/g)].some(([tag]) => /\bw:type="([^"]*)"/.exec(tag)?.[1] === type);
      return settled ? open.replace(/\sw:default="[^"]*"/, '') : open;
    });
    this.styles = this.styles.replace('</w:styles>', () => `${placed}</w:styles>`);
    this.styleInfo.clear();
    const linked = this.restyled(placed);
    if (linked !== placed) this.styles = this.styles.replace(placed, () => linked);
  }

  private styleChain(id: string | undefined): string[] {
    const chain: string[] = [];
    const seen = new Set<string>();
    for (let next = id && this.ownStyle(id); next && !seen.has(next);) {
      seen.add(next);
      const definition = styleDefinition(this.styles, next);
      if (!definition) break;
      chain.push(definition);
      next = /<w:basedOn w:val="([^"]+)"/.exec(definition)?.[1];
    }
    return chain;
  }

  private styleNumber(id: string | undefined) {
    for (const definition of this.styleChain(id)) {
      const number = numberOf(definition);
      if (number) return number;
    }
    return undefined;
  }

  readHeadings(xml: string, group: number) {
    for (const [properties] of xml.replace(/<w:pPrChange\b[\s\S]*?<\/w:pPrChange>/g, '').matchAll(PARAGRAPH_PROPERTIES)) {
      const style = /<w:pStyle w:val="([^"]+)"/.exec(properties)?.[1];
      const named = this.styleChain(style).map((definition) => /<w:name w:val="heading (\d)"/i.exec(definition)?.[1]).find(Boolean) ?? /^Heading(\d)$/.exec(style ?? '')?.[1];
      const outline = /<w:outlineLvl w:val="(\d)"/.exec(properties)?.[1];
      const rank = named ? Number(named) : outline ? Number(outline) + 1 : 0;
      if (!rank) continue;
      const own = numberOf(properties);
      this.headings.push({ rank, number: own ?? this.styleNumber(style), direct: Boolean(own), group, used: false });
    }
  }

  private sourceHeading(rank: number, gap: Gap, numbered: boolean) {
    const same = this.headings.filter((heading) => heading.rank === rank && (!numbered || (heading.number && heading.number.numId !== '0')));
    const replaced = same.find((heading) => !heading.used && heading.group > gap.after && heading.group < gap.before);
    if (replaced) replaced.used = true;
    if (replaced || !numbered) return replaced;
    return same.filter((heading) => heading.group <= gap.after).at(-1) ?? same[0];
  }

  private headingNumbers(xml: string, labels: string[], gap: Gap) {
    const numbers: string[] = [];
    let labelled = 0;
    const marked = xml.replace(PARAGRAPH_PROPERTIES, (properties) => {
      const [, style, rank] = /<w:pStyle w:val="(Heading(\d))"/.exec(properties) ?? [];
      if (!style) return properties;
      this.style(style);
      const inherited = this.styleNumber(style);
      if (ITEM_MARK.test(properties)) return properties;
      const generated = NUMBER_PROPERTIES.test(properties);
      const source = this.sourceHeading(Number(rank), gap, generated);
      const bare = properties.replace(NUMBER_PROPERTIES, '');
      const label = generated ? labels[labelled++] : undefined;
      if (!generated && (!inherited || inherited.numId === '0' || !this.printsNumber(source?.number ?? inherited))) return properties;
      if (generated && !source && inherited && inherited.numId !== '0') return bare;
      const number = generated ? source?.number ?? (label === undefined ? undefined : this.fixedNumber(label)) : { numId: '0', level: '0' };
      if (!number || (number.numId === inherited?.numId && number.level === inherited.level)) return bare;
      numbers.push(`<w:numPr><w:ilvl w:val="${number.level}"/><w:numId w:val="${number.numId}"/></w:numPr>`);
      return bare.replace(LEADING_PROPERTIES, (lead) => `${lead}\u0001${numbers.length - 1}\u0001`);
    });
    return { marked, restore: (result: string) => result.replace(/\u0001(\d+)\u0001/g, (_, index: string) => numbers[Number(index)]) };
  }

  private printsNumber({ numId, level }: HeadingNumber) {
    const own = numId === '0' ? undefined : this.instance(numId).levels.get(Number(level));
    return numId === '0' || Boolean(own && own.format !== 'bullet' && own.text.trim());
  }

  private fixedNumber(label: string): HeadingNumber {
    const known = this.numIds.get(`label:${label}`);
    if (known) return { numId: known, level: '0' };
    this.adoptNumbering();
    const numId = this.addNumbering(
      `<w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="singleLevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="none"/><w:suff w:val="space"/><w:lvlText w:val="${escapeXml(label)}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="0" w:firstLine="0"/></w:pPr></w:lvl></w:abstractNum>`,
      '<w:num w:numId="0"><w:abstractNumId w:val="0"/></w:num>',
    );
    this.numIds.set(`label:${label}`, numId);
    return { numId, level: '0' };
  }

  private addNumbering(abstract: string, instance: string, abstractKey?: string) {
    const numbering = this.numbering ?? '';
    const top = (pattern: RegExp) => [...numbering.matchAll(pattern)].reduce((highest, match) => Math.max(highest, Number(match[1])), 0) + 1;
    const nextNum = String(top(/w:numId="(\d+)"/g));
    const known = abstractKey === undefined ? undefined : this.abstractIds.get(abstractKey);
    const abstractId = known ?? String(top(/w:abstractNumId="(\d+)"/g));
    const movedAbstract = known ? '' : abstract.replace(/ w15:\w+="[^"]*"/g, '').replace(/w:abstractNumId="\d+"/, `w:abstractNumId="${abstractId}"`).replace(/<w:(nsid|tmpl)\b[^>]*\/>/g, '');
    const movedInstance = instance.replace(/w:numId="\d+"/, `w:numId="${nextNum}"`).replace(/<w:abstractNumId w:val="\d+"/, `<w:abstractNumId w:val="${abstractId}"`);
    const firstNum = numbering.search(/<w:num\b/);
    const at = firstNum < 0 ? numbering.indexOf('</w:numbering>') : firstNum;
    const tail = /<w:numIdMacAtCleanup\b|<\/w:numbering>/;
    this.numbering = `${numbering.slice(0, at)}${movedAbstract}${numbering.slice(at).replace(tail, (end) => `${movedInstance}${end}`)}`;
    if (abstractKey !== undefined) this.abstractIds.set(abstractKey, abstractId);
    return nextNum;
  }

  private number(id: string) {
    const known = this.numIds.get(id);
    if (known) return known;
    const instance = new RegExp(`<w:num\\b[^>]*w:numId="${id}"[\\s\\S]*?</w:num>`).exec(this.freshNumbering)?.[0];
    const abstractId = instance ? /<w:abstractNumId w:val="(\d+)"/.exec(instance)?.[1] : undefined;
    const abstract = abstractId ? new RegExp(`<w:abstractNum\\b[^>]*w:abstractNumId="${abstractId}"[\\s\\S]*?</w:abstractNum>`).exec(this.freshNumbering)?.[0] : undefined;
    if (!instance || !abstract || this.numbering === undefined) return id;
    const moved = this.addNumbering(abstract, instance, abstractId);
    this.numIds.set(id, moved);
    return moved;
  }

  private styled(id: string | undefined) {
    if (id === undefined) return { heading: false };
    const known = this.styleInfo.get(id);
    if (known) return known;
    const info = { heading: /<w:name w:val="heading \d/i.test(this.styleChain(id)[0] ?? ''), number: this.styleNumber(id) };
    this.styleInfo.set(id, info);
    return info;
  }

  private scan(xml: string): ScannedParagraph[] {
    const masked = xml.replace(SET_ASIDE, (hidden) => '\u0004'.repeat(hidden.length));
    const found = [...masked.matchAll(PARAGRAPH)];
    return found.map((match, index) => {
      const properties = match[1] ?? '';
      const style = this.styled(/<w:pStyle\b[^>]*w:val="([^"]+)"/.exec(properties)?.[1]);
      const level = /<w:ilvl\b[^>]*w:val="(\d+)"/.exec(NUMBER_PROPERTIES.exec(properties)?.[0] ?? '')?.[1];
      const number = numberOf(properties) ?? (style.number && level !== undefined ? { ...style.number, level } : style.number);
      const outline = /<w:outlineLvl w:val="(\d)"/.exec(properties)?.[1];
      const to = match.index + match[0].length;
      return { from: to - properties.length, to, properties, number: number?.numId === '0' ? undefined : number, heading: style.heading || (outline !== undefined && Number(outline) < 6), text: number ? xmlText(xml.slice(match.index, found[index + 1]?.index)) : '' };
    });
  }

  private readonly instance = (id: string): NumberInstance => {
    const known = this.instances.get(id);
    if (known) return known;
    const own = this.numberXml(id);
    const direct = own && markValue(own, 'abstractNumId');
    const abstractId = direct && linkedAbstract(direct, this.links());
    const levels = readLevels(abstractId ? this.abstractXml(abstractId) ?? '' : '');
    const starts = new Map<number, number>();
    for (const [whole, at] of (own ?? '').matchAll(/<w:lvlOverride\b[^>]*w:ilvl="(\d+)"[^>]*>[\s\S]*?<\/w:lvlOverride>/g)) {
      const start = markValue(whole, 'startOverride');
      if (start !== undefined) starts.set(Number(at), Number(start));
      readLevels(whole).forEach((level, index) => levels.set(index, level));
    }
    const read = { abstractId: abstractId ?? `num-${id}`, levels, starts };
    this.instances.set(id, read);
    return read;
  };

  private links() {
    this.linked ??= new Map([...(this.numbering ?? '').matchAll(/<w:abstractNum\b[^>]*w:abstractNumId="(\d+)"[^>]*>[\s\S]*?<\/w:abstractNum>/g)].map(([whole, id]) => [id, { style: markValue(whole, 'styleLink'), target: markValue(whole, 'numStyleLink') }]));
    return this.linked;
  }

  private numberXml = (id: string) => new RegExp(`<w:num\\s[^>]*w:numId="${id}"[^>]*>[\\s\\S]*?</w:num>`).exec(this.numbering ?? '')?.[0];
  private abstractXml = (id: string) => new RegExp(`<w:abstractNum\\b[^>]*w:abstractNumId="${id}"[^>]*>[\\s\\S]*?</w:abstractNum>`).exec(this.numbering ?? '')?.[0];

  readLists(children: Child[]) {
    const counters = new NumberCounters(this.instance);
    let open: OpenList[] = [];
    let order = 0;
    for (const child of children) {
      this.sourceItems.push(this.scan(child.xml).map((paragraph) => {
        order += 1;
        if (!paragraph.number) {
          open = [];
          return { ...paragraph, order, shown: '' };
        }
        const { numId } = paragraph.number;
        const level = Number(paragraph.number.level);
        const step = counters.next(numId, level, paragraph.heading);
        step.commit();
        open = paragraph.heading ? [] : joinList(open, { numId, level, numbers: Array.from({ length: level + 1 }, (_, at) => step.at(at).value) }, this.instance(numId).levels).open;
        return { ...paragraph, step, order, shown: open.length ? shownStyle(open) : '' };
      }));
    }
  }

  planLists(units: { node: DocNode; children: Child[] }[], removed: number[]) {
    const sources = removed.flatMap((index) => this.sourceItems[index]).filter((item) => item.number && !item.heading);
    const planned: ListItem[] = [];
    for (const { node, children } of units) {
      const items: ListItem[] = [];
      listItems([node], { root: 0, chain: [], path: [] }, items);
      const spots = children.flatMap((child) => this.scan(child.xml).filter(({ properties }) => NUMBER_PROPERTIES.test(properties)).map((paragraph) => ({ child, paragraph })));
      if (spots.length !== items.length || items.some((item, index) => !item.heading && item.level !== Number(spots[index].paragraph.number?.level))) continue;
      const offset = this.items.length;
      items.forEach((item) => { item.root += offset; });
      this.items.push(...items);
      planned.push(...items.filter((item) => !item.heading));
      for (let index = spots.length - 1; index >= 0; index -= 1) {
        const { child, paragraph } = spots[index];
        if (items[index].heading) continue;
        const marked = paragraph.properties.replace(/(<w:numId w:val="\d+")/, (tag) => `${tag} \u0002${offset + index}\u0002`);
        child.xml = child.xml.slice(0, paragraph.from) + marked + child.xml.slice(paragraph.to);
      }
    }
    pairItems(planned, sources);
    for (const item of planned) item.model = item.source ?? planned.find((other) => other.root === item.root && other.source && other.level >= item.level)?.source;
    this.chooseLists(planned, sources);
  }

  private chooseLists(items: ListItem[], sources: SourceItem[]) {
    const numIds = [...new Set(sources.map((source) => source.number!.numId))];
    const shows = (numId: string, { level, shown }: ListItem) => {
      const { levels } = this.instance(numId);
      return levels.has(level) && shownStyle(Array.from({ length: level + 1 }, (_, at) => listStyleOf(levels, at))) === shown;
    };
    const roots = new Map<number, ListItem[]>();
    for (const item of items) {
      const root = roots.get(item.root) ?? [];
      const near = root.filter((other) => other.numId).reverse();
      const fits = [...near.filter((other) => other.level === item.level), ...near].map((other) => other.numId!);
      item.numId = item.source?.shown === item.shown ? item.source.number!.numId : [...fits, ...numIds].find((numId) => shows(numId, item) || sources.some((source) => source.number!.numId === numId && Number(source.number!.level) === item.level && source.shown === item.shown));
      roots.set(item.root, [...root, item]);
    }
    for (const root of roots.values()) if (root.some((item) => usesPath(item.shown)) && root.some((item) => !item.numId)) root.forEach((item) => { item.numId = undefined; });
  }

  private placeItems = (xml: string) => xml.replace(/<w:numId w:val="\d+" \u0002(\d+)\u0002/g, (tag, index: string) => {
    const { numId } = this.items[Number(index)];
    return numId ? `<w:numId \u0002${index}\u0002 w:val="${numId}"` : tag;
  });

  private continuedNumber(id: string, level: number, start: number, parents: Map<number, number>) {
    const own = this.numberXml(id);
    const { abstractId } = this.instance(id);
    const abstract = this.abstractXml(abstractId);
    if (!own || !abstract) return undefined;
    const pinned = (xml: string) => (parents.size ? xml.replace(/<w:lvl\b[^>]*w:ilvl="(\d+)"[^>]*>[\s\S]*?<\/w:lvl>/g, (whole, at: string) => (parents.has(Number(at)) ? withStart(whole, parents.get(Number(at))!) : whole)) : xml);
    const levels = new Map([...own.matchAll(/<w:lvlOverride\b[^>]*w:ilvl="(\d+)"[^>]*>[\s\S]*?<\/w:lvlOverride>/g)].map((match) => [Number(match[1]), pinned(/<w:lvl\b[\s\S]*<\/w:lvl>/.exec(match[0])?.[0] ?? '')]));
    if (!levels.has(level)) levels.set(level, '');
    const overrides = [...levels].filter(([at, xml]) => xml || at === level).sort(([left], [right]) => left - right).map(([at, xml]) => `<w:lvlOverride w:ilvl="${at}">${at === level ? `<w:startOverride w:val="${start}"/>` : ''}${xml}</w:lvlOverride>`).join('');
    const instance = `<w:num w:numId="0"><w:abstractNumId w:val="0"/>${overrides}</w:num>`;
    if (parents.size) return this.addNumbering(pinned(abstract).replace(/<w:(?:styleLink|pStyle)\b[^>]*\/>/g, ''), instance);
    this.abstractIds.set(`source:${abstractId}`, abstractId);
    return this.addNumbering('', instance, `source:${abstractId}`);
  }

  private pairHeadings(segments: Segment[]) {
    const pairs = new Map<Segment, Map<number, SourceItem>>();
    for (let index = 0; index < segments.length; index += 1) {
      if (segments[index].child !== undefined) continue;
      const from = (segments[index - 1]?.child ?? -1) + 1;
      const found: { text: string; level: number; segment: Segment; at: number; source?: SourceItem }[] = [];
      for (; index < segments.length && segments[index].child === undefined; index += 1) {
        const segment = segments[index];
        this.scan(segment.xml).forEach(({ number, heading, text: written }, at) => {
          if (number && heading) found.push({ text: written, level: Number(number.level), segment, at });
        });
      }
      pairItems(found, this.sourceItems.slice(from, segments[index]?.child).flat().filter((item) => item.number && item.heading));
      for (const { segment, at, source } of found) if (source) pairs.set(segment, (pairs.get(segment) ?? new Map()).set(at, source));
    }
    return pairs;
  }

  private headingLabelsOf(segments: Segment[]) {
    const spots = new Map<string[], { segment: Segment; at: number }[]>();
    for (const segment of segments) {
      if (!segment.labels?.length) continue;
      const own = spots.get(segment.labels) ?? [];
      this.scan(segment.xml).forEach(({ number, heading, properties }, at) => {
        if (number && heading && !ITEM_MARK.test(properties) && this.printsNumber(number)) own.push({ segment, at });
      });
      spots.set(segment.labels, own);
    }
    const found = new Map<Segment, Map<number, string>>();
    for (const [labels, own] of spots) {
      if (own.length !== labels.length) continue;
      own.forEach(({ segment, at }, index) => found.set(segment, (found.get(segment) ?? new Map()).set(at, labels[index])));
    }
    return found;
  }

  continueLists(segments: Segment[]) {
    const counters = new NumberCounters(this.instance);
    const continued = new Map<string, string>();
    let last = '';
    const sourceItems = this.sourceItems.flat().filter((item) => item.number);
    const unchanged = new NumberCounters(this.instance);
    let passed = 0;
    const untouched = (numId: string, level: number, heading: boolean) => {
      const step = unchanged.next(numId, level, heading);
      step.commit();
      return step;
    };
    const catchUp = (order: number) => {
      for (; passed < sourceItems.length && sourceItems[passed].order < order; passed += 1) {
        const { number, heading } = sourceItems[passed];
        if (!heading) untouched(number!.numId, Number(number!.level), false);
      }
      const reached = sourceItems[passed]?.order === order;
      if (reached) passed += 1;
      return reached;
    };
    const place = (paragraph: ScannedParagraph, item: ListItem | undefined, source: NumberStep | undefined, plain: NumberStep): string | undefined => {
      const { numId, level: written } = paragraph.number!;
      const level = Number(written);
      const stepOf = (id: string) => counters.next(id, level, paragraph.heading);
      const accept = (id: string, step = stepOf(id)) => {
        step.commit();
        last = id;
        return id;
      };
      const own = this.instance(numId).levels.get(level);
      const value = item ? item.value : source?.value;
      if (!own || own.format === 'bullet' || value === undefined) return accept(numId);
      const past = item ? item.source?.step : source;
      const parents = item && !usesPath(item.shown) ? [] : parentsIn(own.text, level);
      const wantedAt = (at: number) => (!item || (plain.at(at).heading && item.path[at] === item.model?.step?.at(at).value) ? plain.at(at).value : item.path[at]);
      const misplaced = (step: NumberStep) => parents.some((at) => wantedAt(at) !== undefined && step.at(at).value !== wantedAt(at));
      const valid = (step: NumberStep) => !(step.implied && !past?.implied) && step.value === value && !misplaced(step);
      const moved = continued.get(numId) ?? numId;
      for (const id of new Set(last === moved ? [moved, numId] : [numId, moved])) {
        const step = stepOf(id);
        if (valid(step)) return accept(id, step);
      }
      const wanted = new Map(parents.flatMap((at): [number, number][] => (wantedAt(at) === undefined ? [] : [[at, wantedAt(at)!]])));
      let next = misplaced(stepOf(numId)) ? undefined : this.continuedNumber(numId, level, value, new Map());
      if (next === undefined || misplaced(stepOf(next))) next = this.continuedNumber(numId, level, value, wanted);
      if (next === undefined) return accept(numId);
      continued.set(numId, next);
      return accept(next);
    };
    const placeHeading = (paragraph: ScannedParagraph, label: string, kept: boolean): HeadingNumber => {
      const { numId, level: written } = paragraph.number!;
      const level = Number(written);
      const take = (id: string, at = level) => counters.next(id, at, true);
      const printed = (step: NumberStep, id: string, at = level) => levelLabel(this.instance(id).levels, at, new Map(Array.from({ length: at + 1 }, (_, index) => [index, step.at(index).value]))).trim();
      const accept = (id: string, at = level): HeadingNumber => {
        take(id, at).commit();
        last = id;
        return { numId: id, level: String(at) };
      };
      const fits = (id: string) => printed(take(id), id) === label;
      const moved = continued.get(numId) ?? numId;
      for (const id of last === moved ? [moved, numId] : [numId, moved]) if (fits(id)) return accept(id);
      const numbers = labelNumbers(label, level, this.instance(numId).levels);
      const parents = new Map([...numbers ?? []].filter(([at]) => at < level));
      for (const pinned of numbers ? [new Map<number, number>(), parents] : []) {
        const next = this.continuedNumber(numId, level, numbers!.get(level)!, pinned);
        if (next === undefined || !fits(next)) continue;
        continued.set(numId, next);
        return accept(next);
      }
      if (kept) return accept(numId);
      const { numId: fixed, level: at } = this.fixedNumber(label);
      return accept(fixed, Number(at));
    };
    const headings = this.pairHeadings(segments);
    const labels = this.headingLabelsOf(segments);
    for (const segment of segments) {
      const sources = segment.child === undefined ? [] : this.sourceItems[segment.child];
      const changes: { paragraph: ScannedParagraph; numId: string; level: string }[] = [];
      this.scan(segment.xml).forEach((paragraph, index) => {
        if (!paragraph.number) return;
        const mark = ITEM_MARK.exec(paragraph.properties)?.[1];
        const item = mark === undefined ? undefined : this.items[Number(mark)];
        const source = item?.source ?? sources[index] ?? headings.get(segment)?.get(index);
        const reached = source ? catchUp(source.order) : false;
        const { numId: listed, level } = source?.number ?? paragraph.number;
        const plain = unchanged.next(listed, Number(level), paragraph.heading);
        const step = paragraph.heading || reached ? untouched(listed, Number(level), paragraph.heading) : source?.step;
        const label = labels.get(segment)?.get(index);
        const placed = label === undefined ? { numId: place(paragraph, item, paragraph.heading ? step : source?.step, plain), level: paragraph.number.level } : placeHeading(paragraph, label, segment.child !== undefined);
        if (placed.numId && (placed.numId !== paragraph.number.numId || placed.level !== paragraph.number.level)) changes.push({ paragraph, numId: placed.numId, level: placed.level });
      });
      for (const { paragraph, numId, level } of changes.reverse()) {
        const properties = segment.xml.slice(paragraph.from, paragraph.to);
        const direct = numberOf(paragraph.properties);
        const moved = direct ? properties.replace(/(<w:numId\b[^>]*w:val=")\d+/, (_, before: string) => `${before}${numId}`).replace(/(<w:ilvl\b[^>]*w:val=")\d+/, (_, before: string) => `${before}${level}`) : properties.replace(LEADING_PROPERTIES, (lead) => `${lead}<w:numPr><w:ilvl w:val="${level}"/><w:numId w:val="${numId}"/></w:numPr>`);
        segment.xml = segment.xml.slice(0, paragraph.from) + moved + segment.xml.slice(paragraph.to);
      }
      segment.xml = segment.xml.replace(new RegExp(ITEM_MARK.source, 'g'), '');
    }
  }

  private adoptNumbering() {
    const root = /^[\s\S]*?<w:numbering\b[^>]*>/.exec(this.freshNumbering)?.[0];
    if (this.numbering !== undefined || !root) return;
    this.numbering = `${root}</w:numbering>`;
    this.copier.contentTypes.set(NUMBERING, NUMBERING_TYPE);
    this.relationships.push({ id: this.nextRelId(), type: `${RELATIONSHIP}/numbering`, target: 'numbering.xml', external: false });
  }

  async adapt(generated: string, labels: string[], gap: Gap) {
    const { marked: xml, restore } = this.headingNumbers(this.placeItems(generated), labels, gap);
    let result = await this.adaptObjects(xml);
    await this.adoptStories(xml);
    for (const kind of NOTE_KINDS) if (this.notes.has(kind)) result = result.replace(new RegExp(`(<w:${kind}(?:Reference|RangeStart|RangeEnd)\\b[^>]*\\bw:id=")(-?\\d+)(")`, 'g'), (_, before: string, id: string, after: string) => `${before}${this.note(kind, id)}${after}`);
    for (const id of new Set([...xml.replace(OBJECT_REFERENCE, '').matchAll(/\br:(?:id|embed|link|pict)="([^"]+)"/g)].map((match) => match[1]))) {
      const renamed = await this.relationship(id);
      result = result.replace(new RegExp(`(\\br:(?:id|embed|link|pict)=")${id}(")`, 'g'), `$1\u0000${renamed}$2`);
    }
    result = result.replace(/\u0000/g, '');
    result = this.restyled(result);
    if (/<w:numId\b/.test(xml)) this.adoptNumbering();
    return restore(result.replace(/(<w:numId w:val=")(\d+)(")/g, (_, before: string, id: string, after: string) => `${before}${this.number(id)}${after}`));
  }

  save() {
    this.source.file(relsPathOf(DOCUMENT), relationshipsXml(this.relationships));
    if (this.styles) this.source.file(STYLES, this.styles);
    if (this.numbering !== undefined) this.source.file(NUMBERING, this.numbering);
  }
}

const SECTION_BREAK = /<w:sectPr\b[^>]*\/>|<w:sectPr\b[\s\S]*<\/w:sectPr>/;

const sectionOf = (children: Child[]) => {
  for (let index = children.length - 1; index >= 0; index -= 1) {
    if (children[index].name !== 'w:p') continue;
    const match = SECTION_BREAK.exec(children[index].xml);
    if (match) return match[0];
  }
  return null;
};

export function withSectionBreak(paragraphXml: string, section: string): string {
  if (/^<w:p\b[^>]*\/>$/.test(paragraphXml)) return `${paragraphXml.slice(0, -2).replace(/\s+$/, '')}><w:pPr>${section}</w:pPr></w:p>`;
  if (/^<w:p\b[^>]*>\s*<w:pPr\s*\/>/.test(paragraphXml)) return paragraphXml.replace(/<w:pPr\s*\/>/, () => `<w:pPr>${section}</w:pPr>`);
  const change = paragraphXml.indexOf('<w:pPrChange');
  const close = /^<w:p\b[^>]*>\s*<w:pPr>/.test(paragraphXml) ? paragraphXml.indexOf('</w:pPr>') : -1;
  if (close >= 0) {
    const at = change >= 0 && change < close ? change : close;
    return paragraphXml.slice(0, at) + section + paragraphXml.slice(at);
  }
  const open = /^<w:p\b[^>]*>/.exec(paragraphXml);
  return open ? `${open[0]}<w:pPr>${section}</w:pPr>${paragraphXml.slice(open[0].length)}` : paragraphXml;
}

const BOOKMARK_START = /<w:bookmarkStart\b[^>]*>/g;
const bookmarkOf = (tag: string) => ({ id: /\bw:id="([^"]*)"/.exec(tag)?.[1] ?? '', name: /\bw:name="([^"]*)"/.exec(tag)?.[1] ?? '' });
const LIKENESS = 0.5;

function likeness(left: string, right: string) {
  const shorter = Math.min(left.length, right.length);
  if (!shorter) return 0;
  let start = 0;
  while (start < shorter && left[start] === right[start]) start += 1;
  let end = 0;
  while (end < shorter - start && left[left.length - 1 - end] === right[right.length - 1 - end]) end += 1;
  return (start + end) / Math.max(left.length, right.length);
}

function withBookmark(paragraphXml: string, name: string, covered: string): string {
  const parsed = splitRoot(paragraphXml, 'w:p');
  if (!parsed) return paragraphXml;
  const lead = parsed.children[0]?.name === 'w:pPr' ? 1 : 0;
  let last = lead;
  while (last < parsed.children.length && xmlText(parsed.children.slice(lead, last).map((child) => child.xml).join('')) !== covered) last += 1;
  const parts = parsed.children.map((child) => child.xml);
  return `${parsed.head}${parts.slice(0, lead).join('')}<w:bookmarkStart w:id="kept:${name}" w:name="${name}"/>${parts.slice(lead, last).join('')}<w:bookmarkEnd w:id="kept:${name}"/>${parts.slice(last).join('')}${parsed.tail}`;
}

function keepLinkTargets(segments: Segment[], children: Child[]) {
  const written = segments.map((segment) => segment.xml).join('');
  const present = new Set([...written.matchAll(BOOKMARK_START)].map(([tag]) => bookmarkOf(tag).name));
  const kept = new Set(segments.map((segment) => segment.child));
  const nearest = (index: number, step: number) => {
    let at = index;
    while (at >= 0 && at < children.length && !kept.has(at)) at += step;
    return at;
  };
  children.forEach((child, index) => {
    const owner = child.name === 'w:bookmarkStart' ? children.slice(index).find((item) => item.name === 'w:p') : child;
    if (kept.has(index) || owner?.name !== 'w:p') return;
    for (const [tag] of child.xml.matchAll(BOOKMARK_START)) {
      const { id, name } = bookmarkOf(tag);
      if (!name.startsWith('_') || present.has(name) || !new RegExp(`(?<![\\p{L}\\p{N}_])${escapeRegExp(name)}(?![\\p{L}\\p{N}_])`, 'u').test(written)) continue;
      const [before, after] = [nearest(index, -1), nearest(index, 1)];
      const from = before < 0 ? 0 : segments.findLastIndex((segment) => segment.child === before) + 1;
      const next = segments.findIndex((segment) => segment.child === after);
      const text = xmlText(owner.xml);
      const likely = segments.slice(from, next < 0 ? segments.length : next).filter((segment) => segment.child === undefined && /^<w:p[\s>]/.test(segment.xml)).map((segment) => ({ segment, score: likeness(text, xmlText(segment.xml)) })).filter(({ score }) => score >= LIKENESS).sort((left, right) => right.score - left.score)[0];
      if (!likely) continue;
      const start = child.xml.indexOf(tag);
      const end = [...child.xml.slice(start).matchAll(/<w:bookmarkEnd\b[^>]*>/g)].find(([closing]) => bookmarkOf(closing).id === id)?.index;
      const covered = end === undefined ? '' : xmlText(child.xml.slice(start, start + end));
      likely.segment.xml = withBookmark(likely.segment.xml, name, covered);
      present.add(name);
    }
  });
}

const FIELD_MARK = /<w:fldChar\b[^>]*?(?:\/>|>[\s\S]*?<\/w:fldChar>)/g;
const fieldKind = (tag: string) => /\bw:fldCharType="(\w+)"/.exec(tag)?.[1];
const FIELD_END = '<w:r><w:fldChar w:fldCharType="end"/></w:r>';

const openFields = (xml: string) => [...xml.matchAll(FIELD_MARK)].reduce((depth, [tag]) => depth + (fieldKind(tag) === 'begin' ? 1 : fieldKind(tag) === 'end' ? -1 : 0), 0);

function balanceFields(segments: Segment[], children: Child[]) {
  if (openFields(children.map((child) => child.xml).join(''))) return;
  const open: number[] = [];
  segments.forEach((segment, index) => {
    segment.xml = segment.xml.replace(FIELD_MARK, (tag) => {
      const kind = fieldKind(tag);
      if (kind === 'begin') open.push(index);
      else if (!open.length) return '';
      else if (kind === 'end') open.pop();
      return tag;
    });
  });
  const kept = new Set(segments.map((segment) => segment.child));
  for (const index of open.reverse()) {
    const began = segments[index].child ?? children.length;
    const lost = children.findIndex((child, at) => at > began && !kept.has(at) && openFields(child.xml) < 0);
    const closing = lost < 0 ? index : segments.findLastIndex((segment) => segment.child !== undefined && segment.child < lost && /^<w:p[\s>][\s\S]*<\/w:p>$/.test(segment.xml));
    const target = segments[Math.max(index, closing)];
    if (/^<w:p[\s>][\s\S]*<\/w:p>$/.test(target.xml)) target.xml = target.xml.replace(/<\/w:p>$/, `${FIELD_END}</w:p>`);
    else segments.splice(Math.max(index, closing) + 1, 0, { xml: `<w:p>${FIELD_END}</w:p>`, origin: -1 });
  }
}

function separateIds(segments: Segment[], sourceXml: string) {
  const top = (pattern: RegExp) => [...sourceXml.matchAll(pattern)].reduce((highest, match) => Math.max(highest, Number(match[1])), 0);
  let bookmark = top(/<w:bookmark(?:Start|End)\b[^>]*\bw:id="(\d+)"/g);
  let drawing = top(/<wp:docPr\b[^>]*?\sid="(\d+)"/g);
  const moved = new Map<string, string>();
  for (const segment of segments) {
    if (segment.child !== undefined) continue;
    for (const [tag] of segment.xml.matchAll(BOOKMARK_START)) moved.set(bookmarkOf(tag).id, String(bookmark += 1));
  }
  for (const segment of segments) {
    if (segment.child !== undefined) continue;
    segment.xml = segment.xml
      .replace(/(<w:bookmark(?:Start|End)\b[^>]*\bw:id=")([^"]*)(")/g, (_, before: string, id: string, after: string) => `${before}${moved.get(id) ?? id}${after}`)
      .replace(/(<wp:docPr\b[^>]*?\sid=")\d+(")/g, (_, before: string, after: string) => `${before}${drawing += 1}${after}`);
  }
}

export async function mergeDocument(original: Uint8Array, generated: Uint8Array, blocks: DocBlocks, current: DocNode[]): Promise<Uint8Array> {
  const [source, fresh] = await Promise.all([JSZip.loadAsync(original), JSZip.loadAsync(generated)]);
  const [sourceXml, freshXml] = [await text(source, DOCUMENT), await text(fresh, DOCUMENT)];
  if (!sourceXml || !freshXml) throw new Error('Document part is missing');
  const kept = bodyOf(sourceXml);
  const built = bodyOf(freshXml);
  const units = hosted(current);
  const freshGroups = alignBlocks(units.map((unit) => withoutShapes(unit.node)), built.children);
  if (!freshGroups || freshGroups.some((group) => group.nodes !== 1)) throw new Error('Generated blocks could not be aligned');
  const weak = current.map((node) => !normalize(nodeText(node)));
  const matches = matchNodes(blocks.nodes, signaturesOf(current, blocks.nodes), weak);
  const owners = blocks.groups.flatMap((group, index) => Array.from({ length: group.nodes }, () => index));
  for (const unit of units) {
    const own = new Set(matches.slice(unit.from, unit.from + unit.count).map((match) => (match < 0 ? -1 : owners[match])));
    if (own.size > 1) matches.fill(-1, unit.from, unit.from + unit.count);
  }
  const plan = planBlocks(blocks, matches);
  const transplant = new Transplant(source, fresh, new PartCopier(fresh, source, (await text(fresh, '[Content_Types].xml')) ?? ''));
  await transplant.load();
  for (const piece of plan) {
    if ('group' in piece) kept.children.slice(piece.group.from, piece.group.from + piece.group.count).forEach((child) => {
      transplant.reserveNotes(child.xml);
      transplant.reserveObjects(child.xml);
    });
  }
  blocks.groups.forEach((group, index) => kept.children.slice(group.from, group.from + group.count).forEach((child) => transplant.readHeadings(child.xml, index)));
  transplant.readLists(kept.children);
  const origins = plan.map((piece) => ('group' in piece ? blocks.groups.indexOf(piece.group) : -1));
  const gapOf = (index: number): Gap => ({ after: origins.slice(0, index).findLast((origin) => origin >= 0) ?? -1, before: origins.slice(index).find((origin) => origin >= 0) ?? Infinity });
  const freshOf = new Map(units.map((unit, at) => [unit.from, { node: unit.node, children: built.children.slice(freshGroups[at].from, freshGroups[at].from + freshGroups[at].count) }]));
  for (let index = 0; index < plan.length;) {
    let end = index;
    while (end < plan.length && origins[end] < 0) end += 1;
    if (end > index) {
      const gap = gapOf(index);
      const removed = blocks.groups.slice(gap.after + 1, Math.min(gap.before, blocks.groups.length)).flatMap((group) => Array.from({ length: group.count }, (_, step) => group.from + step));
      transplant.planLists(plan.slice(index, end).flatMap((piece) => ('node' in piece ? freshOf.get(piece.node) ?? [] : [])), removed);
    }
    index = end + 1;
  }
  const segments: Segment[] = [];
  const labelsOf = (nodes: DocNode[]) => nodes.flatMap((node) => headingLabels(withoutBoxes(withoutShapes(node))));
  for (const [index, piece] of plan.entries()) {
    if ('group' in piece) {
      const origin = origins[index];
      const labels = labelsOf(current.filter((_, at) => matches[at] >= 0 && owners[matches[at]] === origin));
      segments.push(...kept.children.slice(piece.group.from, piece.group.from + piece.group.count).map((child, step) => ({ xml: child.xml, origin, child: piece.group.from + step, labels })));
      continue;
    }
    const at = units.findIndex((unit) => unit.from === piece.node);
    if (at < 0) continue;
    const group = freshGroups[at];
    const labels = headingLabels(units[at].node);
    const gap = gapOf(index);
    const written = labelsOf([units[at].node]);
    for (const child of built.children.slice(group.from, group.from + group.count)) segments.push({ xml: await transplant.adapt(child.xml, labels, gap), origin: -1, labels: written });
  }
  transplant.continueLists(segments);
  keepLinkTargets(segments, kept.children);
  separateIds(segments, sourceXml);
  balanceFields(segments, kept.children);
  const used = new Set(segments.map((segment) => segment.origin));
  blocks.groups.forEach((group, index) => {
    if (used.has(index)) return;
    const section = sectionOf(kept.children.slice(group.from, group.from + group.count));
    if (!section) return;
    let at = segments.findIndex((segment) => segment.origin > index);
    if (at < 0) at = segments.length;
    const previous = segments[at - 1];
    if (previous && previous.origin < 0 && /^<w:p(?:[\s>/])/.test(previous.xml) && !SECTION_BREAK.test(previous.xml)) previous.xml = withSectionBreak(previous.xml, section);
    else segments.splice(at, 0, { xml: `<w:p><w:pPr>${section}</w:pPr></w:p>`, origin: -1 });
  });
  const parts = segments.map((segment) => segment.xml);
  transplant.save();
  const rootEnd = sourceXml.indexOf('>', sourceXml.search(/<w:document\b/)) + 1;
  const freshRoot = /<w:document\b[^>]*>/.exec(freshXml)?.[0] ?? '';
  const head = mergeNamespaces(sourceXml.slice(0, rootEnd), freshRoot) + kept.body.head.slice(rootEnd);
  source.file(DOCUMENT, head + parts.join('') + kept.section + kept.body.tail);
  const types = await text(source, '[Content_Types].xml');
  if (types) source.file('[Content_Types].xml', mergeContentTypes(types, transplant.copier));
  await dropUnusedObjects(source, sourceXml);
  return source.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

