import JSZip from 'jszip';
import { PartCopier, attribute, mergeContentTypes, readRelationships, relationshipsXml, relsPathOf, resolveTarget, type Relationship } from './xlsxPreserve';
import { planSections, readSectionList, withSectionList, type SectionPlan } from './pptxSections';

const PRESENTATION = 'ppt/presentation.xml';
const RELATIONSHIP = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const FIRST_SLIDE_ID = 256;
const FIRST_LAYOUT_ID = 2147483648;
const THEME_TYPE = 'application/vnd.openxmlformats-officedocument.theme+xml';
const MASTER_PART =/^ppt\/slideMasters\/[^/]+\.xml$/;

export const sourceSlideName = (position: number) => `Source slide ${position}`;
const sourceSlideIndex = (xml: string | undefined) => Number(/<p:cSld\b[^>]*\bname="Source slide (\d+)"/.exec(xml ?? '')?.[1] ?? 0) - 1;

export type SlidePlan = { from: 'source' | 'generated'; index: number };

export function planSlides(sourceSignatures: string[], currentSignatures: string[]): SlidePlan[] {
  const free = new Map<string, number[]>();
  sourceSignatures.forEach((signature, index) => free.set(signature, [...(free.get(signature) ?? []), index]));
  const take = (signature: string, preferred: number) => {
    const candidates = free.get(signature);
    if (!candidates?.length) return -1;
    const at = candidates.includes(preferred) ? candidates.indexOf(preferred) : 0;
    return candidates.splice(at, 1)[0];
  };
  return currentSignatures.map((signature, index) => {
    const source = take(signature, index);
    return source < 0 ? { from: 'generated', index } : { from: 'source', index: source };
  });
}

const text = (zip: JSZip, path: string) => zip.file(path)?.async('string');

function slideSize(xml: string): { cx: number; cy: number } | null {
  const tag = /<p:sldSz\b[^>]*>/.exec(xml)?.[0];
  if (!tag) return null;
  const cx = Number(attribute(tag, 'cx'));
  const cy = Number(attribute(tag, 'cy'));
  return cx > 0 && cy > 0 ? { cx, cy } : null;
}

const baseName = (path: string) => path.slice(path.lastIndexOf('/') + 1);

async function relinkGeneratedSlides(output: JSZip, added: string[], built: string[], plan: SlidePlan[], sourcePaths: string[]) {
  const stray = new Set<string>();
  for (const path of added) {
    const relsPath = relsPathOf(path);
    const relationships = readRelationships(await text(output, relsPath));
    let changed = false;
    const next = relationships.map((item) => {
      if (item.external || !item.type.endsWith('/slide')) return item;
      const target = resolveTarget(path, item.target);
      if (added.includes(target)) return item;
      const index = built.findIndex((name) => new RegExp(`(^|/)(kept\\d+_)?${escapePattern(baseName(name))}$`).test(target));
      const step = plan[index];
      if (index < 0 || step?.from !== 'source' || !sourcePaths[step.index]) return item;
      stray.add(target);
      changed = true;
      return { ...item, target: `/${sourcePaths[step.index]}` };
    });
    if (changed) output.file(relsPath, relationshipsXml(next));
  }
  return [...stray];
}

async function relinkRemovedSlides(output: JSZip, removed: string[], replacements: Map<string, string>) {
  for (const relsPath of Object.keys(output.files).filter((path) => path.endsWith('.rels') && path !== relsPathOf(PRESENTATION))) {
    const part = relsPath.replace(/_rels\/([^/]+)\.rels$/, '$1');
    const relationships = readRelationships(await text(output, relsPath));
    const dangling = relationships.filter((item) => !item.external && item.type.endsWith('/slide') && removed.includes(resolveTarget(part, item.target)));
    if (!dangling.length) continue;
    const lost = new Set(dangling.filter((item) => !replacements.has(resolveTarget(part, item.target))).map((item) => item.id));
    output.file(relsPath, relationshipsXml(relationships.filter((item) => !lost.has(item.id)).map((item) => (dangling.includes(item) ? { ...item, target: `/${replacements.get(resolveTarget(part, item.target))}` } : item))));
    const xml = lost.size ? await text(output, part) : undefined;
    if (xml) output.file(part, xml.replace(/<a:(hlink\w+)\b[^>]*?(?:\/>|>[\s\S]*?<\/a:\1>)/g, (link) => (lost.has(attribute(/^<[^>]*>/.exec(link)![0], 'r:id')) ? '' : link)));
  }
}

