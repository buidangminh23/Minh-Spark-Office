import type JSZip from 'jszip';
import { openOfficeZip } from './openOfficeZip';
import type {
  ChartSeries,
  ChartType,
  PresentationData,
  SlideBackground,
  SlideComment,
  SlideData,
  SlideElement,
  SlideTableCellStyle,
  SlideTextLink,
  SlideTextMark,
  SlideTextParagraph,
  SlideTransition,
  SlideLink,
  SlideTableMerge,
} from './slideTypes';
import { child, childrenOf, descendants, localName, parseXml, path, type XmlNode } from './miniXml';
import { readSlideAnimations, shapeIdOf } from './pptxAnimations';
import { dateText, isDateFormat } from './docxChartDates';
import { NO_HIGHLIGHT, addTextMark } from './slideTextMarks';
import { symbolText } from './wordSymbols';
import { dateFieldFormat, shareHeaderFooter } from './pptxHeaderFooter';
import { readTransitionEffect } from './pptxTransitions';
import { css, DEFAULT_CLR_MAP, hexToRgb, parseTheme, readColor, readFill, readLine, rgbToHex, type ColorContext, type Fill, type Line, type Theme } from './drawingStyle';
import { readCommentAuthors, readCommentList } from './pptxCommentsRead';
import { tintRgb } from './ooxmlColor';
import { arrowHead, customGeometry, presetGeometry, readAdjustments } from './shapeGeometry';
import { exactShapeFromPrst, isFilledPath } from './slideShapes';
import { safeSlideLinkUrl } from './slideTextLinks';
import { linkedPictureSrc } from './linkedPictures';
import { equationBodyXml, equationText, equationXml } from './slideEquations';
import { SLIDE_ASPECTS, slideBaseWidth } from './settings/slideOptions';
import type { HeaderFooterSettings, ShapeGeometry } from './slideTypes';
import type { SlideWatermark } from './watermark';

function nearestAspect(ratio: number): PresentationData['aspectRatio'] {
  let best = SLIDE_ASPECTS[0];
  for (const item of SLIDE_ASPECTS) {
    if (Math.abs(item.width / 540 - ratio) < Math.abs(best.width / 540 - ratio)) best = item;
  }
  return best.id;
}

export interface PptxImportReport {
  slides: number;
  elements: number;
  skipped: string[];
}

interface Rel {
  target: string;
  linked?: string;
  type: string;
}

interface Xfrm {
  x: number;
  y: number;
  cx: number;
  cy: number;
  rot: number;
  flipH: boolean;
  flipV: boolean;
}

interface Transform {
  sx: number;
  sy: number;
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
  angle: number;
  mirror: boolean;
}

type Spacing = { points?: number; percent?: number };

interface TextStyle {
  size?: number;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  color?: string;
  font?: string;
  align?: string;
  bullet?: 'none' | 'char' | 'number';
  numbering?: { start: number; type: string };
  bulletChar?: string;
  bulletFont?: string;
  spaceBefore?: Spacing;
  spaceAfter?: Spacing;
  rtl?: boolean;
  gradient?: string;
  outline?: string;
  glow?: string;
  highlight?: string;
  baseline?: number;
  caps?: 'none' | 'all' | 'small';
  spacing?: number;
  lineHeight?: number;
}

interface PlaceholderDef {
  type: string;
  idx?: string;
  xfrm?: Xfrm;
  lstStyle?: XmlNode;
  bodyPr?: XmlNode;
}

interface LayerInfo {
  root: XmlNode;
  partPath: string;
  rels: Map<string, Rel>;
  placeholders: PlaceholderDef[];
}

interface SlideEnv {
  zip: JSZip;
  tableStyles?: XmlNode;
  slideIds: Map<string, string>;
  color: ColorContext;
  slideCx: number;
  slideCy: number;
  canvasW: number;
  canvasH: number;
  rels: Map<string, Rel>;
  partPath: string;
  layout?: LayerInfo;
  master?: LayerInfo;
  txStyles?: XmlNode;
  slideNumber: number;
  report: PptxImportReport;
  nextId: () => string;
  mediaCache: Map<string, Promise<string | null>>;
  mediaLimit?: number;
  diagramDrawings: string[];
  shapeIds?: Map<string, SlideElement[]>;
}

const EMU_PER_PT = 12700;
const IDENTITY: Transform = { sx: 1, sy: 1, a: 1, b: 0, c: 0, d: 1, e: 0, f: 0, angle: 0, mirror: false };
const MASTER_MEDIA_LIMIT = 300 * 1024;
const DOWNSCALE_ABOVE = 1.5 * 1024 * 1024;
const CHART_PALETTE = ['#4472C4', '#ED7D31', '#A5A5A5', '#FFC000', '#5B9BD5', '#70AD47', '#264478', '#9E480E'];
const IMAGE_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  webp: 'image/webp',
};
function resolvePath(basePart: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const segments = basePart.split('/');
  segments.pop();
  for (const piece of target.split('/')) {
    if (piece === '..') segments.pop();
    else if (piece !== '.' && piece !== '') segments.push(piece);
  }
  return segments.join('/');
}

async function readXml(zip: JSZip, partPath: string): Promise<XmlNode | undefined> {
  const file = zip.file(partPath);
  if (!file) return undefined;
  return parseXml(await file.async('string'));
}

async function readRels(zip: JSZip, partPath: string): Promise<Map<string, Rel>> {
  const index = partPath.lastIndexOf('/');
  const relsPath = `${partPath.slice(0, index)}/_rels/${partPath.slice(index + 1)}.rels`;
  const rels = new Map<string, Rel>();
  const doc = await readXml(zip, relsPath);
  for (const node of descendants(doc, 'Relationship')) {
    if (node.attrs.TargetMode === 'External') {
      if (/\/image$/.test(node.attrs.Type ?? '')) {
        rels.set(node.attrs.Id, { target: '', type: node.attrs.Type, linked: node.attrs.Target ?? '' });
        continue;
      }
      const url = safeSlideLinkUrl(node.attrs.Target);
      if (/\/(hyperlink|video|audio)$/.test(node.attrs.Type ?? '') && url) rels.set(node.attrs.Id, { target: url, type: node.attrs.Type });
      continue;
    }
    rels.set(node.attrs.Id, { target: resolvePath(partPath, node.attrs.Target ?? ''), type: node.attrs.Type ?? '' });
  }
  return rels;
}

function relByType(rels: Map<string, Rel>, suffix: string): string | undefined {
  for (const rel of rels.values()) {
    if (rel.type.endsWith(suffix)) return rel.target;
  }
  return undefined;
}

function readXfrm(node: XmlNode | undefined): Xfrm | undefined {
  const off = child(node, 'a:off');
  const ext = child(node, 'a:ext');
  if (!node || !off || !ext) return undefined;
  return {
    x: parseInt(off.attrs.x ?? '0', 10),
    y: parseInt(off.attrs.y ?? '0', 10),
    cx: parseInt(ext.attrs.cx ?? '0', 10),
    cy: parseInt(ext.attrs.cy ?? '0', 10),
    rot: parseInt(node.attrs.rot ?? '0', 10) / 60000,
    flipH: node.attrs.flipH === '1' || node.attrs.flipH === 'true',
    flipV: node.attrs.flipV === '1' || node.attrs.flipV === 'true',
  };
}

function sideScales(rotation: number, transform: Transform): [number, number] {
  const angle = ((rotation % 180) + 180) % 180;
  return angle >= 45 && angle < 135 ? [transform.sy, transform.sx] : [transform.sx, transform.sy];
}

function applyTransform(xfrm: Xfrm, transform: Transform): Xfrm {
  const [scaleX, scaleY] = sideScales(xfrm.rot, transform);
  const cx = xfrm.cx * scaleX;
  const cy = xfrm.cy * scaleY;
  const centerX = xfrm.x + xfrm.cx / 2;
  const centerY = xfrm.y + xfrm.cy / 2;
  const mappedX = transform.a * centerX + transform.c * centerY + transform.e;
  const mappedY = transform.b * centerX + transform.d * centerY + transform.f;
  const turned = transform.angle !== 0 || transform.mirror;
  return {
    ...xfrm,
    x: mappedX - cx / 2,
    y: mappedY - cy / 2,
    cx,
    cy,
    rot: turned ? (transform.mirror ? transform.angle - xfrm.rot : transform.angle + xfrm.rot) : xfrm.rot,
    flipH: transform.mirror ? !xfrm.flipH : xfrm.flipH,
  };
}

function shiftTransform(transform: Transform, dx: number, dy: number): Transform {
  return {
    ...transform,
    e: transform.a * dx + transform.c * dy + transform.e,
    f: transform.b * dx + transform.d * dy + transform.f,
  };
}

function groupTransform(parent: Transform, outer: Xfrm, chOff: { x: number; y: number }, scaleX: number, scaleY: number): Transform {
  const radians = (outer.rot * Math.PI) / 180;
  const fx = outer.flipH ? -1 : 1;
  const fy = outer.flipV ? -1 : 1;
  const lin = { a: Math.cos(radians) * fx * scaleX, b: Math.sin(radians) * fx * scaleX, c: -Math.sin(radians) * fy * scaleY, d: Math.cos(radians) * fy * scaleY };
  const originX = outer.x - chOff.x * scaleX;
  const originY = outer.y - chOff.y * scaleY;
  const centerX = outer.x + outer.cx / 2;
  const centerY = outer.y + outer.cy / 2;
  const mx = Math.cos(radians) * fx;
  const my = Math.sin(radians) * fx;
  const nx = -Math.sin(radians) * fy;
  const ny = Math.cos(radians) * fy;
  const rx = originX - centerX;
  const ry = originY - centerY;
  const e = centerX + mx * rx + nx * ry;
  const f = centerY + my * rx + ny * ry;
  const own: Transform = { sx: scaleX, sy: scaleY, ...lin, e, f, angle: outer.rot + (outer.flipV ? 180 : 0), mirror: outer.flipH !== outer.flipV };
  const [outerX, outerY] = sideScales(outer.rot, parent);
  return {
    sx: outerX * scaleX,
    sy: outerY * scaleY,
    a: parent.a * own.a + parent.c * own.b,
    b: parent.b * own.a + parent.d * own.b,
    c: parent.a * own.c + parent.c * own.d,
    d: parent.b * own.c + parent.d * own.d,
    e: parent.a * own.e + parent.c * own.f + parent.e,
    f: parent.b * own.e + parent.d * own.f + parent.f,
    angle: parent.angle + (parent.mirror ? -1 : 1) * own.angle,
    mirror: parent.mirror !== own.mirror,
  };
}

function readRunStyle(rPr: XmlNode | undefined, ctx: ColorContext): TextStyle {
  if (!rPr) return {};
  const style: TextStyle = {};
  if (rPr.attrs.sz) style.size = parseInt(rPr.attrs.sz, 10) / 100;
  if (rPr.attrs.b !== undefined) style.bold = rPr.attrs.b === '1' || rPr.attrs.b === 'true';
  if (rPr.attrs.i !== undefined) style.italic = rPr.attrs.i === '1' || rPr.attrs.i === 'true';
  if (rPr.attrs.u !== undefined) style.underline = rPr.attrs.u !== 'none';
  if (rPr.attrs.strike !== undefined) style.strike = rPr.attrs.strike !== 'noStrike';
  const color = readColor(child(rPr, 'a:solidFill'), ctx);
  if (color) Object.assign(style, { color: css(color), gradient: '' });
  const painted = child(rPr, 'a:gradFill') ? readFill(rPr, ctx) : undefined;
  if (painted?.kind === 'gradient') Object.assign(style, { gradient: painted.css, color: css(readColor(path(rPr, 'a:gradFill', 'a:gsLst', 'a:gs'), ctx)!) });
  const outline = readColor(path(rPr, 'a:ln', 'a:solidFill'), ctx);
  if (outline) style.outline = css(outline);
  const glow = readColor(path(rPr, 'a:effectLst', 'a:glow'), ctx);
  if (glow) style.glow = css({ ...glow, alpha: 1 });
  const highlight = readColor(child(rPr, 'a:highlight'), ctx);
  if (highlight) style.highlight = css(highlight);
  if (rPr.attrs.baseline !== undefined) style.baseline = (parseFloat(rPr.attrs.baseline) || 0) / (rPr.attrs.baseline.endsWith('%') ? 1 : 1000);
  if (rPr.attrs.cap === 'all' || rPr.attrs.cap === 'small' || rPr.attrs.cap === 'none') style.caps = rPr.attrs.cap;
  if (Number(rPr.attrs.spc)) style.spacing = Number(rPr.attrs.spc) / 100;
  const face = child(rPr, 'a:latin')?.attrs.typeface;
  if (face) style.font = face.startsWith('+mj') ? ctx.theme.majorFont : face.startsWith('+mn') ? ctx.theme.minorFont : face;
  return style;
}

