import JSZip from 'jszip';
import { localName, parseXml, type XmlNode } from './miniXml';
import { findAll, readCommentAuthors, readCommentList, SHAPE_MARKERS, type SlideSize } from './pptxCommentsRead';
import type { PresentationData, SlideComment, SlideData } from './slideTypes';
import { attribute, readRelationships, relationshipsXml, relsPathOf, resolveTarget, type Relationship } from './xlsxPreserve';

const PRESENTATION = 'ppt/presentation.xml';
const TYPES = '[Content_Types].xml';
const MODERN_REL = 'http://schemas.microsoft.com/office/2018/10/relationships';
const COMMENT_TYPE = 'application/vnd.ms-powerpoint.comments+xml';
const AUTHOR_TYPE = 'application/vnd.ms-powerpoint.authors+xml';
const COMMENT_PARTS = /ContentType="application\/(?:vnd\.ms-powerpoint\.comments|vnd\.openxmlformats-officedocument\.presentationml\.comments)\+xml"/;
const NAMESPACES = 'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p188="http://schemas.microsoft.com/office/powerpoint/2018/8/main"';
const PC = 'xmlns:pc="http://schemas.microsoft.com/office/powerpoint/2013/main/command"';
const AC = 'xmlns:ac="http://schemas.microsoft.com/office/drawing/2013/main/command"';
const CREATION_URI = '{BB962C8B-B14F-4D97-AF65-F5344CB8AC3E}';
const NO_CREATION = '{00000000-0000-0000-0000-000000000000}';
const POSITION_TOLERANCE = 0.02;
const HEADER = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

export type SlideCommentPlan = { slide: SlideData; keep?: boolean; shapeOf: (elementId: string) => number | undefined };

const isCommentRel = (item: Relationship) => !item.external && item.type.endsWith('/comments');
const isAuthorRel = (item: Relationship) => !item.external && /\/(?:authors|commentAuthors)$/.test(item.type);
const text = (zip: JSZip, path: string) => zip.file(path)?.async('string');
const parsed = async (zip: JSZip, path: string | undefined) => {
  const xml = path ? await text(zip, path) : undefined;
  return xml === undefined ? undefined : parseXml(xml);
};

const escapeXml = (value: string) =>
  Array.from(value).filter((char) => {
    const code = char.codePointAt(0)!;
    return code === 9 || code === 10 || code === 13 || (code >= 32 && !(code >= 0xd800 && code <= 0xdfff) && code !== 0xfffe && code !== 0xffff);
  }).join('').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function hash(value: string, seed: number): number {
  let result = 0x811c9dc5 ^ seed;
  for (let index = 0; index < value.length; index += 1) result = Math.imul(result ^ value.charCodeAt(index), 0x01000193);
  result ^= result >>> 15;
  return Math.imul(result, 0x2c1b3c6d) >>> 0;
}

function guidOf(value: string): string {
  const hex = [1, 2, 3, 4].map((seed) => hash(value, seed * 0x9e3779b1).toString(16).padStart(8, '0')).join('').toUpperCase();
  return `{${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-A${hex.slice(17, 20)}-${hex.slice(20)}}`;
}

function guidPool() {
  const used = new Set<string>();
  return (preferred: string, seed: string) => {
    let guid = /^\{[0-9A-F]{8}(?:-[0-9A-F]{4}){3}-[0-9A-F]{12}\}$/i.test(preferred) ? preferred.toUpperCase() : guidOf(`${seed}:${preferred}`);
    for (let attempt = 1; used.has(guid); attempt += 1) guid = guidOf(`${seed}:${preferred}:${attempt}`);
    used.add(guid);
    return guid;
  };
}

const initials = (name: string) => name.split(/\s+/).filter(Boolean).map((word) => Array.from(word)[0]).join('').slice(0, 4).toUpperCase() || '?';
const created = (time: number) => new Date(Number.isFinite(time) ? time : 0).toISOString().slice(0, 23);
const body = (value: string) =>
  `<p188:txBody><a:bodyPr/><a:lstStyle/>${value.split(/\r?\n/).map((line) => (line ? `<a:p><a:r><a:rPr lang="vi-VN"/><a:t>${escapeXml(line)}</a:t></a:r></a:p>` : '<a:p><a:endParaRPr lang="vi-VN"/></a:p>')).join('')}</p188:txBody>`;

