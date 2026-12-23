import type JSZip from 'jszip';
import { drawingShapes, type DrawingContext } from './docxDrawing';
import { DEFAULT_CLR_MAP, DEFAULT_THEME, parseTheme } from './drawingStyle';
import { imageToPng } from './imagePng';
import { parseXml } from './miniXml';
import { readRelationships } from './xlsxPreserve';

const EMU_PER_PX = 9525;
const DOCUMENT = 'word/document.xml';
const RELATIONSHIPS = 'word/_rels/document.xml.rels';
const IMAGE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image';
const PICTURE = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const BLOCK = /<mc:AlternateContent\b[^>]*>(?:(?!<mc:AlternateContent\b)[\s\S])*?<\/mc:AlternateContent>|<w:drawing\b[^>]*>(?:(?!<w:drawing\b)[\s\S])*?<\/w:drawing>/g;
const CHOICE = /<mc:Choice\b[^>]*>([\s\S]*?)<\/mc:Choice>/;

export const isRoundedText = (block: string) => /\bprst="roundRect"/.test(block) && block.includes('<w:txbxContent') && !block.includes('<wpg:');
export const squareCorners = (block: string) => block.replace(/<a:prstGeom\b[^>]*\bprst="roundRect"[^>]*?(?:\/>|>[\s\S]*?<\/a:prstGeom>)/g, '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom>');

export function asPicture(drawing: string, id: string, [left, top, width, height]: number[]): string {
  const emu = (value: number) => Math.round(value * EMU_PER_PX);
  const size = `cx="${emu(width)}" cy="${emu(height)}"`;
  const picture = `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="${PICTURE}"><pic:pic xmlns:pic="${PICTURE}"><pic:nvPicPr><pic:cNvPr id="0" name="${id}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:embed="${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext ${size}/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic>`;
  const shift = (axis: string, by: number) => (xml: string) => xml.replace(new RegExp(`(<wp:position${axis}\\b[^>]*>\\s*<wp:posOffset>)(-?\\d+)`), (_, before: string, offset: string) => `${before}${Number(offset) + emu(by)}`);
  return shift('V', top)(shift('H', left)(drawing))
    .replace(/<a:graphic\b[\s\S]*<\/a:graphic>/, () => picture)
    .replace(/<wp:extent\b[^>]*\/>/, `<wp:extent ${size}/>`);
}

async function contextOf(zip: JSZip): Promise<DrawingContext> {
  const theme = await zip.file('word/theme/theme1.xml')?.async('string');
  const media = new Map<string, string>();
  for (const { id, target } of readRelationships(await zip.file(RELATIONSHIPS)?.async('string'))) {
    const type = /\.(png|jpe?g|gif|bmp|webp)$/i.exec(target)?.[1].toLowerCase();
    const file = type && zip.file(target.startsWith('/') ? target.slice(1) : `word/${target}`);
    if (file) media.set(id, `data:image/${type === 'jpg' ? 'jpeg' : type};base64,${await file.async('base64')}`);
  }
  return { color: { theme: theme ? parseTheme(parseXml(theme)) : DEFAULT_THEME, clrMap: DEFAULT_CLR_MAP }, media: (id) => media.get(id), diagram: () => undefined, contentWidth: 600, marginLeft: 0 };
}

export async function flattenShapesForRtf(zip: JSZip): Promise<boolean> {
  const xml = await zip.file(DOCUMENT)?.async('string');
  if (!xml) return false;
  const root = /<w:document\b[^>]*>/.exec(xml)?.[0] ?? '';
  let context: DrawingContext | undefined;
  const pictures: { id: string; path: string }[] = [];
  const pieces: string[] = [];
  let copied = 0;
  for (const match of xml.matchAll(BLOCK)) {
    const [block] = match;
    const drawing = block.startsWith('<w:drawing') ? block : CHOICE.exec(block)?.[1];
    const preset = /<a:prstGeom\b[^>]*\bprst="(\w+)"/.exec(block)?.[1];
    let result = block;
    if (isRoundedText(block)) result = squareCorners(block);
    else if (drawing && (block.includes('<wpg:') || (block.includes('<w:txbxContent') && preset !== 'rect'))) {
      context ??= await contextOf(zip);
      const parsed = new DOMParser().parseFromString(`${root}${drawing}</w:document>`, 'application/xml').getElementsByTagNameNS('*', 'drawing')[0];
      const drawn = parsed && drawingShapes(parsed, context);
      const source = drawn && !drawn.texts.length ? /<img src="([^"]+)"/.exec(drawn.html)?.[1] : undefined;
      const view = source ? /viewBox="([^"]+)"/.exec(decodeURIComponent(source))?.[1].split(' ').map(Number) : undefined;
      const png = source && view ? await imageToPng(source, view[2], view[3]).catch(() => undefined) : undefined;
      if (png && view) {
        const id = `rtfShape${pictures.length + 1}`;
        const path = `media/${id}.png`;
        zip.file(`word/${path}`, png.slice(png.indexOf(',') + 1), { base64: true });
        pictures.push({ id, path });
        result = asPicture(drawing, id, view);
      }
    }
    pieces.push(xml.slice(copied, match.index), result);
    copied = match.index + block.length;
  }
  const flattened = pieces.join('') + xml.slice(copied);
  if (flattened === xml) return false;
  zip.file(DOCUMENT, flattened);
  if (pictures.length) {
    const relations = await zip.file(RELATIONSHIPS)?.async('string') ?? '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';
    const added = pictures.map(({ id, path }) => `<Relationship Id="${id}" Type="${IMAGE}" Target="${path}"/>`).join('');
    zip.file(RELATIONSHIPS, /<\/Relationships>/.test(relations) ? relations.replace('</Relationships>', `${added}</Relationships>`) : relations.replace(/\/>\s*$/, `>${added}</Relationships>`));
    const types = await zip.file('[Content_Types].xml')!.async('string');
    if (!/Extension="png"/i.test(types)) zip.file('[Content_Types].xml', types.replace(/(<Types\b[^>]*>)/, '$1<Default Extension="png" ContentType="image/png"/>'));
  }
  return true;
}