const scaled = (value: string, factor: number) => String(Math.round(Number(value) * factor));

export function scaleSlideXml(xml: string, fx: number, fy: number): string {
  const uniform = Math.min(fx, fy);
  return xml
    .replace(/<a:(off|chOff)\b([^>]*?)\bx="(-?\d+)"([^>]*?)\by="(-?\d+)"/g, (_, tag: string, a: string, x: string, b: string, y: string) => `<a:${tag}${a}x="${scaled(x, fx)}"${b}y="${scaled(y, fy)}"`)
    .replace(/<a:(ext|chExt)\b([^>]*?)\bcx="(\d+)"([^>]*?)\bcy="(\d+)"/g, (_, tag: string, a: string, cx: string, b: string, cy: string) => `<a:${tag}${a}cx="${scaled(cx, fx)}"${b}cy="${scaled(cy, fy)}"`)
    .replace(/<a:gridCol\b([^>]*?)\bw="(\d+)"/g, (_, a: string, w: string) => `<a:gridCol${a}w="${scaled(w, fx)}"`)
    .replace(/<a:tr\b([^>]*?)\bh="(\d+)"/g, (_, a: string, h: string) => `<a:tr${a}h="${scaled(h, fy)}"`)
    .replace(/<a:(rPr|endParaRPr|defRPr)\b([^>]*?)\bsz="(\d+)"/g, (_, tag: string, a: string, size: string) => `<a:${tag}${a}sz="${Math.max(100, Math.round(Number(size) * uniform))}"`)
    .replace(/<a:(ln|lnL|lnR|lnT|lnB)\b([^>]*?)\bw="(\d+)"/g, (_, tag: string, a: string, w: string) => `<a:${tag}${a}w="${scaled(w, uniform)}"`)
    .replace(/<a:bodyPr\b[^>]*>/g, (tag) => tag.replace(/\b([lrtb]Ins)="(\d+)"/g, (_, name: string, value: string) => `${name}="${scaled(value, uniform)}"`))
    .replace(/<a:tcPr\b[^>]*>/g, (tag) => tag.replace(/\b(mar[LRTB])="(\d+)"/g, (_, name: string, value: string) => `${name}="${scaled(value, uniform)}"`));
}
const escapePattern = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

async function slideEntries(zip: JSZip) {
  const xml = (await text(zip, PRESENTATION)) ?? '';
  const relationships = readRelationships(await text(zip, relsPathOf(PRESENTATION)));
  const byId = new Map(relationships.map((item) => [item.id, item]));
  const entries = [...(/<p:sldIdLst>([\s\S]*?)<\/p:sldIdLst>/.exec(xml)?.[1] ?? '').matchAll(/<p:sldId\b[^>]*\/>/g)].map(([tag]) => {
    const relationship = byId.get(attribute(tag, 'r:id'));
    return { tag, id: Number(attribute(tag, 'id')), relId: attribute(tag, 'r:id'), path: relationship ? resolveTarget(PRESENTATION, relationship.target) : '' };
  });
  return { xml, relationships, entries };
}

const maxNumber = (xml: string, pattern: RegExp, floor: number) =>
  [...xml.matchAll(pattern)].reduce((highest, match) => Math.max(highest, Number(match[1]) || 0), floor);

async function highestLayoutId(zip: JSZip, presentationXml: string) {
  let highest = maxNumber(presentationXml, /<p:sldMasterId\b[^>]*\bid="(\d+)"/g, FIRST_LAYOUT_ID);
  for (const path of Object.keys(zip.files)) {
    if (!MASTER_PART.test(path)) continue;
    highest = maxNumber((await text(zip, path)) ?? '', /<p:sldLayoutId\b[^>]*\bid="(\d+)"/g, highest);
  }
  return highest;
}

const nextRelId = (relationships: Relationship[]) => {
  const used = new Set(relationships.map((item) => item.id));
  let number = relationships.length + 1;
  while (used.has(`rId${number}`)) number += 1;
  return `rId${number}`;
};

type PresentationState = { xml: string; relationships: Relationship[] };