function sameComments(left: SlideComment[], right: SlideComment[]): boolean {
  const near = (a: SlideComment['position'], b: SlideComment['position']) => (!a && !b) || Boolean(a && b && Math.abs(a.x - b.x) <= POSITION_TOLERANCE && Math.abs(a.y - b.y) <= POSITION_TOLERANCE);
  const facts = (comment: SlideComment) => JSON.stringify([comment.author, comment.text, comment.createdAt, Boolean(comment.resolved), (comment.replies ?? []).map((reply) => [reply.author, reply.text, reply.createdAt])]);
  return left.length === right.length && left.every((comment, index) => facts(comment) === facts(right[index]) && near(comment.position, right[index].position));
}

type ShapeStep = { marker: string; id: string; creationId: string };

function shapeChain(node: XmlNode, id: string): ShapeStep[] | null {
  for (const item of node.children) {
    const marker = SHAPE_MARKERS[localName(item.name)];
    const properties = marker ? item.children.flatMap((holder) => holder.children).find((entry) => localName(entry.name) === 'cNvPr') : undefined;
    const step: ShapeStep[] = [];
    if (marker && properties) {
      step.push({ marker, id: properties.attrs.id ?? '', creationId: findAll(properties, (name) => name === 'creationId')[0]?.attrs.id ?? NO_CREATION });
      if (properties.attrs.id === id) return step;
    }
    const inner = shapeChain(item, id);
    if (inner) return [...step, ...inner];
  }
  return null;
}

function withCreationId(xml: string, seed: string): { xml: string; id: string } {
  const known = /<p14:creationId\b[^>]*\bval="(\d+)"/.exec(xml)?.[1];
  if (known) return { xml, id: known };
  const id = String(hash(seed, 7) || 1);
  const extension = `<p:ext uri="${CREATION_URI}"><p14:creationId xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main" val="${id}"/></p:ext>`;
  const close = xml.indexOf('</p:cSld>');
  if (close < 0) return { xml, id: '0' };
  const own = /<\/p:extLst>\s*$/.exec(xml.slice(0, close));
  return own
    ? { xml: `${xml.slice(0, own.index)}${extension}${xml.slice(own.index)}`, id }
    : { xml: `${xml.slice(0, close)}<p:extLst>${extension}</p:extLst>${xml.slice(close)}`, id };
}

type Anchor = { sldId: string; cId: string; doc: XmlNode; size: SlideSize; plan: SlideCommentPlan };
type AuthorOf = (name: string) => string;
type Guid = ReturnType<typeof guidPool>;

function commentXml(comment: SlideComment, { sldId, cId, doc, size, plan }: Anchor, authorOf: AuthorOf, guid: Guid): string {
  const element = comment.elementId ? plan.slide.elements.find((item) => item.id === comment.elementId) : undefined;
  const shapeId = element && plan.shapeOf(element.id);
  const chain = shapeId ? shapeChain(doc, String(shapeId)) : null;
  const slideMark = `<pc:docMk ${PC}/><pc:sldMk ${PC} cId="${cId}" sldId="${sldId}"/>`;
  const offset = comment.position ?? { x: 0, y: 0 };
  const position = chain || !element ? offset : { x: element.x + offset.x, y: element.y + offset.y };
  const emu = (value: number, total: number) => Math.round((Number.isFinite(value) ? value : 0) / 100 * total);
  const anchor = chain
    ? `<ac:deMkLst ${AC}>${slideMark}${chain.map((step) => `<ac:${step.marker} id="${step.id}" creationId="${step.creationId}"/>`).join('')}</ac:deMkLst>`
    : `<pc:sldMkLst ${PC}><pc:docMk/><pc:sldMk cId="${cId}" sldId="${sldId}"/></pc:sldMkLst>`;
  const seed = `${plan.slide.id}:${comment.id}`;
  const status = comment.resolved ? ' status="resolved"' : '';
  const replies = (comment.replies ?? []).map((reply) => `<p188:reply id="${guid(reply.id, seed)}" authorId="${authorOf(reply.author)}" created="${created(reply.createdAt)}">${body(reply.text)}</p188:reply>`);
  return `<p188:cm id="${guid(comment.id, plan.slide.id)}" authorId="${authorOf(comment.author)}"${status} created="${created(comment.createdAt)}">${anchor}<p188:pos x="${emu(position.x, size.cx)}" y="${emu(position.y, size.cy)}"/>${replies.length ? `<p188:replyLst>${replies.join('')}</p188:replyLst>` : ''}${body(comment.text)}</p188:cm>`;
}

