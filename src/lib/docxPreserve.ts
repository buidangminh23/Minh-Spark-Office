import JSZip from 'jszip';
import { PartCopier, mergeContentTypes, mergeNamespaces, readRelationships, relationshipsXml, relsPathOf, splitRoot, type Relationship } from './xlsxPreserve';
import { contentSignature } from './sourceFiles';
import { hostShapes, isShapeBox, stampable, type BlockNode } from './docShapeBlocks';
import { drawingReference, dropUnusedObjects, partPath, withDrawingReference } from './docxObjects';
import { symbolFromXml } from './wordSymbols';

const DOCUMENT = 'word/document.xml';
const STYLES = 'word/styles.xml';
const NUMBERING = 'word/numbering.xml';
const RELATIONSHIP = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const NUMBERING_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml';
const UNSUPPORTED = /<w:(commentReference|commentRangeStart)\b/;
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
const normalize = (value: string) => value.normalize('NFC').replace(/[\s​­﻿]/g, '');

const FLOATING_TEXT = /<w:moveFrom\b(?:[^>]*[^/>])?>[\s\S]*?<\/w:moveFrom>|<w:txbxContent\b[\s\S]*?<\/w:txbxContent>|<mc:Fallback\b[\s\S]*?<\/mc:Fallback>/g;

export const xmlText = (xml: string) =>
  normalize([...xml.replace(FLOATING_TEXT, '').matchAll(/<w:(t|delText)(?:\s[^>]*)?>([^<]*)<\/w:\1>|<w:noBreakHyphen\b|(<w:sym\b[^>]*>)/g)].map((match) => (match[3] ? symbolFromXml(match[3]) : match[2] === undefined ? '-' : decode(match[2]))).join(''));

