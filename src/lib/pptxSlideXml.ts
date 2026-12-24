import { animatedText, animationTimingXml, mediaTiming, slideAnimationTargets } from './pptxAnimationExport';
import { parseCssColor } from './pptxColor';
import { FOOTER_NAMES, dateFieldRun, footerPlaceholder, numberFieldRun } from './pptxHeaderFooter';
import { linkedPictureTarget } from './linkedPictures';
import { transitionXml } from './pptxTransitions';
import { safeEquation, safeEquationBody, withEquationFallback } from './slideEquations';
import { elementAnimations } from './slideEffects';
import { safeSlideLinkUrl } from './slideTextLinks';
import { activeGeometry, parseSimplePath } from './slideShapes';
import { runFormat, usableMarks } from './slideTextMarks';
import type { ShapeGeometry, SlideData, SlideElement, SlideLink } from './slideTypes';

const TOKEN = 'MinhElement';
export const elementToken = (index: number) => `${TOKEN}${index}`;
export const capsToken = (caps: 'all' | 'small') => `x-caps-${caps}`;
export const equationToken = (index: number) => `x-equation-${index}`;

const TOKEN_LANG = /lang="x-(caps|equation)-(\w+)"(?: altLang="en-US")?/g;
const EQUATION_RUN = /<a:r><a:rPr lang="x-equation-(\d+)"(?:(?!<\/a:r>)[\s\S])*<\/a:r>/g;

const plainTokens = (xml: string) => xml.replace(TOKEN_LANG, (_, kind: string, value: string) => `lang="en-US"${kind === 'caps' ? ` cap="${value}"` : ''}`);

function applyEquations(xml: string, el: SlideElement): string {
  let found = false;
  const choice = xml.replace(EQUATION_RUN, (source, index: string) => {
    const equation = safeEquation(el.textMarks?.[Number(index)]?.equation);
    found ||= Boolean(equation);
    return equation || source;
  });
  const fallback = plainTokens(xml);
  if (found) return withEquationFallback(plainTokens(choice), fallback);
  const body = el.type === 'image' ? safeEquationBody(el.equationBody) : '';
  const frame = body && /<a:xfrm\b[\s\S]*?<\/a:xfrm>/.exec(xml)?.[0];
  const identity = frame && /<p:cNvPr\b[^>]*?(?=\/?>)/.exec(xml)?.[0];
  if (!identity) return fallback;
  return withEquationFallback(`<p:sp><p:nvSpPr>${identity}/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr>${frame}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>${body}</p:sp>`, fallback);
}

const OFFICE_REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const SHAPES = /<p:(sp|pic|graphicFrame|cxnSp)>[\s\S]*?<\/p:\1>/g;
const MASK_SHAPES: Record<string, string> = { rounded: 'roundRect', hexagon: 'hexagon', star: 'star5', diamond: 'diamond' };

const escapeXml = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function splitArguments(value: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (const char of value) {
    if (char === '(') depth += 1;
    if (char === ')') depth -= 1;
    if (char === ',' && depth === 0) {
      parts.push(current.trim());
      current = '';
    } else current += char;
  }
  return [...parts, current.trim()].filter(Boolean);
}

const SIDE_ANGLES: Record<string, number> = { top: 0, right: 90, bottom: 180, left: 270, 'top right': 45, 'right top': 45, 'bottom right': 135, 'right bottom': 135, 'bottom left': 225, 'left bottom': 225, 'top left': 315, 'left top': 315 };

function gradientAngle(part: string): number | undefined {
  const match = /^(-?[\d.]+)(deg|turn|rad)$/i.exec(part);
  if (match) return Number(match[1]) * ({ deg: 1, turn: 360, rad: 180 / Math.PI }[match[2].toLowerCase()] ?? 1);
  return /^to /i.test(part) ? SIDE_ANGLES[part.slice(3).trim().toLowerCase()] : undefined;
}

function colorAlpha(color: string): number {
  const rgba = /^rgba?\(([^)]*)\)$/i.exec(color)?.[1].split(/[\s,/]+/).filter(Boolean) ?? [];
  const alpha = rgba[3] ? (rgba[3].endsWith('%') ? parseFloat(rgba[3]) / 100 : Number(rgba[3])) : /^#[0-9a-f]{8}$/i.test(color) ? parseInt(color.slice(7), 16) / 255 : 1;
  return Number.isFinite(alpha) ? Math.max(0, Math.min(1, alpha)) : 1;
}

