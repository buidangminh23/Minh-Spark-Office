import type JSZip from 'jszip';

export type PictureLook = { left: number; top: number; right: number; bottom: number; rotate: number; flipH: boolean; flipV: boolean; aspect?: number; tile?: { width: number; height: number } };
export type PictureData = { bytes: Uint8Array; mime: string };
export type PicturePainter = (picture: PictureData, look: PictureLook) => Promise<PictureData>;

const RELATIONSHIPS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const IMAGE_RELATION = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image';
const ANGLE_UNITS = 60_000;
const VML_FRACTION = 65_536;
const EMU_PER_PIXEL = 9_525;
const TILE_TOLERANCE = 1.01;
const UNREADABLE = 'application/octet-stream';
const MAX_SIDE = 8_192;
const MAX_PIXELS = 40_000_000;
const JPEG_QUALITY = 0.92;
const MIMES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', svg: 'image/svg+xml' };
const CHANGED = /<(?:\w+:)?srcRect\s[^>]*\b[ltrb]="|<(?:\w+:)?xfrm\s[^>]*\b(?:rot|flipH|flipV)="|<(?:\w+:)?fillRect\s[^>]*="-|<(?:\w+:)?tile\b|\bcrop(?:left|top|right|bottom)="|\bstyle="[^"]*\b(?:rotation|flip)\s*:/;
const PICTURE = /<(?:\w+:)?(?:blipFill|imagedata)\b/;

const elements = (root: Element, name: string) => Array.from(root.getElementsByTagNameNS('*', name));
const child = (element: Element | undefined, name: string) => (element ? Array.from(element.childNodes).find((node): node is Element => node.nodeType === 1 && (node as Element).localName === name) : undefined);
const relationId = (element: Element, name: string) => Array.from(element.attributes).find((attribute) => attribute.localName === name && attribute.name !== name);
const clamp = (value: number) => (Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0);
const flag = (value: string | null | undefined) => value === '1' || value === 'true';
const turned = (angle: number) => ((angle % 360) + 360) % 360;
const isChanged = (look: PictureLook) => !!(look.left || look.top || look.right || look.bottom || look.rotate || look.flipH || look.flipV || look.tile);

type Turn = Pick<PictureLook, 'rotate' | 'flipH' | 'flipV'>;
const UPRIGHT: Turn = { rotate: 0, flipH: false, flipV: false };

function within(outer: Turn, inner: Turn): Turn {
  const mirrored = outer.flipH !== outer.flipV;
  return { rotate: turned(outer.rotate + (mirrored ? -inner.rotate : inner.rotate)), flipH: outer.flipH !== inner.flipH, flipV: outer.flipV !== inner.flipV };
}

function* ancestors(element: Element): Generator<Element> {
  for (let node = element.parentNode as Element | null; node && node.nodeType === 1; node = node.parentNode as Element | null) yield node;
}

const frameTurn = (frame: Element | undefined): Turn => ({
  rotate: turned((Number(frame?.getAttribute('rot')) || 0) / ANGLE_UNITS),
  flipH: flag(frame?.getAttribute('flipH')), flipV: flag(frame?.getAttribute('flipV')),
});

function frameStretch(frame: Element | undefined): number {
  const [outer, inner] = ['ext', 'chExt'].map((name) => child(frame, name)).map((size) => Number(size?.getAttribute('cy')) / Number(size?.getAttribute('cx')));
  return outer > 0 && inner > 0 && Number.isFinite(outer / inner) ? outer / inner : 1;
}