export function nodeText(node: DocNode): string {
  if (typeof node.text === 'string') return node.text;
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

const signatureOf = (node: DocNode) => contentSignature(stampable(node));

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

type NoteKind = 'footnote' | 'endnote';
type NoteStory = { source: string; fresh: string; used: Set<string> };

const NOTE_KINDS: NoteKind[] = ['footnote', 'endnote'];
const notePath = (kind: NoteKind) => `word/${kind}s.xml`;
const noteReferences = (xml: string, kind: NoteKind) => [...xml.matchAll(new RegExp(`<w:${kind}Reference\\b[^>]*\\bw:id="(-?\\d+)"`, 'g'))].map((match) => match[1]);
const noteElements = (xml: string, kind: NoteKind) => [...xml.matchAll(new RegExp(`<w:${kind}\\b(?![^>]*\\bw:type=)[^>]*\\bw:id="(-?\\d+)"[^>]*>[\\s\\S]*?</w:${kind}>`, 'g'))].map((match) => ({ id: match[1], xml: match[0] }));

class Transplant {
  private readonly relIds = new Map<string, string>();
  private readonly numIds = new Map<string, string>();
  private readonly source: JSZip;
  private readonly fresh: JSZip;
  readonly copier: PartCopier;
  private adopted = false;
  private relationships: Relationship[] = [];
  private freshRelationships = new Map<string, Relationship>();
  private styles = '';
  private freshStyles = '';
  private numbering: string | undefined;
  private freshNumbering = '';
  private readonly notes = new Map<NoteKind, NoteStory>();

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
    }
  }

  reserveNotes(xml: string) {
    for (const [kind, story] of this.notes) noteReferences(xml, kind).forEach((id) => story.used.add(id));
  }

  private note(kind: NoteKind, id: string) {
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
    for (const [, style] of built.xml.matchAll(/<w:(?:pStyle|rStyle) w:val="([^"]+)"/g)) this.style(style);
    const moved = built.xml.replace(/\bw:id="-?\d+"/, `w:id="${next}"`);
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

  private style(id: string) {
    const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (!id || new RegExp(`w:styleId="${escaped}"`).test(this.styles)) return;
    const definition = new RegExp(`<w:style\\b[^>]*w:styleId="${escaped}"[\\s\\S]*?</w:style>`).exec(this.freshStyles)?.[0];
    if (!definition) return;
    this.styles = this.styles.replace('</w:styles>', `${definition}</w:styles>`);
    for (const [, linked] of definition.matchAll(/<w:(?:basedOn|link|next) w:val="([^"]+)"/g)) this.style(linked);
  }

  private number(id: string) {
    const known = this.numIds.get(id);
    if (known) return known;
    const instance = new RegExp(`<w:num\\b[^>]*w:numId="${id}"[\\s\\S]*?</w:num>`).exec(this.freshNumbering)?.[0];
    const abstractId = instance ? /<w:abstractNumId w:val="(\d+)"/.exec(instance)?.[1] : undefined;
    const abstract = abstractId ? new RegExp(`<w:abstractNum\\b[^>]*w:abstractNumId="${abstractId}"[\\s\\S]*?</w:abstractNum>`).exec(this.freshNumbering)?.[0] : undefined;
    if (!instance || !abstract || this.numbering === undefined) return id;
    const top = (pattern: RegExp) => [...this.numbering!.matchAll(pattern)].reduce((highest, match) => Math.max(highest, Number(match[1])), 0) + 1;
    const [nextNum, nextAbstract] = [top(/w:numId="(\d+)"/g), top(/w:abstractNumId="(\d+)"/g)];
    const movedAbstract = abstract.replace(/w:abstractNumId="\d+"/, `w:abstractNumId="${nextAbstract}"`).replace(/<w:(nsid|tmpl)\b[^>]*\/>/g, '');
    const movedInstance = instance.replace(/w:numId="\d+"/, `w:numId="${nextNum}"`).replace(/<w:abstractNumId w:val="\d+"/, `<w:abstractNumId w:val="${nextAbstract}"`);
    const firstNum = this.numbering.search(/<w:num\b/);
    this.numbering = firstNum < 0
      ? this.numbering.replace('</w:numbering>', `${movedAbstract}${movedInstance}</w:numbering>`)
      : `${this.numbering.slice(0, firstNum)}${movedAbstract}${this.numbering.slice(firstNum)}`.replace('</w:numbering>', `${movedInstance}</w:numbering>`);
    this.numIds.set(id, String(nextNum));
    return String(nextNum);
  }

  private async adoptNumbering() {
    if (this.adopted || this.numbering !== undefined || !this.freshNumbering) return;
    this.adopted = true;
    this.source.file(NUMBERING, this.freshNumbering);
    this.copier.contentTypes.set(NUMBERING, NUMBERING_TYPE);
    this.relationships.push({ id: this.nextRelId(), type: `${RELATIONSHIP}/numbering`, target: 'numbering.xml', external: false });
  }

  async adapt(xml: string) {
    if (UNSUPPORTED.test(xml)) throw new Error('Edited block uses comments');
    let result = await this.adaptObjects(xml);
    for (const kind of NOTE_KINDS) result = result.replace(new RegExp(`(<w:${kind}Reference\\b[^>]*\\bw:id=")(-?\\d+)(")`, 'g'), (_, before: string, id: string, after: string) => `${before}${this.note(kind, id)}${after}`);
    for (const id of new Set([...xml.replace(OBJECT_REFERENCE, '').matchAll(/\br:(?:id|embed|link|pict)="([^"]+)"/g)].map((match) => match[1]))) {
      const renamed = await this.relationship(id);
      result = result.replace(new RegExp(`(\\br:(?:id|embed|link|pict)=")${id}(")`, 'g'), `$1\u0000${renamed}$2`);
    }
    result = result.replace(/\u0000/g, '');
    for (const [, id] of xml.matchAll(/<w:(?:pStyle|rStyle|tblStyle) w:val="([^"]+)"/g)) this.style(id);
    if (/<w:numId\b/.test(xml)) await this.adoptNumbering();
    return result.replace(/(<w:numId w:val=")(\d+)(")/g, (_, before: string, id: string, after: string) => `${before}${this.number(id)}${after}`);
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
  if (/<w:pPr\s*\/>/.test(paragraphXml)) return paragraphXml.replace(/<w:pPr\s*\/>/, `<w:pPr>${section}</w:pPr>`);
  const change = paragraphXml.indexOf('<w:pPrChange');
  const close = paragraphXml.indexOf('</w:pPr>');
  if (close >= 0) {
    const at = change >= 0 && change < close ? change : close;
    return paragraphXml.slice(0, at) + section + paragraphXml.slice(at);
  }
  const open = /^<w:p\b[^>]*>/.exec(paragraphXml);
  return open ? `${open[0]}<w:pPr>${section}</w:pPr>${paragraphXml.slice(open[0].length)}` : paragraphXml;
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
  const matches = matchNodes(blocks.nodes, current.map(signatureOf), weak);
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
  const segments: { xml: string; origin: number }[] = [];
  for (const piece of plan) {
    if ('group' in piece) {
      const origin = blocks.groups.indexOf(piece.group);
      segments.push(...kept.children.slice(piece.group.from, piece.group.from + piece.group.count).map((child) => ({ xml: child.xml, origin })));
      continue;
    }
    const at = units.findIndex((unit) => unit.from === piece.node);
    if (at < 0) continue;
    const group = freshGroups[at];
    for (const child of built.children.slice(group.from, group.from + group.count)) segments.push({ xml: await transplant.adapt(child.xml), origin: -1 });
  }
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