export function gradientFillXml(gradient: string | undefined, opacity = 1): string | null {
  const match = /^\s*(linear|radial)-gradient\(([\s\S]*)\)\s*$/i.exec(gradient ?? '');
  if (!match) return null;
  const radial = match[1].toLowerCase() === 'radial';
  const parts = splitArguments(match[2]);
  const angle = radial ? undefined : gradientAngle(parts[0] ?? '');
  const isStop = (part: string) => /^(#|rgba?\(|[a-z]+(\s|$))/i.test(part) && !/^(to|circle|ellipse|closest|farthest|at)\b/i.test(part);
  const stops: { color: string; alpha: number; pos?: number }[] = [];
  for (const part of angle === undefined && !isStop(parts[0] ?? '') ? parts.slice(1) : angle === undefined ? parts : parts.slice(1)) {
    const stop = /^(#[0-9a-f]+|rgba?\([^)]*\)|[a-z]+)(?:\s+(-?[\d.]+)%)?(?:\s+-?[\d.]+%)?$/i.exec(part);
    if (!stop) return null;
    const color = parseCssColor(stop[1]);
    const clear = /^transparent$/i.test(stop[1]) || colorAlpha(stop[1]) === 0;
    if (!color && !clear) return null;
    stops.push({ color: color ?? 'FFFFFF', alpha: clear ? 0 : colorAlpha(stop[1]), pos: stop[2] === undefined ? undefined : Number(stop[2]) });
  }
  if (stops.length < 2) return null;
  stops[0].pos ??= 0;
  stops[stops.length - 1].pos ??= 100;
  for (let index = 1; index < stops.length; index += 1) {
    if (stops[index].pos !== undefined) continue;
    let next = index;
    while (stops[next].pos === undefined) next += 1;
    const start = stops[index - 1].pos!;
    stops[index].pos = start + (stops[next].pos! - start) / (next - index + 1);
  }
  let floor = 0;
  const list = stops.map((stop) => {
    floor = Math.max(floor, Math.min(100, Math.max(0, stop.pos!)));
    const alpha = Math.round(stop.alpha * opacity * 100000);
    return `<a:gs pos="${Math.round(floor * 1000)}"><a:srgbClr val="${stop.color}"${alpha < 100000 ? `><a:alpha val="${alpha}"/></a:srgbClr>` : '/>'}</a:gs>`;
  });
  const shade = radial
    ? '<a:path path="circle"><a:fillToRect l="50000" t="50000" r="50000" b="50000"/></a:path>'
    : `<a:lin ang="${Math.round(((((angle ?? 180) - 90) % 360) + 360) % 360 * 60000)}" scaled="0"/>`;
  return `<a:gradFill rotWithShape="1"><a:gsLst>${list.join('')}</a:gsLst>${shade}</a:gradFill>`;
}

const SOLID = /<a:solidFill>[\s\S]*?<\/a:solidFill>/;
const LEVEL_STEP_EMU = 28 * 12700;

const applyLevels = (xml: string, el: SlideElement) =>
  el.textParagraphs?.length ? xml.replace(/ lvl="(\d)" indent="0" marL="0"/g, (_, level: string) => ` lvl="${level}" indent="0" marL="${Number(level) * LEVEL_STEP_EMU}"`) : xml;

function applyShapeGradient(xml: string, el: SlideElement): string {
  if (el.type !== 'shape' || el.fillType === 'none') return xml;
  const fill = gradientFillXml(el.fillType === 'gradient' ? el.gradient : el.fill, el.opacity ?? 1);
  if (!fill) return xml;
  return xml.replace(/(<\/a:(?:prst|cust)Geom>\s*)<a:solidFill>[\s\S]*?<\/a:solidFill>/, (_, before: string) => before + fill);
}

function applyTextGradient(xml: string, el: SlideElement): string {
  const fill = el.text ? gradientFillXml(el.textGradient) : null;
  if (!fill) return xml;
  const own = new Set(usableMarks(el).flatMap((mark) => parseCssColor(runFormat(mark).color) ?? []));
  return xml.replace(/<a:(rPr|endParaRPr)\b[^>]*>[\s\S]*?<\/a:\1>/g, (run) => {
    const outline = /<a:ln\b[^>]*>[\s\S]*?<\/a:ln>/.exec(run)?.[0] ?? '';
    const rest = outline ? run.replace(outline, '<minh/>') : run;
    if (own.has(/<a:srgbClr val="(\w+)"/.exec(SOLID.exec(rest)?.[0] ?? '')?.[1] ?? '')) return run;
    return rest.replace(SOLID, () => fill).replace('<minh/>', () => outline);
  });
}

const SHOW_JUMPS: Partial<Record<SlideLink['kind'], string>> = { next: 'nextslide', prev: 'previousslide', first: 'firstslide', last: 'lastslide', end: 'endshow' };

type Relate = (type: 'hyperlink' | 'slide' | 'image', target: string) => string;

function linkXml(link: SlideLink, slides: SlideData[], relate: Relate): string {
  const tooltip = link.tooltip ? ` tooltip="${escapeXml(link.tooltip)}"` : '';
  const write = (id: string, action: string) => `<a:${link.trigger === 'hover' ? 'hlinkHover' : 'hlinkClick'} r:id="${id}"${action ? ` action="${action}"` : ''}${tooltip}/>`;
  const jump = SHOW_JUMPS[link.kind];
  if (jump) return write('', `ppaction://hlinkshowjump?jump=${jump}`);
  if (link.kind === 'slide') {
    const index = slides.findIndex((slide) => slide.id === link.slideId);
    return index < 0 ? '' : write(relate('slide', `slide${index + 1}.xml`), 'ppaction://hlinksldjump');
  }
  const typed = link.url?.trim() ?? '';
  const url = safeSlideLinkUrl(link.kind === 'email' && !/^mailto:/i.test(typed) ? `mailto:${typed}` : typed);
  return url ? write(relate('hyperlink', url), '') : '';
}

function applyIdentity(xml: string, el: SlideElement, id: string, slides: SlideData[], relate: Relate): string {
  return xml.replace(/<p:cNvPr\b([^>]*?)(?:\/>|>([\s\S]*?)<\/p:cNvPr>)/, (_, attrs: string, body = '') => {
    const alt = el.altText ?? el.alt;
    const kept = attrs.replace(/\sname="[^"]*"/, ` name="${escapeXml(el.name || `Shape ${id}`)}"`).replace(/\sdescr="[^"]*"/, '');
    const link = el.link && !xml.includes('ppaction://media') ? linkXml(el.link, slides, relate) : '';
    const children = link ? link + body.replace(/<a:hlink(Click|Hover)\b[^>]*\/>/g, '') : body;
    const all = `${kept}${alt ? ` descr="${escapeXml(alt)}"` : ''}${el.hidden ? ' hidden="1"' : ''}`;
    return children ? `<p:cNvPr${all}>${children}</p:cNvPr>` : `<p:cNvPr${all}/>`;
  });
}

const GEOMETRY_UNIT = 1000;
const PATH_NODES: Record<string, string> = { M: 'moveTo', L: 'lnTo', C: 'cubicBezTo', Q: 'quadBezTo' };

function geometryXml(geometry: ShapeGeometry): string {
  if (geometry.prst) {
    const guides = Object.entries(geometry.adjust ?? {}).filter(([name, value]) => /^\w+$/.test(name) && Number.isFinite(value));
    return `<a:prstGeom prst="${escapeXml(geometry.prst)}"><a:avLst>${guides.map(([name, value]) => `<a:gd name="${name}" fmla="val ${Math.round(value)}"/>`).join('')}</a:avLst></a:prstGeom>`;
  }
  const size = 100 * GEOMETRY_UNIT;
  const paths = geometry.paths.filter((path) => path.tone !== 'stroke').map((path) => {
    const nodes = parseSimplePath(path.d).map(({ type, points }) => {
      if (type === 'Z') return '<a:close/>';
      const pairs = Array.from({ length: Math.floor(points.length / 2) }, (_, index) => `<a:pt x="${Math.round(points[index * 2] * GEOMETRY_UNIT)}" y="${Math.round(points[index * 2 + 1] * GEOMETRY_UNIT)}"/>`);
      return `<a:${PATH_NODES[type]}>${pairs.join('')}</a:${PATH_NODES[type]}>`;
    });
    return `<a:path w="${size}" h="${size}"${path.tone ? ` fill="${path.tone}"` : ''}${path.outline === false ? ' stroke="0"' : ''}>${nodes.join('')}</a:path>`;
  });
  return `<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="l" t="t" r="r" b="b"/><a:pathLst>${paths.join('')}</a:pathLst></a:custGeom>`;
}

function trimmedVideo(xml: string, video: SlideElement['videoData']): string {
  const ms = (seconds: number | undefined) => Math.max(0, Math.round((Number(seconds) || 0) * 1000));
  const [start, tail] = [ms(video?.trimStart), ms(video?.trimTail)];
  if (!start && !tail) return xml;
  return xml.replace(/<p14:media\b([^>]*?)\/>/, (_, attributes: string) => `<p14:media${attributes}><p14:trim${start ? ` st="${start}"` : ''}${tail ? ` end="${tail}"` : ''}/></p14:media>`);
}

function applyElement(xml: string, el: SlideElement, id: string, slides: SlideData[], relate: Relate): string {
  let result = applyLevels(applyTextGradient(applyShapeGradient(applyIdentity(xml, el, id, slides, relate), el), el), el);
  if (el.field === 'slide-number') result = numberFieldRun(result);
  if (el.field === 'date') result = dateFieldRun(result, el.fieldFormat);
  const geometry = el.type === 'shape' ? activeGeometry(el) : undefined;
  if (geometry) result = result.replace(/<a:prstGeom\b[\s\S]*?<\/a:prstGeom>/, () => geometryXml(geometry));
  if (el.type === 'audio') result = result.replace(/<a:videoFile\b/, '<a:audioFile');
  if (el.type === 'video') result = trimmedVideo(result, el.videoData);
  if (el.textColumns && el.textColumns > 1) result = result.replace(/<a:bodyPr\b/, `<a:bodyPr numCol="${Math.min(16, Math.round(el.textColumns))}" spcCol="228600"`);
  const linked = el.type === 'image' ? linkedPictureTarget(el) : '';
  if (linked) result = result.replace(/<a:blip\b[^>]*>/, (tag) => tag.replace(/\br:embed="[^"]*"/, () => `r:link="${relate('image', linked)}"`));
  const mask = el.type === 'image' ? MASK_SHAPES[el.imageMask ?? ''] : undefined;
  return applyEquations(mask ? result.replace(/<a:prstGeom prst="rect">/, `<a:prstGeom prst="${mask}">`) : result, el);
}

type Segment = { xml: string; id: number; element?: SlideElement };

const animationShape = (element: SlideElement) =>
  JSON.stringify(elementAnimations(element).map(({ type, category, duration, delay, direction, repeat, autoReverse, motionPathCoords }) => [type, category, duration, delay, direction, repeat, autoReverse, motionPathCoords]));

function segmentBounds(xml: string): [number, number, number, number] | undefined {
  const match = /<(?:a|p):xfrm([^>]*)>\s*<a:off x="(-?\d+)" y="(-?\d+)"\/>\s*<a:ext cx="(\d+)" cy="(\d+)"\/>/.exec(xml);
  if (!match) return undefined;
  const [x, y, w, h] = match.slice(2, 6).map(Number);
  const angle = (Number(/\brot="(-?\d+)"/.exec(match[1])?.[1] ?? 0) / 60000) * (Math.PI / 180);
  const halfW = (Math.abs(w * Math.cos(angle)) + Math.abs(h * Math.sin(angle))) / 2;
  const halfH = (Math.abs(w * Math.sin(angle)) + Math.abs(h * Math.cos(angle))) / 2;
  return [x + w / 2 - halfW, y + h / 2 - halfH, x + w / 2 + halfW, y + h / 2 + halfH];
}

function groupable(members: Segment[], triggers: Set<string>): boolean {
  if (new Set(members.map((member) => member.element?.id)).size < 2) return false;
  if (members.some((member) => member.xml.includes('<a:tbl>') || member.element?.type === 'audio' || member.element?.type === 'video' || elementAnimations(member.element!).some((animation) => animatedText(member.element!, animation)) || triggers.has(member.element!.id))) return false;
  return new Set(members.map((member) => animationShape(member.element!))).size === 1;
}

function groupXml(members: Segment[], id: number): string | null {
  const boxes = members.map((member) => segmentBounds(member.xml));
  if (boxes.some((box) => !box)) return null;
  const known = boxes as [number, number, number, number][];
  const edge = (index: number, pick: (...values: number[]) => number) => Math.round(pick(...known.map((box) => box[index])));
  const [left, top, right, bottom] = [edge(0, Math.min), edge(1, Math.min), edge(2, Math.max), edge(3, Math.max)];
  const [off, ext] = [`x="${left}" y="${top}"`, `cx="${right - left}" cy="${bottom - top}"`];
  return `<p:grpSp><p:nvGrpSpPr><p:cNvPr id="${id}" name="Group ${id}"/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off ${off}/><a:ext ${ext}/><a:chOff ${off}/><a:chExt ${ext}/></a:xfrm></p:grpSpPr>${members.map((member) => member.xml).join('')}</p:grpSp>`;
}

export type SlideXmlInput = { xml: string; rels: string; slide: SlideData; slides: SlideData[]; ratio: number; dateFormat?: string };

export function finishSlideXml({ xml, rels, slide, slides, ratio, dateFormat }: SlideXmlInput): { xml: string; rels: string; shapeIds: Map<string, number> } {
  let relationships = rels;
  let nextRel = Math.max(0, ...[...rels.matchAll(/\bId="rId(\d+)"/g)].map((match) => Number(match[1]))) + 1;
  const relate: Relate = (type, target) => {
    const id = `rId${nextRel++}`;
    const entry = `<Relationship Id="${id}" Type="${OFFICE_REL}/${type}" Target="${escapeXml(target)}"${type !== 'slide' ? ' TargetMode="External"' : ''}/>`;
    relationships = relationships.replace('</Relationships>', () => `${entry}</Relationships>`);
    return id;
  };
  const ids = new Map<string, number[]>();
  const segments: Segment[] = [...xml.matchAll(SHAPES)].map(([source]) => {
    const [, rawId = '0', name = ''] = /<p:cNvPr id="(\d+)" name="([^"]*)"/.exec(source) ?? [];
    const id = Number(rawId);
    const footer = Object.values(FOOTER_NAMES).includes(name) ? footerPlaceholder(source, name, id, dateFormat) : undefined;
    if (footer) return { id, xml: footer };
    if (!name.startsWith(TOKEN)) return { id, xml: source };
    const element = slide.elements[Number(name.slice(TOKEN.length))];
    ids.set(name, [...(ids.get(name) ?? []), id]);
    return { id, element, xml: element ? applyElement(source, element, rawId, slides, relate) : source };
  });
  const triggers = new Set(slide.elements.flatMap((element) => elementAnimations(element).flatMap((animation) => animation.triggerElementId ?? [])));
  let highest = Math.max(1, ...segments.map((segment) => segment.id));
  const tokenOf = (element: SlideElement) => elementToken(slide.elements.indexOf(element));
  const parts: string[] = [];
  for (let start = 0; start < segments.length; ) {
    const groupId = segments[start].element?.groupId;
    let end = start + 1;
    while (groupId && end < segments.length && segments[end].element?.groupId === groupId) end += 1;
    const members = segments.slice(start, end);
    const grouped = groupId && groupable(members, triggers) ? groupXml(members, highest + 1) : null;
    if (grouped) {
      highest += 1;
      members.forEach((member, index) => ids.set(tokenOf(member.element!), index === 0 ? [highest] : []));
      ids.set(tokenOf(members[0].element!), [highest]);
    }
    parts.push(...(grouped ? [grouped, ...members.slice(1).map(() => '')] : members.map((member) => member.xml)));
    start = end;
  }
  let position = 0;
  let result = xml.replace(SHAPES, () => parts[position++]);
  relationships = relationships.replace(/<Relationship\b[^>]*\/image"[^>]*\/>/g, (tag) => (result.includes(`"${/\bId="([^"]*)"/.exec(tag)?.[1]}"`) ? tag : ''));
  const background = slide.background?.type === 'image' ? null : gradientFillXml(slide.background?.value);
  if (background) result = result.replace(/(<p:bg><p:bgPr>)<a:solidFill>[\s\S]*?<\/a:solidFill>/, (_, before: string) => before + background);
  const transition = transitionXml(slide.transition);
  if (transition && !result.includes('<p:transition')) result = result.replace('</p:sld>', () => `${transition}</p:sld>`);
  const timing = animationTimingXml(slideAnimationTargets(slide.elements, tokenOf), ids, ratio, segments.flatMap(({ element, id, xml: source }) => (element && source.includes('ppaction://media') ? mediaTiming(element, id) ?? [] : [])));
  if (timing && !result.includes('<p:timing')) result = result.replace('</p:sld>', () => `${timing}</p:sld>`);
  const shapeIds = new Map<string, number>();
  for (const { element, id } of segments) if (element && !shapeIds.has(element.id)) shapeIds.set(element.id, id);
  return { xml: result, rels: relationships, shapeIds };
}