function drawingLook(fill: Element): PictureLook {
  const holder = fill.parentNode as Element;
  const own = holder.localName === 'grpSpPr' ? undefined : child(holder.localName === 'spPr' ? holder : child(holder, 'spPr'), 'xfrm');
  const extent = child(own, 'ext');
  const percent = (value: string | null | undefined) => (parseFloat(value ?? '') || 0) / (value?.endsWith('%') ? 100 : 100_000);
  const sides = (element: Element | undefined) => ['l', 't', 'r', 'b'].map((name) => percent(element?.getAttribute(name)));
  const crop = sides(child(fill, 'srcRect')).map(clamp);
  const place = sides(child(child(fill, 'stretch'), 'fillRect'));
  const [left, top, right, bottom] = crop.map((side, index) => {
    const opposite = (index + 2) % 4;
    return clamp(side + (1 - side - crop[opposite]) * Math.max(0, -place[index]) / Math.max(Number.EPSILON, 1 - place[index] - place[opposite]));
  });
  let turn = frameTurn(own);
  let aspect = Number(extent?.getAttribute('cy')) / Number(extent?.getAttribute('cx'));
  for (const group of ancestors(fill)) {
    if (!/^(?:grpSp|wgp)$/.test(group.localName)) continue;
    const frame = child(child(group, 'grpSpPr'), 'xfrm');
    turn = within(frameTurn(frame), turn);
    aspect *= frameStretch(frame);
  }
  const tile = child(fill, 'tile');
  const scale = (name: string) => percent(tile?.getAttribute(name)) || 1;
  return {
    left, top, right, bottom,
    ...(/^(?:0|false)$/.test(fill.getAttribute('rotWithShape') ?? '') && holder.localName !== 'pic' ? UPRIGHT : turn),
    ...(aspect > 0 && Number.isFinite(aspect) ? { aspect } : {}),
    ...(tile && extent ? { tile: { width: Number(extent.getAttribute('cx')) / EMU_PER_PIXEL / scale('sx'), height: Number(extent.getAttribute('cy')) / EMU_PER_PIXEL / scale('sy') } } : {}),
  };
}

function styleTurn(element: Element | null): Turn {
  const style = element?.getAttribute?.('style') ?? '';
  const angle = /(?:^|;)\s*rotation\s*:\s*(-?[\d.]+)(fd)?/i.exec(style);
  const flip = /(?:^|;)\s*flip\s*:\s*([xy ]+)/i.exec(style)?.[1].toLowerCase() ?? '';
  return { rotate: turned(Number(angle?.[1] ?? 0) / (angle?.[2] ? VML_FRACTION : 1)), flipH: flip.includes('x'), flipV: flip.includes('y') };
}

