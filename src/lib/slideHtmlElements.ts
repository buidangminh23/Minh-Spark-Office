import { chartMarkup, cssValue, escapeHtml, finite } from './slideChartSvg';
import { activeGeometry, getShapeDef, isFilledPath, shapeDrawing, shapeMaskUrl, TONE_OVERLAYS } from './slideShapes';
import { iconSvg } from './slideIconImage';
import { displayText, listMarker } from './slideTextOps';
import { safeSlideLinkUrl } from './slideTextLinks';
import { boxDecoration, capsStyle, decoratesRuns, hasTextRanges, highlightsRuns, lineFormats, pieceStyler, showsBullet, slideTextPieces, withBullet, type PieceStyle } from './slideTextMarks';
import { tableCellStyle, tableFractions } from './slideTable';
import { tableSpanLookup } from './slideTableMerge';
import { masterForSlide } from './slideHeaderFooter';
import type { PresentationData, SlideData, SlideElement } from './slideTypes';

const css = (styles: Record<string, string | number | undefined>) =>
  Object.entries(styles).filter(([, value]) => value !== undefined && value !== '').map(([name, value]) => `${name}:${cssValue(value)}`).join(';');
const units = (value: number) => `calc(${value} * var(--unit))`;

const INDENT_STEP = 28;
const MASKS: Record<string, string> = {
  circle: 'circle(50% at 50% 50%)',
  hexagon: 'polygon(25% 0%, 75% 0%, 100% 50%, 75% 100%, 25% 100%, 0% 50%)',
  star: 'polygon(50% 0%, 61% 35%, 98% 35%, 68% 57%, 79% 91%, 50% 70%, 21% 91%, 32% 57%, 2% 35%, 39% 35%)',
  diamond: 'polygon(50% 0%, 100% 50%, 50% 100%, 0% 50%)',
  rounded: 'inset(0 round 16px)',
};

function linkHref(link: { kind: string; url?: string; slideId?: string }, slides: SlideData[]): string {
  if (link.kind === 'slide') {
    const index = slides.filter((slide) => !slide.hidden).findIndex((slide) => slide.id === link.slideId);
    return index < 0 ? '' : `#slide-${index}`;
  }
  if (['next', 'prev', 'first', 'last'].includes(link.kind)) return `#${link.kind}`;
  const typed = link.url?.trim() ?? '';
  return safeSlideLinkUrl(link.kind === 'email' && !/^mailto:/i.test(typed) ? `mailto:${typed}` : typed) ?? '';
}

export function elementHref(el: SlideElement, slides: SlideData[]): string {
  if (el.link) return linkHref(el.link, slides);
  return el.type === 'zoom' && el.zoomSlideId ? linkHref({ kind: 'slide', slideId: el.zoomSlideId }, slides) : '';
}

const anchor = (href: string, body: string) => (href ? `<a href="${escapeHtml(href)}"${href.startsWith('#') ? '' : ' target="_blank" rel="noopener noreferrer"'} style="color:inherit">${body}</a>` : body);

