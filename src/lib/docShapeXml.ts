import { BuilderElement, XmlComponent, type IContext, type IXmlableObject, type Paragraph, type Table } from 'docx';
import type { ShapeObject, ShapePlace, WordShape } from './docShapeBlocks';
import { CHART_LINK, DRAWING_LINK, type PlacedObject } from './docxObjects';
import { imageToPng } from './imagePng';
import { linkedPictureBytes, linkedPictureTarget } from './linkedPictures';
import { localName, type XmlNode } from './miniXml';

const EMU_PER_PX = 9525;
const BASE_LAYER = 251658240;
const SIDE_GAP = '91440';
const DRAWING = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const PICTURE = 'http://schemas.openxmlformats.org/drawingml/2006/picture';
const SHAPE_URI = 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape';
const GROUP_URI = 'http://schemas.microsoft.com/office/word/2010/wordprocessingGroup';
const CHART_URI = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
const DIAGRAM_URI = 'http://schemas.openxmlformats.org/drawingml/2006/diagram';
const RELATIONSHIPS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const SAFE_NAME = /^[a-zA-Z][\w]*(:[a-zA-Z][\w]*)?$/;
const IMAGE_TYPES: Record<string, 'png' | 'jpg' | 'gif' | 'bmp'> = { png: 'png', jpeg: 'jpg', jpg: 'jpg', gif: 'gif', bmp: 'bmp' };

type Content = (Paragraph | Table)[];
type Media = { type: 'png' | 'jpg' | 'gif' | 'bmp'; fileName: string; data: Uint8Array; transformation: { pixels: { x: number; y: number }; emus: { x: number; y: number } } };

let drawingId = 0;
let mediaId = 0;
let placedObjects: PlacedObject[] = [];
let linkedCount = 0;

export const restartShapeIds = () => {
  drawingId = 100000;
  mediaId = 0;
  placedObjects = [];
  linkedCount = 0;
};

export const placedShapeObjects = () => placedObjects;
export const linkedShapePictures = () => linkedCount;

const emu = (value: number) => String(Math.round(value * EMU_PER_PX));

function xml(name: string, attrs: Record<string, string> = {}, children: XmlComponent[] = []): XmlComponent {
  const entries = Object.entries(attrs).filter(([key]) => SAFE_NAME.test(key));
  return new BuilderElement({ name, children, ...(entries.length ? { attributes: Object.fromEntries(entries.map(([key, value]) => [key, { key, value }])) } : {}) }) as unknown as XmlComponent;
}

class TextElement extends XmlComponent {
  constructor(name: string, value: string) {
    super(name);
    (this as unknown as { root: unknown[] }).root.push(value);
  }
}

class ShapeRun extends XmlComponent {
  private readonly media: Media[];
  constructor(drawing: XmlComponent, requires: string | undefined, media: Media[]) {
    super('w:r');
    this.media = media;
    (this as unknown as { root: unknown[] }).root.push(!requires ? drawing : xml('mc:AlternateContent', {}, [xml('mc:Choice', { Requires: requires }, [drawing]), xml('mc:Fallback')]));
  }
  override prepForXml(context: IContext): IXmlableObject | undefined {
    for (const item of this.media) context.file.Media.addImage(item.fileName, item as never);
    return super.prepForXml(context);
  }
}

async function mediaFrom(source: string): Promise<Media | undefined> {
  const linked = linkedPictureTarget({ src: source });
  if (linked) {
    mediaId += 1;
    linkedCount += 1;
    return { type: 'png', fileName: `word-shape-${mediaId}.png`, data: linkedPictureBytes(linked), transformation: { pixels: { x: 1, y: 1 }, emus: { x: EMU_PER_PX, y: EMU_PER_PX } } };
  }
  let match = /^data:image\/([\w.+-]+);base64,(.*)$/s.exec(source);
  if (!match || !IMAGE_TYPES[match[1].toLowerCase()]) match = /^data:image\/([\w.+-]+);base64,(.*)$/s.exec(await imageToPng(source, 0, 0).catch(() => ''));
  const type = match && IMAGE_TYPES[match[1].toLowerCase()];
  if (!match || !type) return undefined;
  mediaId += 1;
  return { type, fileName: `word-shape-${mediaId}.${type}`, data: Uint8Array.from(atob(match[2]), (char) => char.charCodeAt(0)), transformation: { pixels: { x: 1, y: 1 }, emus: { x: EMU_PER_PX, y: EMU_PER_PX } } };
}