export async function writePptxComments(bytes: Uint8Array, plans: SlideCommentPlan[]): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(bytes);
  const presentation = (await text(zip, PRESENTATION)) ?? '';
  const relationships = readRelationships(await text(zip, relsPathOf(PRESENTATION)));
  const slideTags = [...(/<p:sldIdLst>([\s\S]*?)<\/p:sldIdLst>/.exec(presentation)?.[1] ?? '').matchAll(/<p:sldId\b[^>]*>/g)].map(([tag]) => tag);
  let types = (await text(zip, TYPES)) ?? '';
  const overrides = [...types.matchAll(/<Override\b[^>]*>/g)].map(([tag]) => ({ tag, path: attribute(tag, 'PartName').replace(/^\//, '') }));
  if (slideTags.length !== plans.length) throw new Error('Slide count does not match the comment plan');
  const sizeTag = /<p:sldSz\b[^>]*>/.exec(presentation)?.[0] ?? '';
  const size = { cx: Number(attribute(sizeTag, 'cx')) || 12192000, cy: Number(attribute(sizeTag, 'cy')) || 6858000 };
  const authorRels = relationships.filter(isAuthorRel);
  const authorPath = (modern: boolean) => {
    const item = authorRels.find((rel) => rel.type.endsWith('/commentAuthors') !== modern);
    return item && resolveTarget(PRESENTATION, item.target);
  };
  const authors = readCommentAuthors(await parsed(zip, authorPath(true)), await parsed(zip, authorPath(false)));
  const slides = await Promise.all(plans.map(async (plan, index) => {
    const relId = attribute(slideTags[index], 'r:id');
    const path = resolveTarget(PRESENTATION, relationships.find((item) => item.id === relId)?.target ?? '');
    const rels = readRelationships(await text(zip, relsPathOf(path)));
    const parts = rels.filter(isCommentRel).map((item) => ({ path: resolveTarget(path, item.target), legacy: !item.type.startsWith(MODERN_REL) }));
    const existing: SlideComment[] = [];
    for (const part of parts) existing.push(...readCommentList(await parsed(zip, part.path), authors, size));
    const own = plan.slide.comments ?? [];
    const comments = plan.keep ? [...existing.filter((comment) => !own.some((item) => item.id === comment.id)), ...own] : own;
    return { plan, path, rels, parts, comments, sldId: attribute(slideTags[index], 'id'), same: sameComments(existing, comments) };
  }));
  const referenced = new Set(slides.flatMap((slide) => slide.parts.map((part) => part.path)));
  const stale = new Set(overrides.filter(({ tag, path }) => COMMENT_PARTS.test(tag) && !referenced.has(path)).map(({ path }) => path));
  const changed = slides.some((slide) => !slide.same);
  const wanted = slides.some((slide) => slide.comments.length);
  if (!changed && !stale.size && (wanted || !authorRels.length)) return bytes;

  const rewriteAll = changed && slides.some((slide) => slide.parts.some((part) => part.legacy));
  const removed = new Set(stale);
  const added = new Map<string, string>();
  const names = new Map([...authors.modern].map(([id, name]) => [name, id]));
  const fresh: string[] = [];
  const authorOf: AuthorOf = (name) => {
    const known = names.get(name);
    if (known) return known;
    const id = guidOf(`author:${name}`);
    names.set(name, id);
    fresh.push(`<p188:author id="${id}" name="${escapeXml(name)}" initials="${escapeXml(initials(name))}" userId="${escapeXml(name)}" providerId="None"/>`);
    return id;
  };
  const guid = guidPool();
  for (const slide of slides) {
    if (slide.same && !rewriteAll) {
      for (const comment of slide.comments) for (const item of [comment, ...(comment.replies ?? [])]) guid(item.id, '');
      continue;
    }
    slide.parts.forEach((part) => removed.add(part.path));
  }
  removed.forEach((path) => {
    zip.remove(path);
    zip.remove(relsPathOf(path));
  });
  for (const slide of slides) {
    if (slide.same && !rewriteAll) continue;
    const rels = slide.rels.filter((item) => !isCommentRel(item));
    if (slide.comments.length) {
      const marked = withCreationId((await text(zip, slide.path)) ?? '', `${slide.sldId}:${slide.plan.slide.id}`);
      zip.file(slide.path, marked.xml);
      const anchor = { sldId: slide.sldId, cId: marked.id, doc: parseXml(marked.xml), size, plan: slide.plan };
      const name = `modernComment_${Number(slide.sldId).toString(16).toUpperCase()}_${Number(marked.id).toString(16).toUpperCase()}`;
      let path = `ppt/comments/${name}.xml`;
      for (let attempt = 2; zip.file(path); attempt += 1) path = `ppt/comments/${name}_${attempt}.xml`;
      zip.file(path, `${HEADER}<p188:cmLst ${NAMESPACES}>${slide.comments.map((comment) => commentXml(comment, anchor, authorOf, guid)).join('')}</p188:cmLst>`);
      added.set(path, COMMENT_TYPE);
      let number = rels.length + 1;
      while (rels.some((item) => item.id === `rId${number}`)) number += 1;
      rels.push({ id: `rId${number}`, type: `${MODERN_REL}/comments`, target: `/${path}`, external: false });
    }
    zip.file(relsPathOf(slide.path), relationshipsXml(rels));
  }

  const dropAuthors = (modern: boolean) => {
    const path = authorPath(modern);
    if (!path) return;
    zip.remove(path);
    zip.remove(relsPathOf(path));
    removed.add(path);
  };
  let kept = relationships;
  const dropRels = (modern: boolean) => {
    dropAuthors(modern);
    kept = kept.filter((item) => !isAuthorRel(item) || item.type.endsWith('/commentAuthors') === modern);
  };
  if (!wanted || rewriteAll) dropRels(false);
  if (!wanted) dropRels(true);
  if (fresh.length) {
    const path = authorPath(true);
    const xml = path && (await text(zip, path));
    if (xml && /<\/[\w]+:authorLst>\s*$/.test(xml)) {
      zip.file(path!, xml.replace(/<\/([\w]+):authorLst>\s*$/, (close) => `${fresh.map((item) => item.replace('<p188:author ', '<p188:author xmlns:p188="http://schemas.microsoft.com/office/powerpoint/2018/8/main" ')).join('')}${close}`));
    } else {
      if (path) dropRels(true);
      zip.file('ppt/authors.xml', `${HEADER}<p188:authorLst ${NAMESPACES}>${fresh.join('')}</p188:authorLst>`);
      removed.delete('ppt/authors.xml');
      added.set('ppt/authors.xml', AUTHOR_TYPE);
      let number = kept.length + 1;
      while (relationships.some((item) => item.id === `rId${number}`)) number += 1;
      kept = [...kept, { id: `rId${number}`, type: `${MODERN_REL}/authors`, target: 'authors.xml', external: false }];
      if (!types.includes('PartName="/ppt/authors.xml"')) types = types.replace('</Types>', `<Override PartName="/ppt/authors.xml" ContentType="${AUTHOR_TYPE}"/></Types>`);
    }
  }
  if (kept !== relationships) zip.file(relsPathOf(PRESENTATION), relationshipsXml(kept));
  for (const { tag, path } of overrides) if (removed.has(path)) types = types.replace(tag, '');
  for (const [path, type] of added) if (!types.includes(`PartName="/${path}"`)) types = types.replace('</Types>', `<Override PartName="/${path}" ContentType="${type}"/></Types>`);
  zip.file(TYPES, types);
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

export const hasComments = (presentation: PresentationData) => presentation.slides.some((slide) => slide.comments?.length);