const hyphenated = (style: object) => Object.fromEntries(Object.entries(style).map(([name, value]) => [name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`), value as string | number]));

const markedText = (text: string, style: PieceStyle | undefined) => (style ? `<span style="${css(hyphenated(style))}">${escapeHtml(text)}</span>` : escapeHtml(text));

export function textMarkup(el: SlideElement, slideIndex: number, slides: SlideData[]): string {
  const text = displayText(el, slideIndex);
  const formats = lineFormats(el);
  const styleOf = pieceStyler(el, units);
  const plain = text.split('\n');
  let offset = 0;
  const rows = plain.map((line) => {
    const start = offset;
    offset += line.length + 1;
    const format = formats.get(start);
    const bulletAt = showsBullet(line, format);
    const pieces = line ? slideTextPieces(text, start, start + line.length, el.field ? undefined : el.textLinks, el.field ? undefined : el.textMarks) : [];
    const body = pieces.map((piece) => {
      const { link, mark } = piece;
      const content = markedText(withBullet(piece, bulletAt < 0 ? -1 : start + bulletAt, format?.bullet), styleOf({ mark }));
      return link ? anchor(linkHref({ ...link, kind: link.slideId ? 'slide' : 'url' }, slides), content) : content;
    });
    return { body: body.join(''), format };
  });
  const inner = el.textGradient
    ? css({ 'background-image': el.textGradient, '-webkit-background-clip': 'text', 'background-clip': 'text', color: 'transparent' })
    : el.highlight && !highlightsRuns(el) ? css({ background: el.highlight }) : '';
  let marker = -1;
  return rows
    .map(({ body: line, format }, index) => {
      const indent = Math.max(0, format?.indentLevel ?? el.indentLevel ?? 0) * INDENT_STEP;
      const lineStyle = css({
        [format?.rtl ? 'padding-right' : 'padding-left']: indent ? units(indent) : undefined,
        ...hyphenated(capsStyle(el.textCaps)),
        'text-align': format?.textAlign,
        'line-height': format?.lineHeight,
        'margin-top': index && format?.spaceBefore ? units(format.spaceBefore) : undefined,
        'margin-bottom': format?.spaceAfter ? units(format.spaceAfter) : undefined,
      });
      const bullet = plain[index]?.trim() ? listMarker(el, ++marker) : '';
      return `<div${format?.rtl ? ' dir="rtl"' : ''}${lineStyle ? ` style="${lineStyle}"` : ''}>${bullet ? `${escapeHtml(bullet)} ` : ''}${inner ? `<span style="${inner}">${line || '&nbsp;'}</span>` : line || '&nbsp;'}</div>`;
    })
    .join('');
}

function tableMarkup(el: SlideElement): string {
  const rows = el.tableData ?? [];
  const widths = tableFractions(el.tableColumnWidths, el.tableCols ?? rows[0]?.length ?? 0);
  const heights = tableFractions(el.tableRowHeights, rows.length);
  const spanAt = tableSpanLookup(el);
  const body = rows.map((row, rowIndex) => {
    const cells = row.map((cell, colIndex) => {
      const span = spanAt(rowIndex, colIndex);
      if (!span) return '';
      const style = tableCellStyle(el, rowIndex, colIndex);
      const attributes = `${span.colSpan > 1 ? ` colspan="${span.colSpan}"` : ''}${span.rowSpan > 1 ? ` rowspan="${span.rowSpan}"` : ''}`;
      const tag = rowIndex === 0 && el.tableHeaderRow ? 'th' : 'td';
      return `<${tag}${attributes} style="${css({ background: style.fill, 'border-color': el.tableBorderColor, color: style.color, 'font-weight': style.bold ? 'bold' : 'normal', 'font-size': style.fontSize ? units(style.fontSize) : undefined, 'font-family': style.fontFace, 'text-align': style.align, 'vertical-align': style.verticalAlign, padding: style.padding?.map(units).join(' ') })}">${escapeHtml(cell)}</${tag}>`;
    });
    return `<tr${heights ? ` style="height:${heights[rowIndex] * 100}%"` : ''}>${cells.join('')}</tr>`;
  });
  const columns = widths ? `<colgroup>${widths.map((width) => `<col style="width:${width * 100}%">`).join('')}</colgroup>` : '';
  return `<table${widths ? ' style="table-layout:fixed"' : ''}>${columns}<tbody>${body.join('')}</tbody></table>`;
}

const mediaUrl = (url: string | undefined) => (/^(https?:\/\/|data:(audio|video|image)\/)/i.test(url ?? '') ? url! : '');
const panel = (body: string, background = '#1E293B', color = '#F8FAFC') => `<div style="width:100%;height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;border-radius:8px;background:${background};color:${color};font-size:${units(14)};padding:${units(8)}">${body}</div>`;

const richText = (el: SlideElement) => Boolean(el.isBullet || el.indentLevel || hasTextRanges(el) || el.textCaps || el.field || el.textGradient || el.highlight || (el.textColumns ?? 1) > 1);
const richImage = (el: SlideElement) => Boolean(el.crop || el.flipH || el.flipV || el.borderRadius || MASKS[el.imageMask ?? '']);

export function elementMarkup(el: SlideElement, slideIndex: number, slides: SlideData[]): string | undefined {
  switch (el.type) {
    case 'text':
      return !richText(el) ? undefined : `<div style="width:100%${el.textColumns && el.textColumns > 1 ? `;column-count:${Math.round(el.textColumns)}` : ''}">${textMarkup(el, slideIndex, slides)}</div>`;
    case 'shape':
      return shapeArt(el) || richText(el) ? `${shapeArt(el) ?? ''}${el.text || el.field ? `<div style="width:100%;position:relative">${textMarkup(el, slideIndex, slides)}</div>` : ''}` : undefined;
    case 'image': {
      if (!el.src || !richImage(el)) return undefined;
      const crop = el.crop ? `inset(${[el.crop.top, el.crop.right, el.crop.bottom, el.crop.left].map((side) => `${finite(side)}%`).join(' ')})` : undefined;
      const flip = el.flipH || el.flipV ? `scale(${el.flipH ? -1 : 1}, ${el.flipV ? -1 : 1})` : undefined;
      return `<div style="${css({ width: '100%', height: '100%', 'clip-path': crop })}"><img src="${escapeHtml(el.src)}" alt="${escapeHtml(el.altText ?? el.alt ?? '')}" style="${css({ 'object-fit': el.objectFit || 'cover', 'border-radius': el.borderRadius ? `${finite(el.borderRadius)}px` : undefined, 'clip-path': MASKS[el.imageMask ?? ''], transform: flip })}"></div>`;
    }
    case 'table':
      return tableMarkup(el);
    case 'chart':
      return chartMarkup(el);
    case 'smartart':
      return `<div style="width:100%;height:100%;display:flex;gap:${units(12)};align-items:center">${(el.smartArtItems ?? []).map((item) => `<div style="flex:1;min-width:0;height:80%;display:flex;flex-direction:column;justify-content:center;text-align:center;border-radius:8px;padding:${units(10)};color:#FFFFFF;background:${cssValue(item.color || '#0284C7')}"><b style="font-size:${units(14)}">${escapeHtml(item.title)}</b><span style="font-size:${units(11)}">${escapeHtml(item.desc)}</span></div>`).join('')}</div>`;
    case 'ink': {
      const points = (el.inkPoints ?? []).map(finite).join(' ');
      return `<svg viewBox="0 0 100 100" preserveAspectRatio="none" style="width:100%;height:100%"><polyline points="${points}" fill="none" stroke="${cssValue(el.inkColor || '#000000')}" stroke-width="${finite(el.inkWidth ?? 3)}" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"/></svg>`;
    }
    case 'code':
      return `<pre style="width:100%;height:100%;overflow:auto;text-align:left;border-radius:8px;background:#0F172A;color:#E2E8F0;font-family:Consolas,monospace;font-size:${units(12)};padding:${units(12)}">${escapeHtml(el.codeContent || el.text)}</pre>`;
    case 'math':
      return `<div style="width:100%;text-align:center;color:#1E293B;font-family:Cambria Math,Cambria,serif;font-size:${units(el.fontSize ?? 20)}">${escapeHtml(el.mathFormula || el.text)}</div>`;
    case 'icon':
      return iconSvg(el)?.replace(/width="\d+" height="\d+"/, 'style="width:100%;height:100%"');
    case 'video': {
      const url = mediaUrl(el.videoData?.url);
      if (url) return `<video src="${escapeHtml(url)}"${el.videoData?.poster ? ` poster="${escapeHtml(mediaUrl(el.videoData.poster))}"` : ''}${el.videoData?.loop ? ' loop' : ''} controls style="width:100%;height:100%;object-fit:cover"></video>`;
      return panel('Video');
    }
    case 'audio': {
      const url = mediaUrl(el.audioData?.url);
      return url ? `<audio src="${escapeHtml(url)}"${el.audioData?.loop ? ' loop' : ''} controls style="width:100%"></audio>` : panel(escapeHtml(el.audioData?.name || 'Âm thanh'));
    }
    case 'zoom':
      return panel(escapeHtml(el.zoomSlideTitle || el.text || 'Slide'));
    case 'object':
      return panel(escapeHtml(el.objectData?.name), '#F8FAFC', '#1E293B');
    case 'cameo':
      return panel('Camera');
    case 'countdown': {
      const seconds = Math.max(0, Math.round(finite(el.countdownData?.duration)));
      return panel(`${escapeHtml(el.countdownData?.title)}<b style="font-size:${units(32)}">${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}</b>`);
    }
    case 'poll':
      return panel(`<b>${escapeHtml(el.pollData?.question)}</b>${(el.pollData?.options ?? []).map((option) => `<div>${escapeHtml(option.text)}: ${finite(option.votes)}</div>`).join('')}`, '#F8FAFC', '#1E293B');
    case '3d':
      return panel('3D');
    default:
      return undefined;
  }
}