function objectGraphic(object: ShapeObject): XmlComponent {
  const order = placedObjects.length + 1;
  const ids = Object.fromEntries(object.links.filter((link) => link.name !== DRAWING_LINK).map((link, index) => [link.name, `rIdObject${order}x${index + 1}`]));
  placedObjects.push({ object, ids });
  const chart = object.kind === 'chart';
  const uri = chart ? CHART_URI : DIAGRAM_URI;
  const reference = xml(chart ? 'c:chart' : 'dgm:relIds', { [chart ? 'xmlns:c' : 'xmlns:dgm']: uri, 'xmlns:r': RELATIONSHIPS, ...(chart ? { [CHART_LINK]: ids[CHART_LINK] } : ids) });
  return xml('a:graphic', { 'xmlns:a': DRAWING }, [xml('a:graphicData', { uri }, [reference])]);
}

export async function shapeRun(shape: WordShape, textOf: (member: number) => Content | undefined): Promise<XmlComponent> {
  const media: Media[] = [];
  const pictures = new Map<string, string>();

  const drawingNode = async (node: XmlNode): Promise<XmlComponent[]> => {
    if (!SAFE_NAME.test(node.name)) return [];
    const attrs = { ...node.attrs };
    if (attrs['r:embed']) {
      const known = pictures.get(attrs['r:embed']);
      const added = known ? undefined : await mediaFrom(attrs['r:embed']);
      if (added) media.push(added);
      const reference = known ?? (added ? `rId{${added.fileName}}` : '');
      if (!reference) return [];
      pictures.set(attrs['r:embed'], reference);
      attrs['r:embed'] = reference;
    }
    return [xml(node.name, attrs, await each(node.children))];
  };
  const each = async (nodes: XmlNode[]) => {
    const out: XmlComponent[] = [];
    for (const node of nodes) out.push(...(await drawingNode(node)));
    return out;
  };
  const partOf = (node: XmlNode, name: string) => node.children.find((item) => localName(item.name) === name);
  const namedPart = (name: string) => {
    drawingId += 1;
    return xml(name, { id: String(drawingId), name: `Shape ${drawingId}` });
  };
  const fitted = (node: XmlNode | undefined): XmlNode[] => {
    const children = node?.children ?? [];
    const xfrm = children.find((item) => item.name === 'a:xfrm');
    const own = { ...xfrm?.attrs };
    const box: XmlNode[] = [{ name: 'a:off', attrs: { x: '0', y: '0' }, children: [], text: '' }, { name: 'a:ext', attrs: { cx: emu(shape.width), cy: emu(shape.height) }, children: [], text: '' }];
    return [{ name: 'a:xfrm', attrs: own, children: [...box, ...(xfrm?.children ?? []).filter((item) => /^a:ch(Off|Ext)$/.test(item.name))], text: '' }, ...children.filter((item) => item !== xfrm)];
  };

  const member = async (node: XmlNode, root: boolean): Promise<XmlComponent[]> => {
    if (node.name === 'wgp' || node.name === 'grpSp') {
      const properties = partOf(node, 'grpSpPr');
      const children: XmlComponent[] = [];
      for (const item of node.children) if (item !== properties) children.push(...(await member(item, false)));
      const own = xml('wpg:grpSpPr', {}, await each(root ? fitted(properties) : properties?.children ?? []));
      return [root ? xml('wpg:wgp', {}, [xml('wpg:cNvGrpSpPr'), own, ...children]) : xml('wpg:grpSp', {}, [namedPart('wpg:cNvPr'), xml('wpg:cNvGrpSpPr'), own, ...children])];
    }
    if (node.name === 'graphicFrame') {
      const object = shape.objects?.[node.attrs.object];
      const place = partOf(node, 'xfrm');
      if (!object || !place) return [];
      return [xml('wpg:graphicFrame', {}, [namedPart('wpg:cNvPr'), xml('wpg:cNvFrPr'), xml('wpg:xfrm', place.attrs, await each(place.children)), objectGraphic(object)])];
    }
    const properties = partOf(node, 'spPr');
    if (node.name === 'pic') {
      const parts = partOf(node, 'blipFill')?.children ?? [];
      const fill = await each(parts);
      if (fill.length < parts.length) return [];
      return [xml('pic:pic', { 'xmlns:pic': PICTURE }, [xml('pic:nvPicPr', {}, [namedPart('pic:cNvPr'), xml('pic:cNvPicPr')]), xml('pic:blipFill', {}, fill), xml('pic:spPr', {}, await each(properties?.children ?? []))])];
    }
    if (node.name !== 'wsp') return [];
    const font = partOf(node, 'style')?.children ?? [];
    const zero = (name: string) => xml(name, { idx: '0' }, [xml('a:srgbClr', { val: '000000' })]);
    const text = node.attrs.member ? textOf(Number(node.attrs.member)) : undefined;
    const body = partOf(node, 'bodyPr');
    return [xml('wps:wsp', {}, [
      ...(root ? [] : [namedPart('wps:cNvPr')]),
      xml(node.attrs.connector && !text ? 'wps:cNvCnPr' : 'wps:cNvSpPr'),
      xml('wps:spPr', {}, await each(root ? fitted(properties) : properties?.children ?? [])),
      ...(font.length ? [xml('wps:style', {}, [zero('a:lnRef'), zero('a:fillRef'), zero('a:effectRef'), ...(await each(font))])] : []),
      ...(text?.length ? [xml('wps:txbx', {}, [xml('w:txbxContent', {}, text as unknown as XmlComponent[])])] : []),
      xml('wps:bodyPr', body?.attrs, await each(body?.children ?? [])),
    ])];
  };

  const group = shape.tree.name === 'wgp';
  const alone = shape.tree.name === 'graphicFrame' ? shape.objects?.[shape.tree.attrs.object] : undefined;
  const graphic = alone ? objectGraphic(alone) : xml('a:graphic', { 'xmlns:a': DRAWING }, [xml('a:graphicData', { uri: group ? GROUP_URI : SHAPE_URI }, await member(shape.tree, true))]);
  drawingId += 1;
  const info = xml('wp:docPr', { id: String(drawingId), name: shape.name || `Shape ${drawingId}`, ...(shape.alt ? { descr: shape.alt } : {}) });
  return new ShapeRun(xml('w:drawing', {}, [holder(shape, [info, xml('wp:cNvGraphicFramePr'), graphic])]), alone ? undefined : group ? 'wpg' : 'wps', media);
}