async function registerMasters(output: JSZip, masters: string[], state: PresentationState) {
  let nextId = (await highestLayoutId(output, state.xml)) + 1;
  const added: string[] = [];
  for (const path of masters) {
    const xml = (await text(output, path)) ?? '';
    output.file(path, xml.replace(/(<p:sldLayoutId\b[^>]*\bid=")\d+(")/g, (_, before: string, after: string) => `${before}${nextId++}${after}`));
    const relId = nextRelId(state.relationships);
    state.relationships.push({ id: relId, type: `${RELATIONSHIP}/slideMaster`, target: `/${path}`, external: false });
    added.push(`<p:sldMasterId id="${nextId++}" r:id="${relId}"/>`);
  }
  if (!added.length) return;
  state.xml = /<p:sldMasterIdLst>/.test(state.xml)
    ? state.xml.replace('</p:sldMasterIdLst>', `${added.join('')}</p:sldMasterIdLst>`)
    : state.xml.replace(/(<p:presentation\b[^>]*>)/, `$1<p:sldMasterIdLst>${added.join('')}</p:sldMasterIdLst>`);
}

function mergedSections(base: { xml: string; ids: number[] }, built: { xml: string; ids: number[] }, plan: SlidePlan[]): SectionPlan[] {
  const original = readSectionList(base.xml);
  const generated = readSectionList(built.xml);
  if (generated.length) {
    const guids = new Map<string, string[]>();
    for (const section of original) guids.set(section.name, [...(guids.get(section.name) ?? []), section.id]);
    return generated.map((section) => ({ name: section.name, id: guids.get(section.name)?.shift(), slides: section.slideIds.map((id) => built.ids.indexOf(id)).filter((index) => index >= 0) }));
  }
  const sectionOf = (index: number) => {
    const found = original.findIndex((section) => section.slideIds.includes(base.ids[index]));
    return found < 0 ? undefined : found;
  };
  return planSections(original.map(({ name, id }) => ({ name, id })), plan.map((step) => (step.from === 'source' ? sectionOf(step.index) : undefined)));
}

async function notesMasterPath(zip: JSZip) {
  const relationship = readRelationships(await text(zip, relsPathOf(PRESENTATION))).find((item) => item.type.endsWith('/notesMaster'));
  return relationship ? resolveTarget(PRESENTATION, relationship.target) : null;
}

async function ownNotesTheme(output: JSZip, copier: PartCopier, notesMaster: string) {
  const relsPath = relsPathOf(notesMaster);
  const relationships = readRelationships(await text(output, relsPath));
  const theme = relationships.find((item) => item.type.endsWith('/theme'));
  const themePath = theme ? resolveTarget(notesMaster, theme.target) : '';
  const bytes = await output.file(themePath)?.async('uint8array');
  if (!theme || !bytes) return;
  let ownPath = themePath.replace(/([^/]+)$/, 'notes_$1');
  for (let attempt = 1; output.file(ownPath); attempt += 1) ownPath = themePath.replace(/([^/]+)$/, `notes${attempt}_$1`);
  output.file(ownPath, bytes);
  copier.contentTypes.set(ownPath, THEME_TYPE);
  output.file(relsPath, relationshipsXml(relationships.map((item) => (item === theme ? { ...item, target: `/${ownPath}` } : item))));
}

async function registerNotesMaster(output: JSZip, copier: PartCopier, freshNotes: string, state: PresentationState) {
  const copied = await copier.copy(freshNotes);
  if (!copied || /<p:notesMasterIdLst>/.test(state.xml)) return;
  await ownNotesTheme(output, copier, copied);
  const relId = nextRelId(state.relationships);
  state.relationships.push({ id: relId, type: `${RELATIONSHIP}/notesMaster`, target: `/${copied}`, external: false });
  state.xml = state.xml.replace('</p:sldMasterIdLst>', `</p:sldMasterIdLst><p:notesMasterIdLst><p:notesMasterId r:id="${relId}"/></p:notesMasterIdLst>`);
}