export function shapeArt(el: SlideElement): string | undefined {
  if (el.type !== 'shape') return undefined;
  const geometry = activeGeometry(el);
  const custom = geometry || (el.shapeType === 'custom' && el.customPath);
  const def = getShapeDef(el.shapeType);
  const stroked = Boolean(el.stroke && el.stroke !== 'transparent' && el.strokeWidth);
  if ((!custom && (def.line || def.id === 'rectangle')) || !(geometry || stroked || el.flipH || el.flipV)) return undefined;
  const drawing = shapeDrawing(el);
  const rule = drawing.evenOdd ? 'evenodd' : 'nonzero';
  const filled = el.fillType !== 'none' && drawing.paths.some(isFilledPath);
  const mask = `${shapeMaskUrl(drawing)} 0 0 / 100% 100% no-repeat`;
  const fill = (el.fillType === 'gradient' && el.gradient) || el.fill || '#0284C7';
  const dash = el.borderStyle === 'dashed' ? ' stroke-dasharray="8 6"' : el.borderStyle === 'dotted' ? ' stroke-dasharray="2 4"' : '';
  const line = `stroke="${cssValue(el.stroke)}" stroke-width="${finite(el.strokeWidth)}"${dash} vector-effect="non-scaling-stroke"`;
  const marks = drawing.paths.map((path) => {
    const tint = path.tone === 'stroke' ? (stroked ? cssValue(el.stroke) : 'none') : (el.fillType !== 'none' && TONE_OVERLAYS[path.tone ?? 'none']) || 'none';
    const outlined = stroked && path.outline !== false && path.tone !== 'stroke';
    return tint === 'none' && !outlined ? '' : `<path d="${escapeHtml(path.d)}" fill="${tint}" fill-rule="${rule}"${outlined ? ` ${line}` : ''}/>`;
  }).join('');
  const outline = marks ? `<svg viewBox="0 0 100 100" preserveAspectRatio="none" style="position:absolute;inset:0;width:100%;height:100%;overflow:visible">${marks}</svg>` : '';
  const flip = el.flipH || el.flipV ? `;transform:scale(${el.flipH ? -1 : 1}, ${el.flipV ? -1 : 1})` : '';
  return `<div style="position:absolute;inset:0${flip}">${filled ? `<div style="position:absolute;inset:0;background:${cssValue(fill)};-webkit-mask:${escapeHtml(mask)};mask:${escapeHtml(mask)}"></div>` : ''}${outline}</div>`;
}