const plainNode = (node: XmlNode): XmlComponent => (node.name === 'posOffset' || node.name === 'align' ? new TextElement(`wp:${node.name}`, node.text) : xml(`wp:${node.name}`, node.attrs, node.children.map(plainNode)));

function holder(shape: WordShape, parts: XmlComponent[]): XmlComponent {
  const { place } = shape;
  const size = [xml('wp:extent', { cx: emu(shape.width), cy: emu(shape.height) }), xml('wp:effectExtent', { l: '0', t: '0', r: '0', b: '0' })];
  const floating = place.wrap || place.anchor;
  if (!floating) return xml('wp:inline', { distT: '0', distB: '0', distL: '0', distR: '0' }, [...size, ...parts]);
  const known = place.anchor;
  const pick = (test: RegExp) => (known?.children ?? []).filter((item) => test.test(item.name)).map(plainNode);
  const attrs = known?.attrs ?? movedAttributes(place);
  const simple = pick(/^simplePos$/);
  return xml('wp:anchor', { simplePos: '0', relativeHeight: String(BASE_LAYER), behindDoc: '0', locked: '0', layoutInCell: '1', allowOverlap: '1', ...attrs }, [
    ...(simple.length ? simple : [xml('wp:simplePos', { x: '0', y: '0' })]),
    ...(known ? pick(/^positionH$/) : [xml('wp:positionH', { relativeFrom: place.align === 'right' && place.wrap === 'square' ? 'rightMargin' : 'column' }, [new TextElement('wp:posOffset', emu(place.offsetX - (place.align === 'right' && place.wrap === 'square' ? shape.width : 0)))])]),
    ...(known ? pick(/^positionV$/) : [xml('wp:positionV', { relativeFrom: 'paragraph' }, [new TextElement('wp:posOffset', emu(place.offsetY))])]),
    ...size,
    ...(known && pick(/^wrap/).length ? pick(/^wrap/) : [place.wrap === 'square' ? xml('wp:wrapSquare', { wrapText: 'bothSides' }) : place.wrap === 'topBottom' ? xml('wp:wrapTopAndBottom') : xml('wp:wrapNone')]),
    ...parts,
  ]);
}

function movedAttributes(place: ShapePlace): Record<string, string> {
  const gap = place.wrap === 'square' ? SIDE_GAP : '0';
  return { distT: '0', distB: '0', distL: gap, distR: gap, relativeHeight: String(BASE_LAYER + place.zIndex * 1024), behindDoc: place.wrap === 'behind' ? '1' : '0' };
}