export async function mergePresentation(original: Uint8Array, generated: Uint8Array, plan: SlidePlan[]): Promise<Uint8Array> {
  const output = await JSZip.loadAsync(original);
  const fresh = await JSZip.loadAsync(generated);
  const base = await slideEntries(output);
  const built = await slideEntries(fresh);
  const copier = new PartCopier(fresh, output, (await text(fresh, '[Content_Types].xml')) ?? '');
  const [baseNotes, freshNotes] = [await notesMasterPath(output), await notesMasterPath(fresh)];
  if (baseNotes && freshNotes) copier.alias(freshNotes, baseNotes);
  const mastersBefore = new Set(Object.keys(output.files).filter((path) => MASTER_PART.test(path)));
  const slideRelationships = base.relationships.filter((item) => item.type.endsWith('/slide'));
  const state: PresentationState = { xml: base.xml, relationships: base.relationships.filter((item) => !item.type.endsWith('/slide')) };
  let nextSlideId = base.entries.reduce((highest, entry) => Math.max(highest, entry.id), FIRST_SLIDE_ID - 1) + 1;
  const claimed = new Set(plan.flatMap((step) => (step.from === 'source' ? [step.index] : [])));
  const replacements = new Map<string, string>();
  const kept = new Set<number>();
  const tags: string[] = [];
  let hasGenerated = false;
  const addedSlides: string[] = [];
  for (const step of plan) {
    if (step.from === 'source') {
      const entry = base.entries[step.index];
      const relationship = slideRelationships.find((item) => item.id === entry?.relId);
      if (!entry?.path || !relationship || kept.has(step.index)) throw new Error('Original slide is missing');
      kept.add(step.index);
      state.relationships.push(relationship);
      tags.push(entry.tag);
      continue;
    }
    const sourcePath = built.entries[step.index]?.path;
    const copied = sourcePath ? await copier.copy(sourcePath) : null;
    if (!copied) throw new Error('Generated slide is missing');
    const origin = sourceSlideIndex(await text(fresh, sourcePath));
    const replaced = claimed.has(origin) ? undefined : base.entries[origin];
    claimed.add(origin);
    if (replaced?.path) replacements.set(replaced.path, copied);
    const relId = replaced?.relId || nextRelId([...state.relationships, ...slideRelationships]);
    state.relationships.push({ id: relId, type: `${RELATIONSHIP}/slide`, target: `/${copied}`, external: false });
    hasGenerated = true;
    addedSlides.push(copied);
    tags.push(`<p:sldId id="${replaced?.id || nextSlideId++}" r:id="${relId}"/>`);
  }
  const baseSize = slideSize(base.xml);
  const builtSize = slideSize(built.xml);
  if (baseSize && builtSize && (baseSize.cx !== builtSize.cx || baseSize.cy !== builtSize.cy)) {
    for (const path of addedSlides) {
      const xml = await text(output, path);
      if (xml) output.file(path, scaleSlideXml(xml, baseSize.cx / builtSize.cx, baseSize.cy / builtSize.cy));
    }
  }
  const strays = await relinkGeneratedSlides(output, addedSlides, built.entries.map((entry) => entry.path), plan, base.entries.map((entry) => entry.path));
  const removed = base.entries.filter((_, index) => !kept.has(index));
  const removedParts: string[] = [];
  for (const path of [...removed.map((entry) => entry.path), ...strays]) {
    const notes = readRelationships(await text(output, relsPathOf(path))).filter((item) => item.type.endsWith('/notesSlide'));
    removedParts.push(path, ...notes.map((item) => resolveTarget(path, item.target)));
  }
  for (const path of removedParts) {
    output.remove(path);
    output.remove(relsPathOf(path));
  }
  await relinkRemovedSlides(output, removed.map((entry) => entry.path), replacements);
  await registerMasters(output, Object.keys(output.files).filter((path) => MASTER_PART.test(path) && !mastersBefore.has(path)), state);
  if (!baseNotes && freshNotes && hasGenerated) await registerNotesMaster(output, copier, freshNotes, state);
  const list = `<p:sldIdLst>${tags.join('')}</p:sldIdLst>`;
  state.xml = /<p:sldIdLst>[\s\S]*?<\/p:sldIdLst>/.test(state.xml) ? state.xml.replace(/<p:sldIdLst>[\s\S]*?<\/p:sldIdLst>/, list) : state.xml.replace(/<p:sldIdLst\/>/, list);
  const listed = new Set(state.relationships.map((item) => item.id));
  state.xml = state.xml.replace(/<p:custShowLst>[\s\S]*?<\/p:custShowLst>/, (shows) => shows.replace(/<p:sld\b[^>]*\/>/g, (tag) => (listed.has(attribute(tag, 'r:id')) ? tag : '')));
  const sections = mergedSections({ xml: base.xml, ids: base.entries.map((entry) => entry.id) }, { xml: built.xml, ids: built.entries.map((entry) => entry.id) }, plan);
  output.file(PRESENTATION, withSectionList(state.xml, sections, tags.map((tag) => Number(attribute(tag, 'id')))));
  output.file(relsPathOf(PRESENTATION), relationshipsXml(state.relationships));
  let types = mergeContentTypes((await text(output, '[Content_Types].xml')) ?? '', copier);
  for (const path of removedParts) types = types.replace(new RegExp(`<Override\\b[^>]*PartName="/${escapePattern(path)}"[^>]*/>`), '');
  output.file('[Content_Types].xml', types);
  return output.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}