export function withRunDecoration(el: SlideElement): SlideElement {
  return boxDecoration(el) !== 'none' && decoratesRuns(el) ? { ...el, textDecoration: 'none', strikethrough: false } : el;
}

export function withoutDuplicates(el: SlideElement, markup: string | undefined): SlideElement {
  if (!markup) return el;
  if (el.type === 'image') return { ...el, src: undefined };
  if (el.type === 'video') return { ...el, videoData: undefined };
  if (el.type === 'audio') return { ...el, audioData: undefined };
  if (el.type === 'object') return { ...el, objectData: undefined };
  return shapeArt(el) ? { ...el, fillType: 'none', stroke: undefined } : el;
}

export function masterMarkup(presentation: PresentationData, slide: SlideData, slideIndex: number, now = new Date()): string {
  const master = masterForSlide(presentation, slide, now);
  if (!master?.enabled) return '';
  const item = (style: string, size: number, color: string, text: string) => `<div style="position:absolute;${style};font-size:${units(size)};color:${color}">${escapeHtml(text)}</div>`;
  const parts: string[] = [];
  if (master.headerText) parts.push(item(`top:${units(12)};left:${units(24)};right:${units(24)};font-weight:600`, 11, '#64748B', master.headerText));
  if (master.footerText) parts.push(item(`bottom:${units(12)};${master.dateText ? 'left:35%;right:35%;text-align:center' : `left:${units(24)};right:${units(70)}`}`, 10, '#94A3B8', master.footerText));
  if (/^(data:image\/|https?:\/\/)/i.test(master.logoUrl ?? '')) parts.push(`<img src="${escapeHtml(master.logoUrl)}" alt="" style="position:absolute;top:${units(10)};right:${units(24)};height:${units(28)};max-width:${units(120)};object-fit:contain">`);
  if (master.dateText) parts.push(item('left:4%;bottom:3%;opacity:0.75', 10, '#64748B', master.dateText));
  if (master.showSlideNumber) parts.push(item(`bottom:${units(12)};right:${units(24)};font-weight:700`, 11, '#D83B01', `Trang ${slideIndex + 1}`));
  return parts.join('');
}