function numberLabel(value: number, type: string): string {
  const letters = 'abcdefghijklmnopqrstuvwxyz'[(value - 1) % 26].repeat(Math.ceil(value / 26));
  const roman = () => {
    let left = value;
    return ([[1000, 'm'], [900, 'cm'], [500, 'd'], [400, 'cd'], [100, 'c'], [90, 'xc'], [50, 'l'], [40, 'xl'], [10, 'x'], [9, 'ix'], [5, 'v'], [4, 'iv'], [1, 'i']] as const).reduce((text, [size, sign]) => {
      const count = Math.floor(left / size);
      left -= count * size;
      return text + sign.repeat(count);
    }, '');
  };
  const plain = type.startsWith('alpha') ? letters : type.startsWith('roman') ? roman() : String(value);
  const cased = /^(alpha|roman)Uc/.test(type) ? plain.toUpperCase() : plain;
  return type.endsWith('ParenBoth') ? `(${cased})` : type.endsWith('ParenR') ? `${cased})` : type.endsWith('Plain') ? cased : `${cased}.`;
}

function soleDateField(txBody: XmlNode): string | undefined {
  const fields = descendants(txBody, 'a:fld');
  const shown = descendants(txBody, 'a:t').filter((node) => node.text);
  if (fields.length !== 1 || shown.length !== 1) return undefined;
  return dateFieldFormat(fields[0].attrs.type, shown[0].text);
}

function readSpacing(node: XmlNode | undefined): Spacing | undefined {
  const points = child(node, 'a:spcPts')?.attrs.val;
  const percent = child(node, 'a:spcPct')?.attrs.val;
  if (points) return { points: (parseInt(points, 10) || 0) / 100 };
  return percent ? { percent: (parseFloat(percent) || 0) / (percent.endsWith('%') ? 100 : OOXML_PERCENT) } : undefined;
}

function readParagraphStyle(pPr: XmlNode | undefined, ctx: ColorContext): TextStyle {
  if (!pPr) return {};
  const style = readRunStyle(child(pPr, 'a:defRPr'), ctx);
  if (pPr.attrs.algn) style.align = pPr.attrs.algn;
  if (child(pPr, 'a:buNone')) style.bullet = 'none';
  else if (child(pPr, 'a:buAutoNum')) {
    const { startAt, type } = child(pPr, 'a:buAutoNum')!.attrs;
    style.bullet = 'number';
    style.numbering = { start: Math.max(1, parseInt(startAt ?? '1', 10) || 1), type: type ?? 'arabicPeriod' };
  }
  else if (child(pPr, 'a:buChar') || child(pPr, 'a:buBlip')) Object.assign(style, { bullet: 'char', bulletChar: child(pPr, 'a:buChar')?.attrs.char ?? '•' });
  const bulletFont = child(pPr, 'a:buFont')?.attrs.typeface;
  if (bulletFont) style.bulletFont = bulletFont;
  const [before, after] = [readSpacing(child(pPr, 'a:spcBef')), readSpacing(child(pPr, 'a:spcAft'))];
  if (before) style.spaceBefore = before;
  if (after) style.spaceAfter = after;
  if (pPr.attrs.rtl !== undefined) style.rtl = isOn(pPr.attrs.rtl);
  const spacing = path(pPr, 'a:lnSpc', 'a:spcPct')?.attrs.val;
  if (spacing) style.lineHeight = parseInt(spacing, 10) / 100000;
  return style;
}

function mergeStyles(...styles: TextStyle[]): TextStyle {
  const merged: TextStyle = {};
  for (const style of styles) {
    for (const key of Object.keys(style) as (keyof TextStyle)[]) {
      if (merged[key] === undefined && style[key] !== undefined) {
        (merged as Record<string, unknown>)[key] = style[key];
      }
    }
  }
  return merged;
}

function levelStyle(container: XmlNode | undefined, level: number, ctx: ColorContext): TextStyle {
  return readParagraphStyle(child(container, `a:lvl${level + 1}pPr`), ctx);
}

function collectPlaceholders(tree: XmlNode | undefined): PlaceholderDef[] {
  const list: PlaceholderDef[] = [];
  for (const sp of descendants(tree, 'p:sp')) {
    const ph = path(sp, 'p:nvSpPr', 'p:nvPr', 'p:ph');
    if (!ph) continue;
    list.push({
      type: ph.attrs.type ?? 'body',
      idx: ph.attrs.idx,
      xfrm: readXfrm(path(sp, 'p:spPr', 'a:xfrm')),
      lstStyle: path(sp, 'p:txBody', 'a:lstStyle'),
      bodyPr: path(sp, 'p:txBody', 'a:bodyPr'),
    });
  }
  return list;
}

const TITLE_TYPES = new Set(['title', 'ctrTitle']);

function masterType(type: string): string {
  if (TITLE_TYPES.has(type)) return 'title';
  if (type === 'subTitle' || type === 'obj' || type === 'body') return 'body';
  return type;
}

function findPlaceholder(list: PlaceholderDef[] | undefined, type: string, idx: string | undefined, loose: boolean) {
  if (!list) return undefined;
  if (idx !== undefined) {
    const byIdx = list.find((item) => item.idx === idx);
    if (byIdx) return byIdx;
  }
  const exact = list.find((item) => item.type === type);
  if (exact || !loose) return exact;
  return list.find((item) => masterType(item.type) === masterType(type));
}

const inheritedXfrm = (env: SlideEnv, placeholder: { type: string; idx?: string }) =>
  findPlaceholder(env.layout?.placeholders, placeholder.type, placeholder.idx, false)?.xfrm ??
  findPlaceholder(env.master?.placeholders, placeholder.type, undefined, true)?.xfrm;

