import type JSZip from 'jszip';
import { missingImageSrc } from '../editors/doc/safeUrl';

const SVG_PREFIX = 'data:image/svg+xml;charset=utf-8,';
const LINK_ATTRIBUTE = 'data-linked-picture';
const LINK_MARK = 'office23-linked-picture:';
const IMAGE_TYPE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image';

const escapeAttribute = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function linkedPictureSrc(target: string, alt: string, width: number, height: number): string {
  const svg = decodeURIComponent(missingImageSrc(target.replaceAll('\\', '/'), alt, width, height).slice(SVG_PREFIX.length));
  return SVG_PREFIX + encodeURIComponent(svg.replace('<svg ', () => `<svg ${LINK_ATTRIBUTE}="${encodeURIComponent(target)}" `));
}

export function linkedPictureTarget(attrs: { linkedPicture?: unknown; src?: unknown } | undefined): string {
  if (typeof attrs?.linkedPicture === 'string') return attrs.linkedPicture;
  const src = String(attrs?.src ?? '');
  if (!src.startsWith(SVG_PREFIX) || !src.includes(LINK_ATTRIBUTE)) return '';
  try {
    return decodeURIComponent(new RegExp(`^<svg ${LINK_ATTRIBUTE}="([^"]*)"`).exec(decodeURIComponent(src.slice(SVG_PREFIX.length)))?.[1] ?? '');
  } catch {
    return '';
  }
}

export const linkedPictureBytes = (target: string) => new TextEncoder().encode(LINK_MARK + target);

export async function linkPictures(zip: JSZip): Promise<void> {
  const targets = new Map<string, string>();
  for (const file of zip.file(/^word\/media\//)) {
    const bytes = await file.async('uint8array');
    const text = new TextDecoder().decode(bytes.subarray(0, 8192));
    if (text.startsWith(LINK_MARK)) targets.set(file.name.slice('word/'.length), new TextDecoder().decode(bytes).slice(LINK_MARK.length));
  }
  if (!targets.size) return;
  for (const relationships of zip.file(/^word\/_rels\/[^/]+\.rels$/)) {
    const ids = new Set<string>();
    const xml = (await relationships.async('string')).replace(/<Relationship\b[^>]*\/>/g, (tag) => {
      const target = targets.get(/\bTarget="([^"]*)"/.exec(tag)?.[1] ?? '');
      const id = /\bId="([^"]*)"/.exec(tag)?.[1];
      if (target === undefined || !id) return tag;
      ids.add(id);
      return `<Relationship Id="${id}" Type="${IMAGE_TYPE}" Target="${escapeAttribute(target)}" TargetMode="External"/>`;
    });
    if (!ids.size) continue;
    zip.file(relationships.name, xml);
    const part = relationships.name.replace('_rels/', '').replace(/\.rels$/, '');
    const content = await zip.file(part)?.async('string');
    if (content) zip.file(part, content.replace(/\br:embed="([^"]+)"/g, (whole, id: string) => (ids.has(id) ? `r:link="${id}"` : whole)));
  }
  for (const path of targets.keys()) zip.remove(`word/${path}`);
}

export function linkedPictureRatio(src: string): number {
  if (!src.startsWith(SVG_PREFIX)) return 0;
  const [, width, height] = /\bwidth="(\d+)" height="(\d+)"/.exec(decodeURIComponent(src.slice(SVG_PREFIX.length))) ?? [];
  return Number(height) / Number(width) || 0;
}
