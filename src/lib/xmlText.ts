import type JSZip from 'jszip';

const FORBIDDEN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/;
const FORBIDDEN_ALL = new RegExp(FORBIDDEN.source, 'g');

export const xmlSafeText = (value: string) => (FORBIDDEN.test(value) ? value.replace(FORBIDDEN_ALL, '') : value);

export function xmlSafeStrings<T>(value: T): T {
  if (typeof value === 'string') return xmlSafeText(value) as T;
  if (!value || typeof value !== 'object' || ArrayBuffer.isView(value) || value instanceof ArrayBuffer) return value;
  if (Array.isArray(value)) {
    const items = value.map(xmlSafeStrings);
    return items.some((item, index) => item !== value[index]) ? (items as T) : value;
  }
  let copy: Record<string, unknown> | undefined;
  for (const [key, item] of Object.entries(value)) {
    const safe = xmlSafeStrings(item);
    if (safe === item) continue;
    copy ??= { ...value } as Record<string, unknown>;
    copy[key] = safe;
  }
  return (copy as T | undefined) ?? value;
}

export async function cleanXmlParts(zip: JSZip): Promise<void> {
  for (const part of zip.file(/\.(?:xml|rels)$/)) {
    const xml = await part.async('string');
    const safe = xmlSafeText(xml);
    if (safe !== xml) zip.file(part.name, safe);
  }
}