function mediaType(partPath: string): string | undefined {
  return IMAGE_TYPES[partPath.slice(partPath.lastIndexOf('.') + 1).toLowerCase()];
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

async function downscale(bytes: Uint8Array, type: string): Promise<string | null> {
  if (typeof document === 'undefined' || typeof createImageBitmap === 'undefined') return null;
  try {
    const bitmap = await createImageBitmap(new Blob([bytes as BlobPart], { type }));
    const scale = Math.min(1, 1920 / bitmap.width);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const url = canvas.toDataURL('image/webp', 0.86);
    return url.startsWith('data:image/webp') ? url : null;
  } catch {
    return null;
  }
}

function loadMedia(env: SlideEnv, partPath: string): Promise<string | null> {
  const cached = env.mediaCache.get(partPath);
  if (cached) return cached;
  const task = (async () => {
    const type = mediaType(partPath);
    const file = env.zip.file(partPath);
    if (!type || !file) return null;
    const bytes = await file.async('uint8array');
    if (bytes.length > DOWNSCALE_ABOVE && type !== 'image/svg+xml' && type !== 'image/gif') {
      const smaller = await downscale(bytes, type);
      if (smaller) return smaller;
    }
    return `data:${type};base64,${toBase64(bytes)}`;
  })();
  env.mediaCache.set(partPath, task);
  return task;
}

const WATERMARK_NAME = 'MinhWatermark';
const OOXML_PERCENT = 100000;
const OOXML_ANGLE = 60000;
const EMU_PER_PIXEL = 9525;
const isOn = (value: string | undefined) => value === '1' || value === 'true';
const isOff = (value: string | undefined) => value === '0' || value === 'false';

const watermarkLayout = (node: XmlNode) => {
  const rot = Number(path(node, 'p:spPr', 'a:xfrm')?.attrs.rot ?? 0) / OOXML_ANGLE;
  return Math.abs(rot % 360) > 1 ? 'diagonal' as const : 'horizontal' as const;
};

async function takeWatermark(tree: XmlNode | undefined, env: SlideEnv): Promise<SlideWatermark | undefined> {
  if (!tree) return undefined;
  const isMark = (node: XmlNode) => (path(node, 'p:nvSpPr', 'p:cNvPr') ?? path(node, 'p:nvPicPr', 'p:cNvPr'))?.attrs.name?.startsWith(WATERMARK_NAME);
  const marks = tree.children.filter(isMark);
  if (!marks.length) return undefined;
  tree.children = tree.children.filter((node) => !isMark(node));
  const node = marks[0];
  if (node.name === 'p:pic') {
    const blip = path(node, 'p:blipFill', 'a:blip');
    const image = await mediaFromRel(env, env.rels, blip?.attrs['r:embed']);
    if (!image) return undefined;
    const amt = child(blip, 'a:alphaModFix')?.attrs.amt;
    return { enabled: true, kind: 'image', text: '', image, layout: watermarkLayout(node), opacity: amt ? Number(amt) / OOXML_PERCENT : 0.3 };
  }
  const text = descendants(node, 'a:t').map((item) => item.text).join('');
  if (!text.trim()) return undefined;
  const rPr = descendants(node, 'a:rPr')[0];
  const color = descendants(rPr, 'a:srgbClr')[0];
  const alpha = child(color, 'a:alpha')?.attrs.val;
  const size = Number(rPr?.attrs.sz ?? 0) / 100;
  return {
    enabled: true,
    kind: 'text',
    text,
    color: color?.attrs.val ? `#${color.attrs.val}` : undefined,
    font: child(rPr, 'a:latin')?.attrs.typeface,
    size: size || undefined,
    layout: watermarkLayout(node),
    opacity: alpha ? Number(alpha) / OOXML_PERCENT : undefined,
  };
}

const FOOTER_TYPES: Record<string, 'showDate' | 'showFooter' | 'showSlideNumber'> = { dt: 'showDate', ftr: 'showFooter', sldNum: 'showSlideNumber' };
const FOOTER_BAND = 0.88;

function takeHeaderFooter(tree: XmlNode | undefined, env: SlideEnv, animated: Set<string>): HeaderFooterSettings | undefined {
  const settings: HeaderFooterSettings = {};
  const taken = new Set<XmlNode>();
  for (const sp of childrenOf(tree, 'p:sp')) {
    const ph = path(sp, 'p:nvSpPr', 'p:nvPr', 'p:ph');
    const flag = FOOTER_TYPES[ph?.attrs.type ?? ''];
    const spPr = child(sp, 'p:spPr');
    const txBody = child(sp, 'p:txBody');
    if (!flag || settings[flag] || !txBody || animated.has(shapeIdOf(sp).id ?? '')) continue;
    if (isOn(path(sp, 'p:nvSpPr', 'p:cNvPr')?.attrs.hidden) || descendants(sp, 'a:hlinkClick').length || child(sp, 'p:style')) continue;
    if (['a:solidFill', 'a:gradFill', 'a:blipFill', 'a:pattFill'].some((name) => child(spPr, name) || path(spPr, 'a:ln', name))) continue;
    const xfrm = readXfrm(child(spPr, 'a:xfrm')) ?? findPlaceholder(env.layout?.placeholders, ph!.attrs.type, ph!.attrs.idx, false)?.xfrm ?? findPlaceholder(env.master?.placeholders, ph!.attrs.type, undefined, true)?.xfrm;
    if (!xfrm || xfrm.rot || (xfrm.y + xfrm.cy / 2) / env.slideCy < FOOTER_BAND) continue;
    const centre = (xfrm.x + xfrm.cx / 2) / env.slideCx;
    const text = descendants(txBody, 'a:t').map((node) => node.text).join('').trim();
    const field = descendants(txBody, 'a:fld')[0]?.attrs.type;
    if (!text || childrenOf(txBody, 'a:p').length > 1) continue;
    if (flag === 'showDate') {
      if (centre > 0.4) continue;
      const dateFormat = soleDateField(txBody);
      if (field && !dateFormat) continue;
      Object.assign(settings, dateFormat ? { showDate: true, dateMode: 'auto', dateFormat } : { showDate: true, dateMode: 'fixed', fixedDate: text });
    } else if (flag === 'showSlideNumber') {
      if (centre < 0.6 || !/slidenum/i.test(field ?? '') || !/^(Trang\s*)?(\d+|‹#›)$/.test(text)) continue;
      settings.showSlideNumber = true;
    } else {
      if (field) continue;
      Object.assign(settings, { showFooter: true, footerText: text });
    }
    taken.add(sp);
  }
  if (!taken.size) return undefined;
  tree!.children = tree!.children.filter((node) => !taken.has(node));
  const { showDate = false, showFooter = false, showSlideNumber = false, ...rest } = settings;
  return { showDate, showFooter, showSlideNumber, ...rest };
}

async function mediaFromRel(env: SlideEnv, rels: Map<string, Rel>, relId: string | undefined): Promise<string | null> {
  const rel = relId ? rels.get(relId) : undefined;
  if (!rel) return null;
  if (env.mediaLimit !== undefined) {
    const size = (env.zip.file(rel.target) as unknown as { _data?: { uncompressedSize?: number } } | null)?._data
      ?.uncompressedSize;
    if (size !== undefined && size > env.mediaLimit) return null;
  }
  const data = await loadMedia(env, rel.target);
  if (!data) env.report.skipped.push(`Ảnh ${rel.target.split('/').pop()} có định dạng trình duyệt không hiển thị được`);
  return data;
}

function percentBox(env: SlideEnv, xfrm: Xfrm) {
  const round = (value: number) => Math.round(value * 100) / 100;
  return {
    x: round((xfrm.x / env.slideCx) * 100),
    y: round((xfrm.y / env.slideCy) * 100),
    width: round((xfrm.cx / env.slideCx) * 100),
    height: round((xfrm.cy / env.slideCy) * 100),
  };
}

function pxScale(env: SlideEnv): number {
  return env.canvasH / (env.slideCy / EMU_PER_PT);
}

type SourceRun = SlideTextMark & { style?: TextStyle; role?: 'link' | 'bullet' };
type SourceParagraph = { start: number; text: string; style: TextStyle; level: number; size?: number; listed: boolean; first: boolean; last: boolean };

interface TextResult {
  text: string;
  runs: SourceRun[];
  paragraphs: SourceParagraph[];
  fallbackColor?: string;
  fallbackFont: string;
  textCaps?: 'all' | 'small';
  textLinks?: SlideTextLink[];
  style: TextStyle;
  anchor: 'top' | 'middle' | 'bottom';
  fontScale: number;
  direction?: SlideElement['textDirection'];
  columns: number;
  slideNumber: boolean;
  dateFormat?: string;
}

const VERTICAL_TEXT: Record<string, SlideElement['textDirection']> = { vert: 'rotate-90', eaVert: 'rotate-90', vert270: 'rotate-270', wordArtVert: 'stacked', wordArtVertRtl: 'stacked' };

function bulletSign({ bulletChar, bulletFont }: TextStyle): string | undefined {
  const char = bulletChar ?? '•';
  const sign = char.length === 1 && bulletFont ? symbolText(bulletFont, char.charCodeAt(0).toString(16)) : char;
  return sign.length === 1 && sign.trim() && sign !== '•' && !/[\ue000-\uf8ff]/.test(sign) ? sign : undefined;
}

const equationOf = (part: XmlNode) => (part.name === 'a14:m' ? part : part.name === 'mc:AlternateContent' ? descendants(child(part, 'mc:Choice'), 'a14:m')[0] : undefined);

function readTextBody(
  txBody: XmlNode | undefined,
  env: SlideEnv,
  placeholder: { type: string; idx?: string } | undefined,
  fallbackColor: string | undefined,
  shapeStyleColor?: string
): TextResult | undefined {
  if (!txBody) return undefined;
  const ctx = env.color;
  const layoutPh = placeholder ? findPlaceholder(env.layout?.placeholders, placeholder.type, placeholder.idx, false) : undefined;
  const masterPh = placeholder ? findPlaceholder(env.master?.placeholders, placeholder.type, undefined, true) : undefined;
  const kind = placeholder ? masterType(placeholder.type) : 'other';
  const masterStyle = child(env.txStyles, kind === 'title' ? 'p:titleStyle' : kind === 'body' ? 'p:bodyStyle' : 'p:otherStyle');
  const ownList = child(txBody, 'a:lstStyle');
  const bodyPr = child(txBody, 'a:bodyPr');

  const lines: { text: string; links: SlideTextLink[]; marks: SourceRun[]; base: TextStyle; level: number; size?: number; listed: boolean }[] = [];
  const caps = new Set<string>();
  let dominant: TextStyle | undefined;
  const counters: { start: number; type: string; value: number }[] = [];
  for (const paragraph of childrenOf(txBody, 'a:p')) {
    const pPr = child(paragraph, 'a:pPr');
    const level = parseInt(pPr?.attrs.lvl ?? '0', 10) || 0;
    const base = mergeStyles(
      readParagraphStyle(pPr, ctx),
      levelStyle(ownList, level, ctx),
      levelStyle(layoutPh?.lstStyle, level, ctx),
      levelStyle(masterPh?.lstStyle, level, ctx),
      shapeStyleColor ? { color: shapeStyleColor } : {},
      levelStyle(masterStyle, level, ctx)
    );
    let line = '';
    const links: SlideTextLink[] = [];
    const marks: SourceRun[] = [];
    let listed = false;
    let runStyle: TextStyle | undefined;
    for (const part of paragraph.children) {
      const equation = equationOf(part);
      if (equation) {
        const value = equationText(equation);
        marks.push({ start: line.length, text: value, equation: equationXml(equation) });
        line += value;
      } else if (part.name === 'a:br') {
        line += '\n';
      } else if (part.name === 'a:r' || part.name === 'a:fld') {
        let value = child(part, 'a:t')?.text ?? '';
        if (part.name === 'a:fld' && /slidenum/i.test(part.attrs.type ?? '')) value = String(env.slideNumber);
        const runProps = child(part, 'a:rPr');
        const shown = value ? mergeStyles(readRunStyle(runProps, ctx), base) : undefined;
        if (!runStyle) runStyle = shown;
        if (value.trim()) caps.add(shown?.caps ?? 'none');
        const source: SourceRun = { start: line.length, text: value, style: shown };
        if (shown) marks.push(source);
        const click = child(runProps, 'a:hlinkClick');
        const rel = click && env.rels.get(click.attrs['r:id']);
        if (rel && value) {
          const url = rel.type.endsWith('/hyperlink') ? safeSlideLinkUrl(rel.target) : undefined;
          const slideId = rel.type.endsWith('/slide') ? env.slideIds.get(rel.target) : undefined;
          if (url || slideId) {
            const style = readRunStyle(runProps, ctx);
            source.role = 'link';
            links.push({ start: line.length, text: value, url, slideId, tooltip: click.attrs.tooltip, color: style.color ?? `#${ctx.theme.colors.hlink ?? '0563C1'}`, underline: style.underline });
          }
        }
        line += value;
      }
    }
    if (line.trim() && base.bullet && base.bullet !== 'none') {
      counters.length = Math.min(counters.length, level + 1);
      let label = '•';
      if (base.bullet === 'number') {
        const { start, type } = base.numbering ?? { start: 1, type: 'arabicPeriod' };
        const running = counters[level];
        const value = running && running.start === start && running.type === type ? running.value + 1 : start;
        counters[level] = { start, type, value };
        label = numberLabel(value, type);
      } else delete counters[level];
      const prefix = `${'  '.repeat(level)}${label} `;
      for (const item of [...links, ...marks]) item.start += prefix.length;
      line = prefix + line;
      listed = true;
      if (runStyle) marks.unshift({ start: 0, text: prefix, style: runStyle, role: 'bullet' });
    } else if (line.trim()) {
      counters.length = Math.min(counters.length, level);
    }
    lines.push({ text: line, links, marks, base, level, size: runStyle?.size ?? base.size, listed });
    if (!dominant && runStyle) dominant = runStyle;
  }
  while (lines.length > 0 && !lines[lines.length - 1].text.trim()) lines.pop();
  while (lines.length > 0 && !lines[0].text.trim()) lines.shift();
  if (lines.length === 0) return undefined;

  const anchorName = bodyPr?.attrs.anchor ?? layoutPh?.bodyPr?.attrs.anchor ?? masterPh?.bodyPr?.attrs.anchor ?? 't';
  const inheritedBody = (name: string) => bodyPr?.attrs[name] ?? layoutPh?.bodyPr?.attrs[name] ?? masterPh?.bodyPr?.attrs[name];
  const autofit = child(bodyPr, 'a:normAutofit')?.attrs.fontScale;
  const style = dominant ?? {};
  if (!style.color && fallbackColor) style.color = fallbackColor;
  if (!style.font) style.font = kind === 'title' ? ctx.theme.majorFont : ctx.theme.minorFont;
  let offset = 0;
  const allCaps = caps.size === 1 ? [...caps][0] : 'none';
  const textCaps = allCaps === 'all' || allCaps === 'small' ? allCaps : undefined;
  const runs: SourceRun[] = [];
  const paragraphs: SourceParagraph[] = [];
  const textLinks = lines.flatMap((line) => {
    const links = line.links.map((link) => ({ ...link, start: link.start + offset }));
    for (const run of line.marks) runs.push({ ...run, start: run.start + offset });
    const { base, level, size, listed } = line;
    line.text.split('\n').forEach((text, index, parts) => {
      paragraphs.push({ start: offset, text, style: base, level, size, listed: listed && index === 0, first: index === 0, last: index === parts.length - 1 });
      offset += text.length + 1;
    });
    return links;
  });
  return {
    text: lines.map((line) => line.text).join('\n'),
    textLinks: textLinks.length ? textLinks : undefined,
    runs,
    paragraphs,
    fallbackColor,
    fallbackFont: kind === 'title' ? ctx.theme.majorFont : ctx.theme.minorFont,
    textCaps,
    style,
    anchor: anchorName === 'ctr' ? 'middle' : anchorName === 'b' ? 'bottom' : 'top',
    fontScale: autofit ? parseInt(autofit, 10) / 100000 : 1,
    direction: VERTICAL_TEXT[inheritedBody('vert') ?? ''],
    columns: Math.min(4, parseInt(inheritedBody('numCol') ?? '1', 10) || 1),
    dateFormat: soleDateField(txBody),
    slideNumber: /^\d+$/.test(lines.map((line) => line.text).join('')) && descendants(txBody, 'a:t').filter((node) => node.text).length === 1 && descendants(txBody, 'a:fld').some((node) => /slidenum/i.test(node.attrs.type ?? '')),
  };
}

type TextAlign = NonNullable<SlideElement['textAlign']>;
const ALIGNMENTS: Record<string, TextAlign> = { ctr: 'center', r: 'right', just: 'justify' };
const tenth = (value: number) => Math.round(value * 10) / 10;
const lineHeightOf = (style: TextStyle) => Math.round((style.lineHeight ?? 1) * 1.2 * 100) / 100;

function runMarks(result: TextResult, sizeOf: (style: TextStyle) => number): SlideTextMark[] {
  const box = result.style;
  const faceOf = (style: TextStyle) => style.font ?? result.fallbackFont;
  const colorOf = (style: TextStyle) => style.color ?? result.fallbackColor ?? '#000000';
  const marks: SlideTextMark[] = [];
  for (const { start, text, equation, style, role } of result.runs) {
    if (!style) {
      if (equation) addTextMark(marks, { start, text, equation });
      continue;
    }
    const mark: SlideTextMark = { start, text };
    const plain = role === undefined;
    if (faceOf(style) !== faceOf(box)) mark.fontFamily = fontStack(faceOf(style));
    if (sizeOf(style) !== sizeOf(box)) mark.fontSize = sizeOf(style);
    if (role !== 'link' && (colorOf(style) !== colorOf(box) || (box.gradient && !style.gradient))) mark.color = colorOf(style);
    if (role !== 'bullet' && (style.highlight ?? '') !== (box.highlight ?? '')) mark.highlight = style.highlight ?? NO_HIGHLIGHT;
    if (Boolean(style.bold) !== Boolean(box.bold)) mark.bold = Boolean(style.bold);
    if (Boolean(style.italic) !== Boolean(box.italic)) mark.italic = Boolean(style.italic);
    if (plain && Boolean(style.underline) !== Boolean(box.underline)) mark.underline = Boolean(style.underline);
    if (role !== 'bullet' && Boolean(style.strike) !== Boolean(box.strike)) mark.strike = Boolean(style.strike);
    if (role !== 'bullet' && style.baseline) mark.baseline = style.baseline;
    if (role !== 'bullet' && !result.textCaps && style.caps && style.caps !== 'none') mark.caps = style.caps;
    if (Object.keys(mark).length > 2) addTextMark(marks, mark);
  }
  return marks;
}

function lineParagraphs(result: TextResult, textAlign: TextAlign, defaultAlign: TextAlign, defaultSize: number, scale: number): SlideTextParagraph[] {
  return result.paragraphs.flatMap(({ start, text, style, level, size, listed, first, last }) => {
    const align = style.align ? ALIGNMENTS[style.align] ?? 'left' : defaultAlign;
    const space = (value: Spacing | undefined) => tenth((value?.points ?? (value?.percent ?? 0) * (size ?? defaultSize) * 1.2) * scale);
    const [before, after] = [first ? space(style.spaceBefore) : 0, last ? space(style.spaceAfter) : 0];
    const sign = listed && style.bullet === 'char' ? bulletSign(style) : undefined;
    const number = listed && style.bullet === 'number' ? style.numbering : undefined;
    const format = {
      ...(align !== textAlign ? { textAlign: align } : {}),
      ...(lineHeightOf(style) !== lineHeightOf(result.style) ? { lineHeight: lineHeightOf(style) } : {}),
      ...(before > 0 ? { spaceBefore: before } : {}),
      ...(after > 0 ? { spaceAfter: after } : {}),
      ...(level > 0 && !listed && first && style.bullet !== 'char' && style.bullet !== 'number' && text.trim() ? { indentLevel: Math.min(8, level) } : {}),
      ...(style.rtl ? { rtl: true } : {}),
      ...(sign ? { bullet: sign } : {}),
      ...(number && number.type !== 'arabicPeriod' ? { number: { type: number.type, start: number.start } } : {}),
    };
    return Object.keys(format).length ? [{ start, text, ...format }] : [];
  });
}

const fontStack = (face: string) => `'${face}', 'Segoe UI', sans-serif`;

function textProps(result: TextResult, env: SlideEnv, defaultSize: number, defaultAlign: TextAlign = 'left'): Partial<SlideElement> {
  const style = result.style;
  const sizeOf = (item: TextStyle) => tenth((item.size ?? defaultSize) * result.fontScale * pxScale(env));
  const align = style.align ? ALIGNMENTS[style.align] ?? 'left' : defaultAlign;
  const sole = result.slideNumber || Boolean(result.dateFormat);
  const textMarks = sole ? [] : runMarks(result, sizeOf);
  const textParagraphs = sole ? [] : lineParagraphs(result, align, defaultAlign, defaultSize, pxScale(env));
  return {
    text: result.text,
    ...(result.textLinks && { textLinks: result.textLinks }),
    ...(textMarks.length ? { textMarks } : {}),
    ...(textParagraphs.length ? { textParagraphs } : {}),
    ...(result.textCaps && { textCaps: result.textCaps }),
    fontFamily: fontStack(style.font ?? env.color.theme.minorFont),
    fontSize: sizeOf(style),
    fontWeight: style.bold ? 'bold' : 'normal',
    fontStyle: style.italic ? 'italic' : 'normal',
    textDecoration: style.underline ? 'underline' : style.strike ? 'line-through' : 'none',
    color: style.color ?? '#000000',
    ...(style.strike && style.underline ? { strikethrough: true } : {}),
    ...(style.gradient ? { textGradient: style.gradient } : {}),
    ...(style.outline ? { textOutline: style.outline } : {}),
    ...(style.glow ? { textGlow: style.glow } : {}),
    ...(style.highlight ? { highlight: style.highlight } : {}),
    ...(style.spacing ? { letterSpacing: Math.round(style.spacing * pxScale(env) * 10) / 10 } : {}),
    ...(result.direction ? { textDirection: result.direction } : {}),
    ...(result.columns > 1 ? { textColumns: result.columns } : {}),
    ...(result.slideNumber ? { field: 'slide-number' as const } : {}),
    ...(result.dateFormat ? { field: 'date' as const, fieldFormat: result.dateFormat } : {}),
    textAlign: align,
    verticalAlign: result.anchor,
    lineHeight: lineHeightOf(style),
  };
}

const LINE_PRESETS = /^(line|straightConnector1|bentConnector\d|curvedConnector\d)$/;

function lineElement(env: SlideEnv, xfrm: Xfrm, line: Line | undefined, groupId: string | undefined): SlideElement {
  const toPxX = env.canvasW / env.slideCx;
  const toPxY = env.canvasH / env.slideCy;
  const x1 = (xfrm.flipH ? xfrm.x + xfrm.cx : xfrm.x) * toPxX;
  const y1 = (xfrm.flipV ? xfrm.y + xfrm.cy : xfrm.y) * toPxY;
  const x2 = (xfrm.flipH ? xfrm.x : xfrm.x + xfrm.cx) * toPxX;
  const y2 = (xfrm.flipV ? xfrm.y : xfrm.y + xfrm.cy) * toPxY;
  const length = Math.max(1, Math.hypot(x2 - x1, y2 - y1));
  const width = Math.max(0.5, (line?.width ?? 1) * pxScale(env));
  const thickness = Math.max(12, width * 4);
  let angle = (Math.atan2(y2 - y1, x2 - x1) * 180) / Math.PI + xfrm.rot;
  let shapeType = 'line';
  if (line?.head && line.tail) shapeType = 'double-arrow-line';
  else if (line?.tail) shapeType = 'arrow-line';
  else if (line?.head) {
    shapeType = 'arrow-line';
    angle += 180;
  }
  const midX = (x1 + x2) / 2;
  const midY = (y1 + y2) / 2;
  const round = (value: number) => Math.round(value * 100) / 100;
  return {
    id: env.nextId(),
    type: 'shape',
    shapeType,
    x: round(((midX - length / 2) / env.canvasW) * 100),
    y: round(((midY - thickness / 2) / env.canvasH) * 100),
    width: round((length / env.canvasW) * 100),
    height: round((thickness / env.canvasH) * 100),
    rotation: Math.round((((angle % 360) + 360) % 360) * 10) / 10,
    stroke: line?.color ? css(line.color) : '#000000',
    strokeWidth: Math.round(width * 10) / 10,
    borderStyle: line?.dash ?? 'solid',
    groupId,
  };
}

const ELBOW_PRESETS = /^(bentConnector|curvedConnector)\d$/;

function shapeGeometryOf(spPr: XmlNode | undefined, xfrm: Xfrm, line: Line | undefined, env: SlideEnv): ShapeGeometry | undefined {
  const preset = child(spPr, 'a:prstGeom');
  const prst = preset?.attrs.prst;
  if (prst === 'rect') return undefined;
  const geometry = customGeometry(child(spPr, 'a:custGeom'), xfrm.cx, xfrm.cy) ?? presetGeometry(prst, xfrm.cx, xfrm.cy, readAdjustments(preset));
  if (!geometry || !(line?.head || line?.tail) || geometry.paths.some(isFilledPath)) return geometry;
  const width = (xfrm.cx / env.slideCx) * env.canvasW;
  const height = (xfrm.cy / env.slideCy) * env.canvasH;
  const size = Math.max(8, line.width * pxScale(env) * 3.2);
  const last = geometry.paths[geometry.paths.length - 1].d;
  const heads = [line.head && arrowHead(geometry.paths[0].d, false, width, height, size), line.tail && arrowHead(last, true, width, height, size)];
  return {
    ...geometry,
    paths: [...geometry.paths, ...heads.filter((d): d is string => Boolean(d)).map((d) => ({ d, tone: 'stroke' as const }))],
    arrows: { ...(line.head ? { head: true } : {}), ...(line.tail ? { tail: true } : {}) },
  };
}

async function shapeElements(
  sp: XmlNode,
  env: SlideEnv,
  transform: Transform,
  groupId: string | undefined,
  skipPlaceholders: boolean
): Promise<SlideElement[]> {
  const connector = sp.name === 'p:cxnSp';
  const spPr = child(sp, 'p:spPr');
  const ph = path(sp, connector ? 'p:nvCxnSpPr' : 'p:nvSpPr', 'p:nvPr', 'p:ph');
  const placeholder = ph ? { type: ph.attrs.type ?? 'body', idx: ph.attrs.idx } : undefined;
  if (placeholder && skipPlaceholders) return [];
  const ownXfrm = readXfrm(child(spPr, 'a:xfrm'));
  const rawXfrm = ownXfrm ?? (placeholder && inheritedXfrm(env, placeholder));
  if (!rawXfrm) return [];
  const xfrm = applyTransform(rawXfrm, transform);

  const ctx = env.color;
  const style = child(sp, 'p:style');
  const styleFill = readColor(child(style, 'a:fillRef'), ctx);
  const styleLine = readColor(child(style, 'a:lnRef'), ctx);
  const styleFont = readColor(child(style, 'a:fontRef'), ctx);
  const fillRefIdx = parseInt(child(style, 'a:fillRef')?.attrs.idx ?? '0', 10);
  const lineRefIdx = parseInt(child(style, 'a:lnRef')?.attrs.idx ?? '0', 10);

  const prst = child(spPr, 'a:prstGeom')?.attrs.prst;
  const explicitFill = readFill(spPr, ctx, styleFill);
  const fill: Fill | undefined = explicitFill ?? (styleFill && fillRefIdx > 0 ? { kind: 'solid', color: styleFill } : undefined);
  const explicitLine = readLine(child(spPr, 'a:ln'), ctx, styleLine);
  const themeWidth = ctx.theme.lineWidths[Math.max(0, lineRefIdx - 1)] ?? 1;
  if (explicitLine && Number.isNaN(explicitLine.width)) explicitLine.width = themeWidth;
  const line: Line | undefined =
    explicitLine && (explicitLine.color || explicitLine.none)
      ? explicitLine
      : styleLine && lineRefIdx > 0
        ? { color: styleLine, width: explicitLine?.width ?? themeWidth, dash: explicitLine?.dash, head: Boolean(explicitLine?.head), tail: Boolean(explicitLine?.tail), none: false }
        : explicitLine;

  const elbow = ELBOW_PRESETS.test(prst ?? '') && Math.min(xfrm.cx, xfrm.cy) > EMU_PER_PT;
  if ((connector && !elbow) || (prst && LINE_PRESETS.test(prst) && !elbow)) {
    if (line?.none) return [];
    return [lineElement(env, xfrm, line, groupId)];
  }

  const isTextBox = isOn(path(sp, 'p:nvSpPr', 'p:cNvSpPr')?.attrs.txBox);
  const themeText = `#${ctx.theme.colors[ctx.clrMap.tx1 ?? 'dk1'] ?? '000000'}`;
  const text = readTextBody(
    child(sp, 'p:txBody'),
    env,
    placeholder,
    themeText,
    styleFont && !isTextBox && !placeholder ? css(styleFont) : undefined
  );

  const base: SlideElement = {
    id: env.nextId(),
    type: 'shape',
    ...percentBox(env, xfrm),
    rotation: xfrm.rot ? Math.round((((xfrm.rot % 360) + 360) % 360) * 10) / 10 : undefined,
    groupId,
  };

  const defaultSize = placeholder && TITLE_TYPES.has(placeholder.type) ? 44 : 18;
  const shapeText = (): Partial<SlideElement> | undefined => {
    if (!text) return undefined;
    const centred = !isTextBox && !placeholder;
    const anchored = child(child(sp, 'p:txBody'), 'a:bodyPr')?.attrs.anchor;
    return {
      ...textProps(text, env, defaultSize, centred ? 'center' : 'left'),
      ...(centred && !anchored ? { verticalAlign: 'middle' } : {}),
    };
  };

  if (fill?.kind === 'image') {
    const src = await mediaFromRel(env, env.rels, fill.relId);
    const caption = shapeText();
    const group = caption ? groupId ?? env.nextId().replace('el-', 'grp-') : groupId;
    if (src) return [{ ...base, groupId: group, type: 'image', src, objectFit: 'fill', borderRadius: 0, shapeShadow: false, flipH: xfrm.flipH || undefined, flipV: xfrm.flipV || undefined, imageMask: IMAGE_MASKS[prst ?? ''] }, ...(caption ? [{ ...base, ...caption, id: env.nextId(), groupId: group, type: 'text' as const }] : [])];
  }

  const visibleFill = fill !== undefined && fill.kind !== 'none' && fill.kind !== 'image';
  const visibleLine = line !== undefined && !line.none && line.color !== undefined;
  const geometry = shapeGeometryOf(spPr, xfrm, line, env);
  const exactShape = child(spPr, 'a:custGeom') ? undefined : exactShapeFromPrst(prst);
  const shapeType = geometry && !exactShape ? 'custom' : exactShape ?? 'rectangle';
  const plainBox = !geometry && (!prst || prst === 'rect');

  if (!visibleFill && !visibleLine && plainBox) {
    if (!text) return [];
    return [{
      ...base,
      type: 'text',
      ...textProps(text, env, defaultSize),
      isTitle: placeholder ? TITLE_TYPES.has(placeholder.type) : undefined,
    }];
  }

  const element: SlideElement = {
    ...base,
    shapeType,
    ...(geometry ? { geometry: { shapeType, ...geometry } } : {}),
    ...(geometry && shapeType === 'custom' ? { customPath: geometry.paths.map((shape) => shape.d).join('') } : {}),
    flipH: xfrm.flipH || undefined,
    flipV: xfrm.flipV || undefined,
    fillType: !visibleFill ? 'none' : fill.kind === 'gradient' ? 'gradient' : 'solid',
    fill: visibleFill && fill.kind === 'solid' ? css(fill.color) : undefined,
    gradient: visibleFill && fill.kind === 'gradient' ? fill.css : undefined,
    stroke: visibleLine ? css(line.color!) : 'transparent',
    strokeWidth: visibleLine ? Math.max(0.5, Math.round(line.width * pxScale(env) * 10) / 10) : 0,
    borderStyle: line?.dash ?? 'solid',
  };
  Object.assign(element, shapeText());
  return [element];
}

function readSourceCrop(blipFill: XmlNode | undefined): { top: number; right: number; bottom: number; left: number } | undefined {
  const rect = child(blipFill, 'a:srcRect');
  if (!rect) return undefined;
  const side = (name: string) => parseInt(rect.attrs[name] ?? '0', 10) / OOXML_PERCENT;
  const [left, top, right, bottom] = [side('l'), side('t'), side('r'), side('b')];
  const values = [left, top, right, bottom];
  if (values.some((value) => !Number.isFinite(value) || value < 0) || values.every((value) => value === 0)) return undefined;
  if (left + right > 0.95 || top + bottom > 0.95) return undefined;
  return { top, right, bottom, left };
}

function uncroppedFrame(frame: Xfrm, crop: { top: number; right: number; bottom: number; left: number }): Xfrm {
  const width = frame.cx / (1 - crop.left - crop.right);
  const height = frame.cy / (1 - crop.top - crop.bottom);
  const dx = ((crop.left - crop.right) * width * (frame.flipH ? -1 : 1)) / 2;
  const dy = ((crop.top - crop.bottom) * height * (frame.flipV ? -1 : 1)) / 2;
  const angle = (frame.rot * Math.PI) / 180;
  const centerX = frame.x + frame.cx / 2 - (dx * Math.cos(angle) - dy * Math.sin(angle));
  const centerY = frame.y + frame.cy / 2 - (dx * Math.sin(angle) + dy * Math.cos(angle));
  return { ...frame, x: centerX - width / 2, y: centerY - height / 2, cx: width, cy: height };
}

const IMAGE_MASKS: Record<string, SlideElement['imageMask']> = { ellipse: 'circle', roundRect: 'rounded', hexagon: 'hexagon', star5: 'star', diamond: 'diamond' };

const MEDIA_TYPES: Record<string, string> = { mp4: 'video/mp4', m4v: 'video/x-m4v', mov: 'video/quicktime', webm: 'video/webm', ogv: 'video/ogg', mpg: 'video/mpeg', mpeg: 'video/mpeg', avi: 'video/x-msvideo', wmv: 'video/x-ms-wmv', mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', wma: 'audio/x-ms-wma' };
const EMBED_LIMIT = 100 * 1024 * 1024;

function decodedName(name: string): string {
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
}

async function readPictureMedia(pic: XmlNode, env: SlideEnv): Promise<{ kind: 'video' | 'audio' | 'online'; url: string; name: string; trimStart?: number; trimTail?: number } | undefined> {
  const nvPr = path(pic, 'p:nvPicPr', 'p:nvPr');
  const file = child(nvPr, 'a:videoFile') ?? child(nvPr, 'a:audioFile');
  if (!nvPr || !file) return undefined;
  const kind = localName(file.name) === 'videoFile' ? 'video' : 'audio';
  const extension = descendants(nvPr, 'p14:media')[0];
  const embedded = extension?.attrs['r:embed'];
  const trim = child(extension, 'p14:trim')?.attrs;
  const [trimStart, trimTail] = [trim?.st, trim?.end].map((value) => (parseFloat(value ?? '') || 0) / 1000);
  for (const id of [embedded, file.attrs['r:link']]) {
    const rel = id ? env.rels.get(id) : undefined;
    if (!rel) continue;
    const name = decodedName(rel.target.split('/').pop() ?? '').replace(/[?#].*$/, '');
    if (/^https?:\/\//i.test(rel.target)) return { kind: 'online', url: rel.target, name };
    const part = env.zip.file(rel.target);
    const mime = MEDIA_TYPES[name.split('.').pop()!.toLowerCase()];
    if (!part || !mime) continue;
    const size = (part as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0;
    if (size > Math.min(env.mediaLimit ?? EMBED_LIMIT, EMBED_LIMIT)) {
      env.report.skipped.push(`Tệp phương tiện ${name} quá lớn để mở trong bài`);
      return undefined;
    }
    return { kind: mime.startsWith('audio/') ? 'audio' : kind, url: `data:${mime};base64,${await part.async('base64')}`, name, ...(trimStart > 0 ? { trimStart } : {}), ...(trimTail > 0 ? { trimTail } : {}) };
  }
  return undefined;
}

async function pictureElement(
  pic: XmlNode,
  env: SlideEnv,
  transform: Transform,
  groupId: string | undefined,
  skipPlaceholders = false
): Promise<SlideElement | undefined> {
  const spPr = child(pic, 'p:spPr');
  const ph = path(pic, 'p:nvPicPr', 'p:nvPr', 'p:ph');
  if (ph && skipPlaceholders) return undefined;
  const rawXfrm = readXfrm(child(spPr, 'a:xfrm')) ?? (ph && inheritedXfrm(env, { type: ph.attrs.type ?? 'body', idx: ph.attrs.idx }));
  if (!rawXfrm) return undefined;
  const xfrm = applyTransform(rawXfrm, transform);
  const blip = path(pic, 'p:blipFill', 'a:blip');
  const alt = path(pic, 'p:nvPicPr', 'p:cNvPr')?.attrs.descr;
  const linked = env.rels.get(blip?.attrs['r:link'] ?? '')?.linked;
  const embedded = await mediaFromRel(env, env.rels, blip?.attrs['r:embed']);
  const src = embedded ?? (linked ? linkedPictureSrc(linked, alt ?? '', Math.round(xfrm.cx / EMU_PER_PIXEL), Math.round(xfrm.cy / EMU_PER_PIXEL)) : null);
  const media = await readPictureMedia(pic, env);
  if (media && media.kind !== 'online') {
    const base = { id: env.nextId(), ...percentBox(env, xfrm), rotation: xfrm.rot ? Math.round((((xfrm.rot % 360) + 360) % 360) * 10) / 10 : undefined, groupId };
    return media.kind === 'video'
      ? { ...base, type: 'video', videoData: { url: media.url, poster: embedded ?? undefined, ...(media.trimStart ? { trimStart: media.trimStart } : {}), ...(media.trimTail ? { trimTail: media.trimTail } : {}) } }
      : { ...base, type: 'audio', audioData: { url: media.url, name: media.name } };
  }
  if (!src) return undefined;
  const prst = child(spPr, 'a:prstGeom')?.attrs.prst;
  const crop = readSourceCrop(child(pic, 'p:blipFill'));
  const alpha = parseInt(path(pic, 'p:blipFill', 'a:blip', 'a:alphaModFix')?.attrs.amt ?? '', 10) / OOXML_PERCENT;
  return {
    id: env.nextId(),
    type: 'image',
    ...percentBox(env, crop ? uncroppedFrame(xfrm, crop) : xfrm),
    ...(crop ? { crop: { top: crop.top * 100, right: crop.right * 100, bottom: crop.bottom * 100, left: crop.left * 100 } } : {}),
    rotation: xfrm.rot ? Math.round((((xfrm.rot % 360) + 360) % 360) * 10) / 10 : undefined,
    src,
    alt,
    objectFit: 'fill',
    borderRadius: 0,
    shapeShadow: false,
    flipH: xfrm.flipH || undefined,
    flipV: xfrm.flipV || undefined,
    imageMask: IMAGE_MASKS[prst ?? ''],
    ...(alpha >= 0 && alpha < 1 ? { opacity: alpha } : {}),
    ...(media ? { link: { kind: 'url' as const, url: media.url } } : {}),
    groupId,
  };
}

const paragraphText = (paragraph: XmlNode) =>
  paragraph.children.map((part) => (part.name === 'a:br' ? '\n' : descendants(part, 'a:t').map((node) => node.text).join(''))).join('');

function cellText(cell: XmlNode): string {
  return childrenOf(child(cell, 'a:txBody'), 'a:p')
    .map(paragraphText)
    .join('\n')
    .trim();
}

function tableFill(container: XmlNode | undefined, ctx: ColorContext) {
  const fill = readFill(container, ctx);
  if (fill?.kind === 'solid') return css(fill.color);
  if (fill?.kind === 'none') return 'transparent';
  return undefined;
}

const mediumTableAccents = ['{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}', '{21E4AEA4-8DFA-4A89-87EB-49C32662AFE0}',
  '{F5AB1C69-6EDB-4FF4-983F-18BD219EF322}', '{00A15C55-8517-42AA-B614-E9B94910E393}',
  '{7DF18680-E054-41AD-8BC1-D1AEF772440D}', '{93296810-A885-4BE3-A3E7-6D5BEEA58F35}'];

function mediumTableRegions(accent: string, theme: Theme): Record<string, SlideTableCellStyle> {
  const tint = (amount: number) => `#${rgbToHex(tintRgb(hexToRgb(accent), amount))}`;
  const edge = { fill: `#${accent}`, color: `#${theme.colors.lt1}`, bold: true };
  const band = { fill: tint(0.4) };
  return { wholeTbl: { fill: tint(0.2), color: `#${theme.colors.dk1}` }, band1H: band, band1V: band,
    firstRow: edge, lastRow: edge, firstCol: edge, lastCol: edge };
}

function tableRegionStyle(region: XmlNode, ctx: ColorContext): SlideTableCellStyle {
  const cell = child(region, 'a:tcStyle');
  const text = child(region, 'a:tcTxStyle');
  const fill = tableFill(child(cell, 'a:fill'), ctx);
  const fillRef = readColor(child(cell, 'a:fillRef'), ctx);
  const color = readColor(text, ctx);
  const bold = text?.attrs.b;
  return {
    ...(fill || fillRef ? { fill: fill ?? css(fillRef!) } : {}),
    ...(color ? { color: css(color) } : {}),
    ...(bold && bold !== 'def' ? { bold: bold === 'on' || bold === '1' || bold === 'true' } : {}),
  };
}

export function readTableMerges(cells: XmlNode[][]): SlideTableMerge[] {
  const span = (cell: XmlNode, name: string) => Math.max(1, parseInt(cell.attrs[name] ?? '1', 10) || 1);
  const covered = (cell: XmlNode) => ['hMerge', 'vMerge'].some((name) => ['1', 'true'].includes(cell.attrs[name] ?? ''));
  return cells.flatMap((row, r) => row.flatMap((cell, c) => {
    const merge = { row: r, col: c, rowSpan: Math.min(span(cell, 'rowSpan'), cells.length - r), colSpan: Math.min(span(cell, 'gridSpan'), row.length - c) };
    return !covered(cell) && merge.rowSpan * merge.colSpan > 1 ? [merge] : [];
  }));
}

function tableElement(tbl: XmlNode, env: SlideEnv, xfrm: Xfrm, groupId: string | undefined): SlideElement {
  const rowNodes = childrenOf(tbl, 'a:tr');
  const cells = rowNodes.map((row) => childrenOf(row, 'a:tc'));
  const merges = readTableMerges(cells);
  const covered = (row: number, col: number) => merges.some((merge) => (row !== merge.row || col !== merge.col) && row >= merge.row && col >= merge.col && row < merge.row + merge.rowSpan && col < merge.col + merge.colSpan);
  const properties = child(tbl, 'a:tblPr');
  const enabled = (name: string) => ['1', 'true'].includes(properties?.attrs[name] ?? '');
  const styleId = child(properties, 'a:tableStyleId')?.text.trim() ?? env.tableStyles?.attrs.def;
  const tableStyle = childrenOf(env.tableStyles, 'a:tblStyle').find((style) => style.attrs.styleId === styleId);
  const accentIndex = mediumTableAccents.indexOf(styleId?.toUpperCase() ?? '');
  const accentKey = `accent${accentIndex + 1}`;
  const accent = env.color.theme.colors[env.color.clrMap[accentKey] ?? accentKey];
  const regions = !tableStyle && accentIndex >= 0 && accent ? mediumTableRegions(accent, env.color.theme)
    : Object.fromEntries((tableStyle?.children ?? []).map((region) => [localName(region.name), tableRegionStyle(region, env.color)]));
  const header = enabled('firstRow');
  const firstColumn = enabled('firstCol');
  const firstBorder = readLine(path(cells[0]?.[0], 'a:tcPr', 'a:lnL'), env.color);
  const cellStyles = cells.map((row, r) => row.map((cell, c): SlideTableCellStyle => {
    const first = header && r === 0;
    const last = enabled('lastRow') && r === cells.length - 1;
    const left = firstColumn && c === 0;
    const right = enabled('lastCol') && c === row.length - 1;
    const bandRow = enabled('bandRow') ? regions[(r - Number(header)) % 2 === 0 ? 'band1H' : 'band2H'] : undefined;
    const bandCol = enabled('bandCol') ? regions[(c - Number(firstColumn)) % 2 === 0 ? 'band1V' : 'band2V'] : undefined;
    const style: SlideTableCellStyle = Object.assign({}, regions.wholeTbl, bandRow, bandCol,
      left && regions.firstCol, right && regions.lastCol, first && regions.firstRow, last && regions.lastRow,
      first && left && regions.nwCell, first && right && regions.neCell, last && left && regions.swCell, last && right && regions.seCell);
    const tcPr = child(cell, 'a:tcPr');
    const body = child(cell, 'a:txBody');
    const pPr = path(body, 'a:p', 'a:pPr');
    const run = descendants(body, 'a:r')[0];
    const text = mergeStyles(readRunStyle(child(run, 'a:rPr'), env.color), readParagraphStyle(pPr, env.color),
      levelStyle(child(body, 'a:lstStyle'), Number(pPr?.attrs.lvl) || 0, env.color));
    const scale = pxScale(env);
    const margin = (attr: string, fallback: number) => Number(tcPr?.attrs[attr] ?? fallback) / EMU_PER_PT * scale;
    const fill = tableFill(tcPr, env.color);
    return {
      fill: fill ?? style.fill ?? (first ? `#${env.color.theme.colors.accent1}` : enabled('bandRow') && r % 2 === 0 ? '#F8FAFC' : 'transparent'),
      color: text.color ?? style.color ?? (first ? '#FFFFFF' : `#${env.color.theme.colors[env.color.clrMap.tx1 ?? 'dk1']}`),
      bold: text.bold ?? style.bold ?? first,
      fontSize: text.size ? text.size * scale : undefined,
      fontFace: text.font ?? env.color.theme.minorFont,
      align: text.align === 'ctr' ? 'center' : text.align === 'r' ? 'right' : text.align === 'just' ? 'justify' : 'left',
      verticalAlign: tcPr?.attrs.anchor === 'ctr' ? 'middle' : tcPr?.attrs.anchor === 'b' ? 'bottom' : 'top',
      padding: [margin('marT', 45720), margin('marR', 91440), margin('marB', 45720), margin('marL', 91440)],
    };
  }));
  return {
    id: env.nextId(),
    type: 'table',
    ...percentBox(env, xfrm),
    tableRows: cells.length,
    tableCols: Math.max(0, ...cells.map((row) => row.length)),
    tableData: cells.map((row, r) => row.map((cell, c) => (covered(r, c) ? '' : cellText(cell)))),
    ...(merges.length ? { tableMerges: merges } : {}),
    tableCellStyles: cellStyles,
    tableColumnWidths: childrenOf(child(tbl, 'a:tblGrid'), 'a:gridCol').map((col) => Number(col.attrs.w)),
    tableRowHeights: rowNodes.map((row) => Number(row.attrs.h)),
    tableHeaderRow: header,
    tableHeaderColor: cellStyles[0]?.[0]?.fill,
    tableHeaderTextColor: cellStyles[0]?.[0]?.color,
    tableBorderColor: firstBorder?.color ? css(firstBorder.color) : !tableStyle && accentIndex >= 0 ? `#${env.color.theme.colors.lt1}` : undefined,
    groupId,
  };
}

const MAX_CHART_POINTS = 50000;

function cachedValues(node: XmlNode | undefined): string[] {
  const source = descendants(node, 'c:lvl')[0] ?? node;
  const values: string[] = [];
  for (const point of descendants(source, 'c:pt')) {
    const index = parseInt(point.attrs.idx ?? '', 10);
    if (Number.isInteger(index) && index >= 0 && index < MAX_CHART_POINTS) values[index] = child(point, 'c:v')?.text ?? '';
  }
  const declared = parseInt(descendants(source, 'c:ptCount')[0]?.attrs.val ?? '0', 10);
  const length = Math.min(MAX_CHART_POINTS, Math.max(values.length, Number.isFinite(declared) ? declared : 0));
  return Array.from({ length }, (_, index) => values[index] ?? '');
}

function cachedCategories(node: XmlNode | undefined, from1904: boolean): string[] {
  const values = cachedValues(node);
  const cache = descendants(node, 'c:numCache')[0] ?? child(node, 'c:numLit');
  const code = child(cache, 'c:formatCode')?.text ?? descendants(cache, 'c:pt')[0]?.attrs.formatCode ?? '';
  return isDateFormat(code) ? values.map((value) => dateText(value, from1904)) : values;
}

function chartText(node: XmlNode | undefined) {
  return descendants(node, 'a:t').map((run) => run.text).join('') || cachedValues(node)[0];
}

function chartNumber(raw: string | undefined) {
  if (!raw?.trim()) return undefined;
  const value = Number(raw);
  return Number.isFinite(value) ? value : undefined;
}

function chartAxis(axis: XmlNode | undefined) {
  if (!axis) return undefined;
  return {
    title: chartText(child(axis, 'c:title')),
    min: chartNumber(path(axis, 'c:scaling', 'c:min')?.attrs.val),
    max: chartNumber(path(axis, 'c:scaling', 'c:max')?.attrs.val),
    majorUnit: chartNumber(child(axis, 'c:majorUnit')?.attrs.val),
    gridLines: Boolean(child(axis, 'c:majorGridlines')),
  };
}

function numericPoints(node: XmlNode | undefined) {
  const values = new Map<number, number>();
  for (const point of descendants(node, 'c:pt')) {
    const value = chartNumber(child(point, 'c:v')?.text);
    const index = chartNumber(point.attrs.idx);
    if (index !== undefined && value !== undefined) values.set(index, value);
  }
  return values;
}

function plotTypeOf(plot: XmlNode): ChartType {
  const kind = localName(plot.name);
  if (/^(scatter|bubble)/.test(kind)) return 'scatter';
  if (/^(line|area|radar|stock|surface)/.test(kind)) return 'line';
  if (/^doughnut/.test(kind)) return 'doughnut';
  if (/^(pie|ofPie)/.test(kind)) return 'pie';
  return child(plot, 'c:barDir')?.attrs.val === 'bar' ? 'bar' : 'column';
}

const seriesOrder = (series: XmlNode) => chartNumber(child(series, 'c:order')?.attrs.val) ?? 0;

async function chartElement(
  partPath: string,
  env: SlideEnv,
  xfrm: Xfrm,
  groupId: string | undefined
): Promise<SlideElement | undefined> {
  const doc = await readXml(env.zip, partPath);
  const plotArea = descendants(doc, 'c:plotArea')[0];
  const plots = (plotArea?.children ?? []).filter((node) => /Chart$/.test(node.name) && child(node, 'c:ser'));
  const plot = plots[0];
  if (!plot) return undefined;
  const chartType = plotTypeOf(plot);
  const series = plots.flatMap((owner) => childrenOf(owner, 'c:ser').map((node) => ({ node, owner })))
    .sort((a, b) => seriesOrder(a.node) - seriesOrder(b.node));
  const axisIds = (owner: XmlNode) => childrenOf(owner, 'c:axId').map((node) => node.attrs.val).sort().join(' ');
  const calendar = descendants(doc, 'c:date1904')[0];
  const from1904 = Boolean(calendar) && !/^(?:0|false)$/.test(calendar!.attrs.val ?? '1');
  const categories = series.map(({ node }) => cachedCategories(child(node, 'c:cat'), from1904)).find((values) => values.length) ?? [];
  const grouping = child(plot, 'c:grouping')?.attrs.val;
  const chartSeries: ChartSeries[] = series.map(({ node: ser, owner }, index) => {
    const ownType = plotTypeOf(owner);
    const bubble = /^bubble/.test(localName(owner.name));
    const scatterStyle = child(owner, 'c:scatterStyle')?.attrs.val ?? 'marker';
    const marker = child(ser, 'c:marker');
    const line = path(ser, 'c:spPr', 'a:ln');
    const color = readColor(path(marker, 'c:spPr', 'a:solidFill'), env.color)
      ?? readColor(path(ser, 'c:spPr', 'a:solidFill'), env.color)
      ?? readColor(child(line, 'a:solidFill'), env.color);
    const data: ChartSeries = {
      name: cachedValues(child(ser, 'c:tx'))[0] || path(ser, 'c:tx', 'c:v')?.text || `Chuỗi ${index + 1}`,
      values: cachedValues(child(ser, 'c:val')).map((value) => Number(value) || 0),
      color: color ? css(color) : CHART_PALETTE[index % CHART_PALETTE.length],
    };
    if (ownType !== chartType) data.plotType = ownType;
    if (axisIds(owner) !== axisIds(plot)) data.secondaryAxis = true;
    if (ownType === 'scatter') {
      const xs = numericPoints(child(ser, 'c:xVal'));
      const ys = numericPoints(child(ser, 'c:yVal'));
      const pairs = [...ys].sort(([a], [b]) => a - b).filter(([i]) => xs.has(i));
      data.xValues = pairs.map(([i]) => xs.get(i)!);
      data.values = pairs.map(([, y]) => y);
      data.showLine = !bubble && /^(line|smooth)/.test(scatterStyle) && !child(line, 'a:noFill');
      const symbol = child(marker, 'c:symbol')?.attrs.val;
      data.markerSize = symbol === 'none' || (!marker && !/marker/i.test(scatterStyle))
        ? 0 : chartNumber(child(marker, 'c:size')?.attrs.val) ?? 5;
      if (bubble) {
        const sizes = numericPoints(child(ser, 'c:bubbleSize'));
        data.markerSize = 9;
        data.bubbleSizes = pairs.map(([i]) => sizes.get(i) ?? 1);
      }
    }
    return data;
  });
  const chart = descendants(doc, 'c:chart')[0];
  const axes = plotArea!.children.filter((node) => /(?:cat|val|date)Ax$/.test(node.name));
  const xAxis = axes.find((axis) => /^(b|t)$/.test(child(axis, 'c:axPos')?.attrs.val ?? ''));
  const yAxis = axes.find((axis) => /^(l|r)$/.test(child(axis, 'c:axPos')?.attrs.val ?? ''));
  return {
    id: env.nextId(),
    type: 'chart',
    ...percentBox(env, xfrm),
    chartType,
    chartTitle: chartText(child(chart, 'c:title')),
    chartGrouping: grouping === 'stacked' || grouping === 'percentStacked' ? grouping : undefined,
    chartGapWidth: chartNumber(child(plot, 'c:gapWidth')?.attrs.val),
    chartXAxis: chartAxis(xAxis),
    chartYAxis: chartAxis(yAxis),
    chartLegend: Boolean(child(chart, 'c:legend')),
    chartCategories: categories.length ? categories : Array.from({ length: Math.max(...chartSeries.map((s) => s.values.length)) }, (_, i) => String(i + 1)),
    chartSeries,
    groupId,
  };
}

async function frameElements(
  frame: XmlNode,
  env: SlideEnv,
  transform: Transform,
  groupId: string | undefined
): Promise<SlideElement[]> {
  const rawXfrm = readXfrm(child(frame, 'p:xfrm'));
  if (!rawXfrm) return [];
  const xfrm = applyTransform(rawXfrm, transform);
  const data = path(frame, 'a:graphic', 'a:graphicData');
  const table = child(data, 'a:tbl');
  if (table) return [tableElement(table, env, xfrm, groupId)];
  const chartRel = child(data, 'c:chart')?.attrs['r:id'];
  if (chartRel) {
    const target = env.rels.get(chartRel)?.target;
    const chart = target ? await chartElement(target, env, xfrm, groupId) : undefined;
    if (chart) return [chart];
    env.report.skipped.push('Một biểu đồ có kiểu chưa đọc được');
    return [];
  }
  const fallbackPicture = descendants(data, 'p:pic')[0];
  if (fallbackPicture) {
    const picture = await pictureElement(fallbackPicture, env, transform, groupId);
    if (picture) return [picture.crop ? picture : { ...picture, ...percentBox(env, xfrm) }];
  }
  if (child(data, 'dgm:relIds')) {
    const drawingPath = env.diagramDrawings.shift();
    const file = drawingPath ? env.zip.file(drawingPath) : null;
    if (drawingPath && file) {
      const xml = (await file.async('string')).replace(/<(\/?)dsp:/g, '<$1p:');
      const drawing = parseXml(xml);
      const tree = descendants(drawing, 'p:spTree')[0];
      const inner = shiftTransform(transform, rawXfrm.x, rawXfrm.y);
      const group = groupId ?? env.nextId().replace('el-', 'grp-');
      const savedRels = env.rels;
      env.rels = await readRels(env.zip, drawingPath);
      const elements = await treeElements(tree, env, inner, group, false);
      env.rels = savedRels;
      if (elements.length > 0) return elements;
    }
    env.report.skipped.push('Một sơ đồ SmartArt không có bản vẽ kèm theo');
    return [];
  }
  env.report.skipped.push('Một đối tượng nhúng (OLE) không có ảnh xem trước');
  return [];
}

const SHOW_JUMPS: Record<string, SlideLink['kind']> = { nextslide: 'next', previousslide: 'prev', firstslide: 'first', lastslide: 'last', endshow: 'end' };

function readShapeLink(node: XmlNode, env: SlideEnv): SlideLink | undefined {
  const props = node.children.map((item) => child(item, 'p:cNvPr')).find(Boolean);
  for (const [name, trigger] of [['a:hlinkClick', 'click'], ['a:hlinkHover', 'hover']] as const) {
    const link = child(props, name);
    if (!link) continue;
    const extra = { ...(link.attrs.tooltip ? { tooltip: link.attrs.tooltip } : {}), ...(trigger === 'hover' ? { trigger } : {}) };
    const jump = SHOW_JUMPS[/jump=(\w+)/i.exec(link.attrs.action ?? '')?.[1].toLowerCase() ?? ''];
    if (jump) return { kind: jump, ...extra };
    const rel = env.rels.get(link.attrs['r:id'] ?? '');
    const slideId = rel?.type.endsWith('/slide') ? env.slideIds.get(rel.target) : undefined;
    if (slideId) return { kind: 'slide', slideId, ...extra };
    const url = rel?.type.endsWith('/hyperlink') ? safeSlideLinkUrl(rel.target) : undefined;
    if (url) return { kind: /^mailto:/i.test(url) ? 'email' : 'url', url, ...extra };
  }
  return undefined;
}

function rememberShape(node: XmlNode, element: SlideElement, env: SlideEnv): SlideElement {
  const { id, name } = shapeIdOf(node);
  const link = readShapeLink(node, env);
  if (link) element.link = link;
  const props = node.children.map((item) => child(item, 'p:cNvPr')).find(Boolean);
  if (['1', 'true'].includes(props?.attrs.hidden ?? '')) element.hidden = true;
  if (props?.attrs.descr && element.type !== 'image') element.altText = props.attrs.descr;
  if (!env.shapeIds) return element;
  if (id) env.shapeIds.set(id, [element]);
  if (name?.startsWith('!!') && !element.name) element.name = name;
  return element;
}

function equationShape(alternate: XmlNode): XmlNode | undefined {
  const shapes = child(alternate, 'mc:Choice')?.children ?? [];
  return shapes.length === 1 && shapes[0].name === 'p:sp' && descendants(child(shapes[0], 'p:txBody'), 'a14:m').length ? shapes[0] : undefined;
}

async function treeElements(
  tree: XmlNode | undefined,
  env: SlideEnv,
  transform: Transform,
  groupId: string | undefined,
  skipPlaceholders: boolean
): Promise<SlideElement[]> {
  const elements: SlideElement[] = [];
  if (!tree) return elements;
  for (const raw of tree.children) {
    const equation = raw.name === 'mc:AlternateContent' ? equationShape(raw) : undefined;
    const fallback = child(raw, 'mc:Fallback');
    if (equation) {
      const pictured = descendants(fallback, 'a:blip').length ? await treeElements(fallback, env, transform, groupId, skipPlaceholders) : [];
      const picture = pictured.length === 1 && pictured[0].type === 'image' ? pictured[0] : undefined;
      if (picture) picture.equationBody = equationBodyXml(child(equation, 'p:txBody')!);
      elements.push(...(picture ? [picture] : await treeElements({ ...raw, children: [equation] }, env, transform, groupId, skipPlaceholders)));
      continue;
    }
    const nodes = raw.name === 'mc:AlternateContent' ? (fallback ?? child(raw, 'mc:Choice'))?.children ?? [] : [raw];
    for (const node of nodes) {
      if (node.name === 'p:sp' || node.name === 'p:cxnSp') {
        const parts = await shapeElements(node, env, transform, groupId, skipPlaceholders);
        for (const part of parts) elements.push(rememberShape(node, part, env));
        const shapeId = shapeIdOf(node).id;
        if (shapeId && parts.length > 1) env.shapeIds?.set(shapeId, parts);
      } else if (node.name === 'p:pic') {
        const element = await pictureElement(node, env, transform, groupId, skipPlaceholders);
        if (element) elements.push(rememberShape(node, element, env));
      } else if (node.name === 'p:graphicFrame') {
        const frames = await frameElements(node, env, transform, groupId);
        if (frames[0]) rememberShape(node, frames[0], env);
        const frameId = shapeIdOf(node).id;
        if (frameId && frames.length > 1) env.shapeIds?.set(frameId, frames);
        elements.push(...frames);
      } else if (node.name === 'p:grpSp') {
        const xfrmNode = path(node, 'p:grpSpPr', 'a:xfrm');
        const outer = readXfrm(xfrmNode);
        const chOff = child(xfrmNode, 'a:chOff');
        const chExt = child(xfrmNode, 'a:chExt');
        let inner = transform;
        if (outer && chOff && chExt) {
          const childCx = parseInt(chExt.attrs.cx ?? '0', 10) || outer.cx || 1;
          const childCy = parseInt(chExt.attrs.cy ?? '0', 10) || outer.cy || 1;
          const scaleX = outer.cx / childCx;
          const scaleY = outer.cy / childCy;
          inner = groupTransform(transform, outer, { x: parseInt(chOff.attrs.x ?? '0', 10), y: parseInt(chOff.attrs.y ?? '0', 10) }, scaleX, scaleY);
        }
        const group = groupId ?? env.nextId().replace('el-', 'grp-');
        const members = await treeElements(node, env, inner, group, skipPlaceholders);
        const groupLink = readShapeLink(node, env);
        if (groupLink) for (const member of members) member.link ??= groupLink;
        const groupShape = shapeIdOf(node).id;
        if (groupShape && members.length) env.shapeIds?.set(groupShape, members);
        elements.push(...members);
      }
    }
  }
  return elements;
}

async function readBackground(
  root: XmlNode | undefined,
  env: SlideEnv,
  rels: Map<string, Rel>
): Promise<SlideBackground | undefined> {
  const bg = path(root?.children[0], 'p:cSld', 'p:bg');
  if (!bg) return undefined;
  const fill = readFill(child(bg, 'p:bgPr'), env.color);
  if (fill?.kind === 'solid') return { type: 'solid', value: css(fill.color) };
  if (fill?.kind === 'gradient') return { type: 'gradient', value: fill.css };
  if (fill?.kind === 'image') {
    const src = await mediaFromRel(env, rels, fill.relId);
    if (src) return { type: 'image', value: `url("${src}") center / cover no-repeat` };
  }
  const reference = readColor(child(bg, 'p:bgRef'), env.color);
  return reference ? { type: 'solid', value: css(reference) } : undefined;
}

function readTransition(root: XmlNode | undefined): SlideTransition {
  const node = descendants(root, 'p:transition')[0];
  const transition: SlideTransition = { type: 'none', duration: 0.7 };
  if (!node) return transition;
  Object.assign(transition, readTransitionEffect(node));
  const duration = node.attrs['p14:dur'] ?? node.attrs.dur;
  if (duration) transition.duration = Math.max(0.1, parseInt(duration, 10) / 1000);
  else transition.duration = node.attrs.spd === 'slow' ? 1.2 : node.attrs.spd === 'med' ? 0.75 : 0.5;
  if (node.attrs.advTm) transition.advanceAfterSeconds = parseInt(node.attrs.advTm, 10) / 1000;
  if (isOff(node.attrs.advClick)) transition.advanceOnClick = false;
  return transition;
}

const readTheme = async (zip: JSZip, themePath: string | undefined): Promise<Theme> =>
  parseTheme(themePath ? await readXml(zip, themePath) : undefined);

function colorMapOverride(root: XmlNode | undefined): Record<string, string> {
  const override = child(child(root?.children[0], 'p:clrMapOvr'), 'a:overrideClrMapping');
  return override ? { ...override.attrs } : {};
}

async function readLayer(zip: JSZip, partPath: string | undefined): Promise<LayerInfo | undefined> {
  if (!partPath) return undefined;
  const root = await readXml(zip, partPath);
  if (!root) return undefined;
  return {
    root,
    partPath,
    rels: await readRels(zip, partPath),
    placeholders: collectPlaceholders(path(root.children[0], 'p:cSld', 'p:spTree')),
  };
}

async function readNotes(zip: JSZip, notesPath: string | undefined, footers: Pick<HeaderFooterSettings, 'notesHeader' | 'notesFooter'>): Promise<string> {
  const doc = notesPath ? await readXml(zip, notesPath) : undefined;
  for (const sp of descendants(doc, 'p:sp')) {
    const type = path(sp, 'p:nvSpPr', 'p:nvPr', 'p:ph')?.attrs.type;
    const text = type === 'hdr' || type === 'ftr' ? descendants(sp, 'a:t').map((node) => node.text).join('').trim() : '';
    if (text) footers[type === 'hdr' ? 'notesHeader' : 'notesFooter'] ??= text;
  }
  for (const sp of descendants(doc, 'p:sp')) {
    if (path(sp, 'p:nvSpPr', 'p:nvPr', 'p:ph')?.attrs.type !== 'body') continue;
    return childrenOf(child(sp, 'p:txBody'), 'a:p')
      .map((paragraph) => paragraphText(paragraph).replace(/\r\n?/g, '\n'))
      .join('\n')
      .trim();
  }
  return '';
}

export async function importPptxDetailed(
  buffer: ArrayBuffer,
  fileName: string
): Promise<{ presentation: PresentationData; report: PptxImportReport }> {
  const zip = await openOfficeZip(buffer).catch((error) => {
    if (error instanceof Error && /^(Tệp Office|Nội dung giải nén)/.test(error.message)) throw error;
    throw new Error('Không đọc được tệp PowerPoint. Hãy kiểm tra định dạng và nội dung tệp.', { cause: error });
  });
  const report: PptxImportReport = { slides: 0, elements: 0, skipped: [] };
  const presentationPath = 'ppt/presentation.xml';
  const presentationDoc = await readXml(zip, presentationPath);
  if (!child(presentationDoc, 'p:presentation')) throw new Error('Tệp không phải bài trình chiếu PowerPoint hợp lệ.');
  const presentationRels = await readRels(zip, presentationPath);

  let slidePaths = childrenOf(path(presentationDoc, 'p:presentation', 'p:sldIdLst'), 'p:sldId').map((node, index) => {
    const target = presentationRels.get(node.attrs['r:id'] ?? '')?.target;
    if (!target || !zip.file(target)) throw new Error(`Thiếu dữ liệu trang chiếu ${index + 1}.`);
    return target;
  });
  if (slidePaths.length === 0) {
    slidePaths = Object.keys(zip.files)
      .filter((name) => /^ppt\/slides\/slide\d+\.xml$/i.test(name))
      .sort((a, b) => parseInt(a.match(/\d+/)![0], 10) - parseInt(b.match(/\d+/)![0], 10));
  }
  if (slidePaths.length === 0) throw new Error('Tệp PowerPoint không có trang chiếu để mở.');

  const size = descendants(presentationDoc, 'p:sldSz')[0];
  const slideCx = parseInt(size?.attrs.cx ?? '12192000', 10) || 12192000;
  const slideCy = parseInt(size?.attrs.cy ?? '6858000', 10) || 6858000;
  const aspectRatio: PresentationData['aspectRatio'] = nearestAspect(slideCx / slideCy);
  const canvasH = 540;
  const canvasW = slideBaseWidth(aspectRatio);

  const layerCache = new Map<string, Promise<LayerInfo | undefined>>();
  const tableStyleDoc = await readXml(zip, relByType(presentationRels, '/tableStyles') ?? 'ppt/tableStyles.xml');
  const tableStyles = child(tableStyleDoc, 'a:tblStyleLst');
  const themeCache = new Map<string, Promise<Theme>>();
  const mediaCache = new Map<string, Promise<string | null>>();
  const getLayer = (partPath: string | undefined) => {
    if (!partPath) return Promise.resolve(undefined);
    if (!layerCache.has(partPath)) layerCache.set(partPath, readLayer(zip, partPath));
    return layerCache.get(partPath)!;
  };
  const getTheme = (themePath: string | undefined) => {
    const key = themePath ?? '';
    if (!themeCache.has(key)) themeCache.set(key, readTheme(zip, themePath));
    return themeCache.get(key)!;
  };

  const stamp = Date.now();
  const slideIds = new Map(slidePaths.map((partPath, index) => [partPath, `imported-slide-${index + 1}-${stamp}`]));
  let counter = 0;
  const slides: SlideData[] = [];
  const footers: (HeaderFooterSettings | undefined)[] = [];
  const notesFooters: Pick<HeaderFooterSettings, 'notesHeader' | 'notesFooter'> = {};
  let watermark: SlideWatermark | undefined;
  const commentAuthors = readCommentAuthors(await readXml(zip, relByType(presentationRels, '/authors') ?? ''), await readXml(zip, relByType(presentationRels, '/commentAuthors') ?? ''));
  const slideNodes = childrenOf(path(presentationDoc, 'p:presentation', 'p:sldIdLst'), 'p:sldId');
  const sections = descendants(presentationDoc, 'p14:section').map((node, position) => ({
    id: `imported-section-${position + 1}-${stamp}`,
    name: node.attrs.name ?? '',
    slides: descendants(node, 'p14:sldId').map((slide) => slide.attrs.id),
  }));

  for (let index = 0; index < slidePaths.length; index++) {
    const partPath = slidePaths[index];
    const root = await readXml(zip, partPath);
    if (!root || !path(root, 'p:sld', 'p:cSld', 'p:spTree')) throw new Error(`Dữ liệu trang chiếu ${index + 1} không hợp lệ.`);
    const rels = await readRels(zip, partPath);
    const layout = await getLayer(relByType(rels, '/slideLayout'));
    const master = await getLayer(layout ? relByType(layout.rels, '/slideMaster') : undefined);
    const theme = await getTheme(master ? relByType(master.rels, '/theme') : relByType(presentationRels, '/theme'));
    const clrMapNode = child(master?.root.children[0], 'p:clrMap');
    const env: SlideEnv = {
      zip,
      tableStyles,
      slideIds,
      color: { theme, clrMap: { ...DEFAULT_CLR_MAP, ...(clrMapNode?.attrs ?? {}) } },
      slideCx,
      slideCy,
      canvasW,
      canvasH,
      rels,
      partPath,
      layout,
      master,
      txStyles: child(master?.root.children[0], 'p:txStyles'),
      slideNumber: index + 1,
      report,
      nextId: () => `el-${stamp}-${counter++}`,
      mediaCache,
      diagramDrawings: [...rels.values()].filter((rel) => rel.type.endsWith('/diagramDrawing')).map((rel) => rel.target),
    };

    const slideNode = root.children[0];
    const elements: SlideElement[] = [];
    const hideBackground = isOff(slideNode?.attrs.showMasterSp);
    const showMaster = !hideBackground && !isOff(layout?.root.children[0]?.attrs.showMasterSp);
    const masterMap = env.color.clrMap;
    const layoutMap = { ...masterMap, ...colorMapOverride(layout?.root) };
    for (const layer of [showMaster ? master : undefined, hideBackground ? undefined : layout]) {
      if (!layer) continue;
      env.color = { theme, clrMap: layer === layout ? layoutMap : masterMap };
      env.rels = layer.rels;
      env.mediaLimit = MASTER_MEDIA_LIMIT;
      env.diagramDrawings = [];
      elements.push(...(await treeElements(path(layer.root.children[0], 'p:cSld', 'p:spTree'), env, IDENTITY, undefined, true)));
    }
    env.color = { theme, clrMap: { ...layoutMap, ...colorMapOverride(root) } };
    env.rels = rels;
    env.mediaLimit = undefined;
    env.shapeIds = new Map();
    env.diagramDrawings = [...rels.values()].filter((rel) => rel.type.endsWith('/diagramDrawing')).map((rel) => rel.target);
    const slideTree = path(slideNode, 'p:cSld', 'p:spTree');
    const slideWatermark = await takeWatermark(slideTree, env);
    if (slideWatermark && !watermark) watermark = slideWatermark;
    const animated = new Set(descendants(descendants(root, 'p:timing')[0], 'p:spTgt').map((node) => node.attrs.spid));
    footers.push(takeHeaderFooter(slideTree, env, animated));
    elements.push(...(await treeElements(slideTree, env, IDENTITY, undefined, false)));
    readSlideAnimations(root, env.shapeIds, slideCx / slideCy);
    const shapeIds = env.shapeIds;
    env.shapeIds = undefined;
    const comments: SlideComment[] = [];
    for (const rel of rels.values()) {
      if (rel.type.endsWith('/comments')) comments.push(...readCommentList(await readXml(zip, rel.target), commentAuthors, { cx: slideCx, cy: slideCy }, (id) => shapeIds.get(id)?.[0]?.id));
    }
    for (const [id, members] of shapeIds) {
      for (const member of members) if (Number(id)) member.sourceShapeId ??= Number(id);
    }

    const background =
      (await readBackground(root, env, rels)) ??
      (layout ? await readBackground(layout.root, env, layout.rels) : undefined) ??
      (master ? await readBackground(master.root, env, master.rels) : undefined) ?? { type: 'solid' as const, value: '#FFFFFF' };

    elements.forEach((element, order) => {
      element.zIndex = 10 + order;
    });
    report.elements += elements.length;
    slides.push({
      id: slideIds.get(partPath)!,
      layout: index === 0 ? 'title' : 'title-content',
      background,
      transition: readTransition(root),
      notes: await readNotes(zip, relByType(rels, '/notesSlide'), notesFooters),
      hidden: isOff(slideNode?.attrs.show) ? true : undefined,
      ...(comments.length ? { comments } : {}),
      ...(sections.length ? { sectionId: sections.find((section) => section.slides.includes(slideNodes[index]?.attrs.id))?.id } : {}),
      elements,
    });
  }

  const slideOfRel = (id: string | undefined) => slideIds.get(presentationRels.get(id ?? '')?.target ?? '');
  const customShows = descendants(presentationDoc, 'p:custShow').flatMap((show, position) => {
    const shown = descendants(show, 'p:sld').flatMap((node) => slideOfRel(node.attrs['r:id']) ?? []);
    return shown.length ? [{ id: `imported-show-${position + 1}-${stamp}`, name: show.attrs.name ?? '', slideIds: shown }] : [];
  });
  report.slides = slides.length;
  const headerFooter = shareHeaderFooter(slides, footers, notesFooters);
  report.skipped = [...new Set(report.skipped)];
  return {
    presentation: { aspectRatio, themeId: 'office-classic', title: fileName, slides, ...(customShows.length ? { customShows } : {}), ...(sections.length ? { sections: sections.map(({ id, name }) => ({ id, name })) } : {}), ...(watermark ? { watermark } : {}), ...(headerFooter ? { headerFooter } : {}) },
    report,
  };
}

export async function importFromPptx(buffer: ArrayBuffer, fileName: string): Promise<PresentationData> {
  return (await importPptxDetailed(buffer, fileName)).presentation;
}