function vmlLook(image: Element): PictureLook {
  const shape = image.parentNode as Element | null;
  const style = shape?.getAttribute?.('style') ?? '';
  const side = (name: string) => {
    const value = image.getAttribute(`crop${name}`) ?? '';
    return clamp(parseFloat(value) / (/f$/i.test(value) ? VML_FRACTION : value.endsWith('%') ? 100 : 1));
  };
  const [width, height] = ['width', 'height'].map((name) => new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([\\d.]+)([a-z]*)`, 'i').exec(style));
  const aspect = width && height && width[2] === height[2] ? Number(height[1]) / Number(width[1]) : 0;
  let turn = styleTurn(shape);
  if (shape) for (const group of ancestors(shape)) if (group.localName === 'group') turn = within(styleTurn(group), turn);
  return { left: side('left'), top: side('top'), right: side('right'), bottom: side('bottom'), ...turn, ...(aspect > 0 && Number.isFinite(aspect) ? { aspect } : {}) };
}

async function loadPicture({ bytes, mime }: PictureData): Promise<{ source: CanvasImageSource; width: number; height: number; close: () => void }> {
  const blob = new Blob([bytes as BlobPart], { type: mime });
  if (mime !== 'image/svg+xml') {
    const bitmap = await createImageBitmap(blob);
    return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
  }
  const url = URL.createObjectURL(blob);
  const image = new Image();
  image.src = url;
  await image.decode();
  return { source: image, width: image.naturalWidth, height: image.naturalHeight, close: () => URL.revokeObjectURL(url) };
}

export function pictureGeometry(width: number, height: number, look: PictureLook) {
  const x = Math.min(width - 1, Math.round(width * look.left));
  const y = Math.min(height - 1, Math.round(height * look.top));
  const cropWidth = Math.max(1, Math.round(width * (1 - look.right)) - x);
  const cropHeight = Math.max(1, Math.round(height * (1 - look.bottom)) - y);
  const upright = look.rotate % 90 === 0;
  const drawnHeight = !upright && look.aspect ? cropWidth * look.aspect : cropHeight;
  const angle = (look.rotate * Math.PI) / 180;
  const [sin, cos] = [Math.abs(Math.sin(angle)), Math.abs(Math.cos(angle))];
  const box = { width: cropWidth * cos + drawnHeight * sin, height: cropWidth * sin + drawnHeight * cos };
  const scale = Math.min(1, MAX_SIDE / box.width, MAX_SIDE / box.height, Math.sqrt(MAX_PIXELS / (box.width * box.height)));
  return { x, y, cropWidth, cropHeight, drawnWidth: cropWidth * scale, drawnHeight: drawnHeight * scale, width: Math.max(1, Math.round(box.width * scale)), height: Math.max(1, Math.round(box.height * scale)), angle, upright };
}

export const readsInBrowser = (mime: string) => Object.values(MIMES).includes(mime);

export const paintPicture: PicturePainter = async (picture, look) => {
  const { source, width, height, close } = await loadPicture(picture);
  try {
    if (look.tile && (width > look.tile.width * TILE_TOLERANCE || height > look.tile.height * TILE_TOLERANCE)) throw new Error('The shape shows only a part of its picture tile.');
    const place = pictureGeometry(width, height, look);
    const canvas = document.createElement('canvas');
    canvas.width = place.width;
    canvas.height = place.height;
    const context = canvas.getContext('2d');
    if (!context) throw new Error('The picture canvas is unavailable.');
    context.translate(place.width / 2, place.height / 2);
    context.rotate(place.angle);
    context.scale(look.flipH ? -1 : 1, look.flipV ? -1 : 1);
    context.drawImage(source, place.x, place.y, place.cropWidth, place.cropHeight, -place.drawnWidth / 2, -place.drawnHeight / 2, place.drawnWidth, place.drawnHeight);
    const mime = picture.mime === 'image/jpeg' && place.upright ? 'image/jpeg' : 'image/png';
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, mime, JPEG_QUALITY));
    if (!blob) throw new Error('The picture could not be encoded.');
    return { bytes: new Uint8Array(await blob.arrayBuffer()), mime };
  } finally { close(); }
};

function resolvedPath(partPath: string, target: string) {
  const parts = target.startsWith('/') ? [] : partPath.split('/').slice(0, -1);
  for (const segment of target.split('/')) {
    if (segment === '..') parts.pop();
    else if (segment && segment !== '.') parts.push(segment);
  }
  return parts.join('/');
}

function hasFallback(node: Element) {
  return Array.from(ancestors(node)).some((outer) => outer.localName === 'Choice' && !!child(outer.parentNode as Element, 'Fallback'));
}

function resizeAnchor(picture: Element, { rotate }: PictureLook) {
  let anchor = picture.parentNode as Element | null;
  while (anchor && !/^(?:oneCell|absolute)Anchor$/.test(anchor.localName ?? '')) anchor = anchor.parentNode as Element | null;
  const size = child(anchor ?? undefined, 'ext');
  const extent = child(child(child(picture, 'spPr'), 'xfrm'), 'ext');
  const [width, height] = [Number(extent?.getAttribute('cx')), Number(extent?.getAttribute('cy'))];
  if (!size || !(width > 0) || !(height > 0)) return;
  const angle = (rotate * Math.PI) / 180;
  const [sin, cos] = [Math.abs(Math.sin(angle)), Math.abs(Math.cos(angle))];
  size.setAttribute('cx', String(Math.round(width * cos + height * sin)));
  size.setAttribute('cy', String(Math.round(width * sin + height * cos)));
}

export async function applyPictureLooks(zip: JSZip, partPath: string, paint: PicturePainter = paintPicture): Promise<{ changed: boolean; lost: number }> {
  const source = await zip.file(partPath)?.async('string');
  if (!source || !PICTURE.test(source) || !CHANGED.test(source)) return { changed: false, lost: 0 };
  const relationsPath = partPath.replace(/([^/]+)$/, '_rels/$1.rels');
  const relationsXml = await zip.file(relationsPath)?.async('string');
  if (!relationsXml) return { changed: false, lost: 0 };
  const parse = (xml: string) => new DOMParser().parseFromString(xml, 'application/xml');
  const [document, relations] = [parse(source), parse(relationsXml)];
  const targets = new Map(elements(relations.documentElement, 'Relationship').filter((relation) => relation.getAttribute('TargetMode') !== 'External').map((relation) => [relation.getAttribute('Id') ?? '', resolvedPath(partPath, relation.getAttribute('Target') ?? '')]));
  const painted = new Map<string, Promise<string | undefined>>();
  let count = 0;
  let lost = 0;
  const pictureFor = async (path: string, mime: string, look: PictureLook) => {
    try {
      const picture = await paint({ bytes: await zip.file(path)!.async('uint8array'), mime }, look);
      let id: string;
      let name: string;
      do {
        count += 1;
        id = `office23Picture${count}`;
        name = `${partPath.split('/')[0]}/media/${partPath.split('/').pop()!.replace(/\W/g, '-')}-picture${count}.${picture.mime === 'image/jpeg' ? 'jpeg' : 'png'}`;
      } while (targets.has(id) || zip.file(name));
      zip.file(name, picture.bytes);
      const relation = relations.createElementNS(RELATIONSHIPS, 'Relationship');
      for (const [key, value] of Object.entries({ Id: id, Type: IMAGE_RELATION, Target: `/${name}` })) relation.setAttribute(key, value);
      relations.documentElement.appendChild(relation);
      return id;
    } catch (error) {
      console.warn('A cropped or rotated picture could not be redrawn:', error);
      return undefined;
    }
  };
  const pictures = [
    ...elements(document.documentElement, 'blipFill').flatMap((node) => {
      const blip = child(node, 'blip');
      const reference = blip && relationId(blip, 'embed');
      return reference ? [{ node, holder: blip, reference, look: drawingLook(node) }] : [];
    }),
    ...elements(document.documentElement, 'imagedata').flatMap((node) => {
      const reference = relationId(node, 'id') ?? relationId(node, 'relid');
      return reference ? [{ node, holder: node, reference, look: vmlLook(node) }] : [];
    }),
  ];
  let changed = false;
  for (const { node, holder, reference, look } of pictures) {
    const path = targets.get(reference.value);
    if (!path || !zip.file(path) || !isChanged(look)) continue;
    const mime = MIMES[path.split('.').pop()!.toLowerCase()] ?? UNREADABLE;
    changed = true;
    const key = `${path}|${JSON.stringify(look)}`;
    if (!painted.has(key)) painted.set(key, pictureFor(path, mime, look));
    const id = await painted.get(key);
    if (id) reference.value = id;
    else {
      if (!hasFallback(node)) lost += 1;
      holder.removeAttributeNode(reference);
    }
    const extension = child(holder, 'extLst');
    if (extension) holder.removeChild(extension);
    if (holder === node) {
      for (const side of ['left', 'top', 'right', 'bottom']) node.removeAttribute(`crop${side}`);
      const shape = node.parentNode as Element | null;
      const style = shape?.getAttribute?.('style');
      if (style) shape!.setAttribute('style', style.replace(/(^|;)\s*(?:rotation|flip)\s*:[^;]*/gi, '$1'));
      continue;
    }
    for (const name of ['srcRect', 'tile']) {
      const setting = child(node, name);
      if (setting) node.removeChild(setting);
    }
    const place = child(child(node, 'stretch'), 'fillRect');
    for (const side of ['l', 't', 'r', 'b']) place?.removeAttribute(side);
    const picture = node.parentNode as Element;
    if (picture.localName !== 'pic') continue;
    if (look.rotate) resizeAnchor(picture, look);
    const frame = child(child(picture, 'spPr'), 'xfrm');
    for (const name of ['rot', 'flipH', 'flipV']) frame?.removeAttribute(name);
  }
  if (!changed) return { changed, lost };
  zip.file(partPath, new XMLSerializer().serializeToString(document));
  zip.file(relationsPath, new XMLSerializer().serializeToString(relations));
  return { changed, lost };
}

export const lostPicturesWarning = (lost: number) => (lost ? [`${lost} ảnh đã cắt hoặc xoay không đọc được nên không có trong kết quả.`] : []);
