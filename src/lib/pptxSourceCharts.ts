import JSZip from 'jszip';
import type { PresentationData, SlideElement } from './slideTypes';
import { contentSignature } from './sourceFiles';
import { PartCopier, attribute, mergeContentTypes, readRelationships, relationshipsXml, relsPathOf, resolveTarget } from './xlsxPreserve';

const TYPES = '[Content_Types].xml';
const PRESENTATION = 'ppt/presentation.xml';
const GRAPHIC_FRAMES = /<p:graphicFrame\b[^>]*>[\s\S]*?<\/p:graphicFrame>/g;
const MAPPED_COLORS: Record<string, string> = { tx1: 'dk1', tx2: 'dk2', bg1: 'lt1', bg2: 'lt2' };

const read = async (zip: JSZip, path: string) => (await zip.file(path)?.async('string')) ?? '';
const relationsOf = async (zip: JSZip, path: string) => readRelationships(await read(zip, relsPathOf(path)));
const targetOf = async (zip: JSZip, path: string, kind: string) => {
  const relation = (await relationsOf(zip, path)).find((item) => item.type.endsWith(`/${kind}`));
  return relation ? resolveTarget(path, relation.target) : '';
};

const chartSignature = (element: SlideElement) =>
  contentSignature(Object.fromEntries(Object.entries(element).filter(([key, value]) => key.startsWith('chart') && value !== undefined).sort(([a], [b]) => (a < b ? -1 : 1))));

async function slidePaths(zip: JSZip) {
  const targets = new Map((await relationsOf(zip, PRESENTATION)).map((item) => [item.id, resolveTarget(PRESENTATION, item.target)]));
  return [...(await read(zip, PRESENTATION)).matchAll(/<p:sldId\b[^>]*>/g)].map(([tag]) => targets.get(attribute(tag, 'r:id')) ?? '');
}

async function chartRelation(zip: JSZip, slidePath: string, shapeId: number) {
  const frame = (await read(zip, slidePath)).match(GRAPHIC_FRAMES)?.find((xml) => Number(/<p:cNvPr\b[^>]*\bid="(\d+)"/.exec(xml)?.[1]) === shapeId);
  const id = /<c:chart\b[^>]*\br:id="([^"]+)"/.exec(frame ?? '')?.[1];
  return id ? (await relationsOf(zip, slidePath)).find((item) => item.id === id && !item.external) : undefined;
}

async function themeColors(zip: JSZip, slidePath: string) {
  const master = await targetOf(zip, await targetOf(zip, slidePath, 'slideLayout'), 'slideMaster');
  const map = /<p:clrMap\b[^>]*>/.exec(await read(zip, master))?.[0] ?? '';
  const scheme = /<a:clrScheme\b[\s\S]*?<\/a:clrScheme>/.exec(await read(zip, await targetOf(zip, master, 'theme')))?.[0] ?? '';
  return (name: string) => {
    const slot = attribute(map, name) || MAPPED_COLORS[name] || name;
    const own = new RegExp(`<a:${slot}>([\\s\\S]*?)</a:${slot}>`).exec(scheme)?.[1] ?? '';
    return /<a:srgbClr\b[^>]*\bval="([0-9A-Fa-f]{6})"/.exec(own)?.[1] ?? /\blastClr="([0-9A-Fa-f]{6})"/.exec(own)?.[1];
  };
}

function withFixedColors(xml: string, colorOf: (name: string) => string | undefined) {
  return xml
    .replace(/<a:schemeClr\b([^>]*?)\/>/g, (tag, attributes: string) => {
      const color = colorOf(attribute(attributes, 'val'));
      return color ? `<a:srgbClr val="${color}"/>` : tag;
    })
    .replace(/<a:schemeClr\b([^>]*[^/>])>([\s\S]*?)<\/a:schemeClr>/g, (tag, attributes: string, inner: string) => {
      const color = colorOf(attribute(attributes, 'val'));
      return color ? `<a:srgbClr val="${color}">${inner}</a:srgbClr>` : tag;
    });
}

export async function keepSourceCharts(original: Uint8Array, generated: Uint8Array, presentation: PresentationData, builtSlides: number[], shapeOf: (slideId: string, elementId: string) => number | undefined): Promise<Uint8Array> {
  const wanted = builtSlides.flatMap((index) => presentation.slides[index].elements
    .filter((element) => element.type === 'chart' && element.sourceShapeId)
    .map((element) => ({ index, element })));
  if (!wanted.length) return generated;
  const { importFromPptx } = await import('./pptxImport');
  const before = await importFromPptx(original.slice().buffer as ArrayBuffer, 'source');
  const known = before.slides.flatMap((slide, index) => slide.elements
    .filter((element) => element.type === 'chart' && element.sourceShapeId)
    .map((element) => ({ index, shapeId: element.sourceShapeId!, signature: chartSignature(element) })));
  const source = await JSZip.loadAsync(original);
  const output = await JSZip.loadAsync(generated);
  const [sourceSlides, outputSlides] = [await slidePaths(source), await slidePaths(output)];
  const copier = new PartCopier(source, output, await read(source, TYPES));
  let changed = false;
  for (const { index, element } of wanted) {
    const signature = chartSignature(element);
    const matches = known.filter((item) => item.shapeId === element.sourceShapeId && item.signature === signature);
    const origin = matches.find((item) => item.index === index) ?? matches[0];
    const shapeId = shapeOf(presentation.slides[index].id, element.id);
    if (!origin || !shapeId) continue;
    const [from, to] = [await chartRelation(source, sourceSlides[origin.index], origin.shapeId), await chartRelation(output, outputSlides[index], shapeId)];
    if (!from || !to) continue;
    const colorOf = await themeColors(source, sourceSlides[origin.index]);
    copier.transform = (path, xml) => (/\/charts\/[^/]*\.xml$/.test(path) ? withFixedColors(xml, colorOf) : xml);
    const copied = await copier.copy(resolveTarget(sourceSlides[origin.index], from.target));
    if (!copied) continue;
    const relations = await relationsOf(output, outputSlides[index]);
    output.file(relsPathOf(outputSlides[index]), relationshipsXml(relations.map((item) => (item.id === to.id ? { ...item, target: `/${copied}` } : item))));
    changed = true;
  }
  if (!changed) return generated;
  output.file(TYPES, mergeContentTypes(await read(output, TYPES), copier));
  return output.generateAsync({ type: 'uint8array' });
}
