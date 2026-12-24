import {
  AlignmentType,
  BookmarkEnd,
  BookmarkStart,
  BorderStyle,
  CommentRangeEnd,
  CommentRangeStart,
  CommentReference,
  DeletedTextRun,
  Document,
  EndnoteReferenceRun,
  ExternalHyperlink,
  FootnoteReferenceRun,
  Footer,
  Header,
  HeadingLevel,
  HeightRule,
  HorizontalPositionAlign,
  HorizontalPositionRelativeFrom,
  ImageRun,
  InternalHyperlink,
  type IFloating,
  InsertedTextRun,
  Level,
  LevelFormat,
  LevelOverride,
  LevelSuffix,
  Math as DocxMath,
  NumberFormat,
  PageBreak,
  PageNumber,
  PageOrientation,
  Packer,
  Paragraph,
  SectionType,
  ShadingType,
  Table,
  TableCell,
  TableLayoutType,
  TableRow,
  TabStopType,
  TextDirection,
  TextRun,
  TextWrappingSide,
  TextWrappingType,
  UnderlineType,
  VerticalAlignTable,
  VerticalPositionRelativeFrom,
  WidthType,
  type ICommentOptions,
  type ILevelsOptions,
  type IParagraphOptions,
  type ParagraphChild,
} from 'docx';
import type { JSONContent } from '@tiptap/react';
import { PAGE_SIZES, type CommentItem, type DocStyleDef, type PageSettings } from './storage';
import { resolveStyles } from '../editors/doc/docStyles';
import { latexToMath as docxLatexToMath } from 'docx/math';
import { latexToMath as fallbackLatexToMath } from './docxMath';
import { expandChemistry } from './chemLatex';
import { normalizePresentation } from '../editors/doc/equationStyle';
import { blockLabel, type BlockKind } from '../editors/doc/mailMerge';
import { imageToPng } from './imagePng';
import { linkedPictureBytes, linkedPictureRatio, linkedPictureTarget, linkPictures } from './linkedPictures';
import { xmlSafeStrings } from './xmlText';
import { readStamp } from '../editors/doc/breakStamp';
import { readArea, shapeOf, withHostedShapes, type BlockNode } from './docShapeBlocks';
import { linkedShapePictures, placedShapeObjects, restartShapeIds, shapeRun } from './docShapeXml';
import { diagramMembers, writtenShape } from './docShapes';
import { colorHex } from './docColors';
import { listFrame, listStart, outlineFormat, type ListFrame } from './listFrames';
import { cssFormat, inferLevel, isLegalLabel, labelValue, labelWith, listLabel, type NumberLevel } from './docxNumbering';
import { docWatermarkSpec, injectDocxWatermark } from './watermarkDocx';

const TWIP = 15;
const ALIGN: Record<string, (typeof AlignmentType)[keyof typeof AlignmentType]> = {
  left: AlignmentType.LEFT,
  center: AlignmentType.CENTER,
  right: AlignmentType.RIGHT,
  justify: AlignmentType.JUSTIFIED,
};
const HEADINGS = [HeadingLevel.HEADING_1, HeadingLevel.HEADING_2, HeadingLevel.HEADING_3, HeadingLevel.HEADING_4, HeadingLevel.HEADING_5, HeadingLevel.HEADING_6];

type Mark = { type: string; attrs?: Record<string, unknown> };
type ListLook = Pick<ListFrame, 'style' | 'from' | 'ordered'>;
type LevelPlace = { left: number; first: number };
type ListPlan = ListLook & { start: number; bullet?: boolean; place?: LevelPlace };
type ListTree = { reference: string; instance: number; levels: ListPlan[]; counters: Map<number, number>; used: Set<number>; looks: Map<number, ListLook> };
type ListRestart = { reference: string; instance: number; level: number; start: number; look?: ListLook; parents?: [number, ListLook][] };
type Context = { listDepth: number; ordered: boolean; listInstance: number; listReference?: string; listFrame: ListFrame | null; listTree?: ListTree; inTable: boolean; quote: boolean; contentWidth: number };

type Notes = Record<string, { children: Paragraph[] }>;
type CommentRange = { ids: number[]; left: number; open: boolean };

let footnoteStore: Notes = {};
let endnoteStore: Notes = {};
let commentRanges = new Map<string, CommentRange>();
let bookmarkCounter = 0;
let linkedPictureCount = 0;
const MISSING_WIDTH = 240;

let orderedInstanceCounter = 0;
let equationCounter = 0;
const TAB = String.fromCharCode(9);

export function equationToMath(latex: string) {
  const expanded = expandChemistry(latex);
  try {
    return docxLatexToMath(expanded);
  } catch {
    return fallbackLatexToMath(expanded);
  }
}
let revisionCounter = 0;
let listFormats = new Map<string, string>();
let listRestarts: ListRestart[] = [];
let headingLevels = new Map<number, NumberLevel>();
let headingCounters = new Map<number, number>();
let headingRun = { instance: 0, level: -1, opened: new Set<number>(), implied: new Set<number>() };

const LEVEL_FORMATS: Record<string, (typeof LevelFormat)[keyof typeof LevelFormat]> = { none: LevelFormat.NONE, decimal: LevelFormat.DECIMAL, 'decimal-leading-zero': LevelFormat.DECIMAL_ZERO, 'lower-alpha': LevelFormat.LOWER_LETTER, 'upper-alpha': LevelFormat.UPPER_LETTER, 'lower-roman': LevelFormat.LOWER_ROMAN, 'upper-roman': LevelFormat.UPPER_ROMAN };

export const wordBookmark = (name: string) => name.replace(/[^\p{L}\p{M}\p{N}_]/gu, '_').replace(/^(?=[^\p{L}_])/u, '_').slice(0, 40);

const commentsOf = (node: JSONContent) => ((node.marks ?? []) as Mark[]).filter((mark) => mark.type === 'comment').map((mark) => String(mark.attrs?.commentId ?? ''));

function planComments(json: JSONContent, comments: CommentItem[]) {
  commentRanges = new Map();
  const known = new Map(comments.map((item) => [item.id, item]));
  const written: ICommentOptions[] = [];
  const story = (text: string) => text.split('\n').map((line) => new Paragraph({ children: [new TextRun({ text: line })] }));
  const add = (item: { author: string; text: string; createdAt: number }, rest: Partial<ICommentOptions> = {}) => {
    const id = written.length;
    const author = item.author || 'Office 23';
    written.push({ id, author, initials: author.split(/\s+/).map((word) => word[0] ?? '').join('').slice(0, 4), date: new Date(item.createdAt || Date.now()), children: story(item.text), ...rest });
    return id;
  };
  const walk = (node: JSONContent) => {
    if (node.type === 'codeBlock' || node.type === 'shapeGroup' || (node.type === 'textBox' && node.attrs?.wordShape)) return;
    for (const commentId of commentsOf(node)) {
      const range = commentRanges.get(commentId);
      const item = known.get(commentId);
      if (range) range.left += 1;
      else if (item) {
        const parentId = add(item, item.resolved ? { resolved: true } : {});
        commentRanges.set(commentId, { ids: [parentId, ...(item.replies ?? []).map((reply) => add(reply, { parentId }))], left: 1, open: false });
      }
    }
    (node.content ?? []).forEach(walk);
  };
  walk(json);
  return written;
}

function commented(node: JSONContent, children: ParagraphChild[]): ParagraphChild[] {
  const ranges = commentsOf(node).flatMap((id) => commentRanges.get(id) ?? []);
  if (!ranges.length) return children;
  const starts = ranges.filter((range) => !range.open).flatMap((range) => {
    range.open = true;
    return range.ids.map((id) => new CommentRangeStart(id));
  });
  const ends = ranges.filter((range) => (range.left -= 1) === 0).flatMap((range) => range.ids.flatMap((id) => [new CommentRangeEnd(id), new TextRun({ children: [new CommentReference(id)] })]));
  return [...starts, ...children, ...ends];
}

const UNDERLINES: Record<string, (typeof UnderlineType)[keyof typeof UnderlineType]> = { solid: UnderlineType.SINGLE, double: UnderlineType.DOUBLE, dotted: UnderlineType.DOTTED, dashed: UnderlineType.DASH, wavy: UnderlineType.WAVE };
const BORDER_STYLES: Record<string, (typeof BorderStyle)[keyof typeof BorderStyle]> = { solid: BorderStyle.SINGLE, double: BorderStyle.DOUBLE, dashed: BorderStyle.DASHED, dotted: BorderStyle.DOTTED };
const STYLE_IDS: Record<string, string> = { normal: 'Normal', title: 'Title', subtitle: 'Subtitle', h1: 'Heading1', h2: 'Heading2', h3: 'Heading3', h4: 'Heading4', h5: 'Heading5', h6: 'Heading6', quote: 'Quote' };
const NUMBER_FORMATS: Record<string, { format: (typeof LevelFormat)[keyof typeof LevelFormat]; text: (n: number) => string }> = {
  decimal: { format: LevelFormat.DECIMAL, text: (n) => `%${n}.` },
  'decimal-leading-zero': { format: LevelFormat.DECIMAL_ZERO, text: (n) => `%${n}.` },
  'lower-alpha': { format: LevelFormat.LOWER_LETTER, text: (n) => `%${n}.` },
  'upper-alpha': { format: LevelFormat.UPPER_LETTER, text: (n) => `%${n}.` },
  'lower-roman': { format: LevelFormat.LOWER_ROMAN, text: (n) => `%${n}.` },
  'upper-roman': { format: LevelFormat.UPPER_ROMAN, text: (n) => `%${n}.` },
};
const BULLET_TEXT: Record<string, string> = { disc: '●', circle: '○', square: '■' };

const hex = (color?: unknown) => colorHex(color)?.toUpperCase();

const halfPoints = (size?: unknown) => {
  if (typeof size !== 'string') return undefined;
  const number = parseFloat(size);
  if (!Number.isFinite(number)) return undefined;
  return Math.round((size.endsWith('px') ? number * 0.75 : number) * 2);
};

const firstFont = (family?: unknown) => (typeof family === 'string' ? family.split(',')[0].replaceAll(/["']/g, '').trim() : undefined);

function runOptions(marks: Mark[] = [], base: Record<string, unknown> = {}) {
  const options: Record<string, unknown> = { ...base };
  for (const mark of marks) {
    switch (mark.type) {
      case 'bold': options.bold = true; break;
      case 'italic': options.italics = true; break;
      case 'underline': options.underline = options.underline ?? {}; break;
      case 'strike': options.strike = true; break;
      case 'subscript': options.subScript = true; break;
      case 'superscript': options.superScript = true; break;
      case 'code': options.font = 'Consolas'; options.shading = { type: ShadingType.CLEAR, fill: 'F1F3F5', color: 'auto' }; break;
      case 'highlight': options.shading = { type: ShadingType.CLEAR, fill: hex(mark.attrs?.color) ?? 'FFF59D', color: 'auto' }; break;
      case 'textStyle': {
        const color = hex(mark.attrs?.color);
        if (color) options.color = color;
        const size = halfPoints(mark.attrs?.fontSize);
        if (size) options.size = size;
        const font = firstFont(mark.attrs?.fontFamily);
        if (font) options.font = font;
        const background = hex(mark.attrs?.backgroundColor);
        if (background) options.shading = { type: ShadingType.CLEAR, fill: background, color: 'auto' };
        const spacing = parseFloat(String(mark.attrs?.letterSpacing ?? ''));
        if (spacing) options.characterSpacing = Math.round(spacing * TWIP);
        if (mark.attrs?.textTransform === 'uppercase') options.allCaps = true;
        if (mark.attrs?.fontVariant === 'small-caps') options.smallCaps = true;
        const underline = UNDERLINES[String(mark.attrs?.underlineStyle ?? '')];
        if (underline) options.underline = { type: underline, color: hex(mark.attrs?.underlineColor) };
        break;
      }
      default: break;
    }
  }
  return options;
}

const pixels = (value: unknown) => (/^\d+(\.\d+)?(px)?$/.test(String(value ?? '')) ? Math.round(Number.parseFloat(String(value))) : 0);

const blobToDataUrl = (blob: Blob) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result));
  reader.onerror = () => reject(reader.error ?? new Error('Không đọc được ảnh.'));
  reader.readAsDataURL(blob);
});

const WRAPS: Record<string, (typeof TextWrappingType)[keyof typeof TextWrappingType]> = { square: TextWrappingType.SQUARE, tight: TextWrappingType.SQUARE, through: TextWrappingType.SQUARE, topBottom: TextWrappingType.TOP_AND_BOTTOM, behind: TextWrappingType.NONE, front: TextWrappingType.NONE };
const SIDE_GAP = 91440;
const EMU_PER_PX = 9525;

export function imagePlacement(attrs: Record<string, unknown>, room = 0): IFloating | undefined {
  const wrap = WRAPS[String(attrs.wrap ?? '')];
  const align = String(attrs.align ?? '');
  const emu = (value: unknown) => Math.round((Number(value) || 0) * EMU_PER_PX);
  const y = emu(attrs.offsetY);
  if (wrap === undefined) {
    if (align !== 'left' && align !== 'right') return undefined;
    return {
      horizontalPosition: { relative: HorizontalPositionRelativeFrom.MARGIN, align: align === 'left' ? HorizontalPositionAlign.LEFT : HorizontalPositionAlign.RIGHT },
      verticalPosition: { relative: VerticalPositionRelativeFrom.PARAGRAPH, offset: 0 },
      wrap: { type: TextWrappingType.SQUARE, side: TextWrappingSide.BOTH_SIDES },
      margins: { top: 0, bottom: SIDE_GAP, left: SIDE_GAP, right: SIDE_GAP },
    };
  }
  const free = wrap === TextWrappingType.NONE;
  const share = free ? 0 : align === 'right' ? 1 : align === 'center' && wrap === TextWrappingType.TOP_AND_BOTTOM ? 0.5 : 0;
  return {
    horizontalPosition: { relative: HorizontalPositionRelativeFrom.COLUMN, offset: emu(room * share + (Number(attrs.offsetX) || 0)) },
    verticalPosition: { relative: VerticalPositionRelativeFrom.PARAGRAPH, offset: y },
    wrap: free ? { type: wrap } : { type: wrap, side: TextWrappingSide.BOTH_SIDES },
    margins: free ? { top: 0, bottom: 0, left: 0, right: 0 } : { top: 0, bottom: SIDE_GAP, left: SIDE_GAP, right: SIDE_GAP },
    behindDocument: attrs.wrap === 'behind',
    zIndex: Math.max(0, Number(attrs.zIndex) || 0),
  };
}

async function imageRun(node: JSONContent, maxWidth: number): Promise<ImageRun | null> {
  const src = String(node.attrs?.src ?? '');
  const linkedTarget = linkedPictureTarget(node.attrs);
  const drawnRatio = linkedTarget ? linkedPictureRatio(src) : 0;
  try {
    const response = await fetch(src);
    const blob = await response.blob();
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const mime = blob.type || (src.match(/^data:([^;]+)/)?.[1] ?? 'image/png');
    let type: 'png' | 'jpg' | 'gif' | 'bmp' = 'png';
    if (mime.includes('jpeg') || mime.includes('jpg')) type = 'jpg';
    else if (mime.includes('gif')) type = 'gif';
    else if (mime.includes('bmp')) type = 'bmp';
    else if (!mime.includes('png') && !drawnRatio) {
      const png = await imageToPng(src.startsWith('data:') ? src : await blobToDataUrl(blob), pixels(node.attrs?.width), pixels(node.attrs?.height));
      return imageRun({ ...node, attrs: { ...node.attrs, src: png } }, maxWidth);
    }
    const percent = typeof node.attrs?.width === 'string' && node.attrs.width.endsWith('%') ? parseFloat(node.attrs.width) / 100 : 0;
    let width = percent ? 0 : parseFloat(String(node.attrs?.width ?? '')) || 0;
    let height = Number(node.attrs?.height) || 0;
    if (!width || !height) {
      const bitmap = drawnRatio ? { width: MISSING_WIDTH, height: MISSING_WIDTH * drawnRatio } : await createImageBitmap(blob);
      const ratio = bitmap.height / bitmap.width;
      width = width || bitmap.width;
      height = height || Math.round(width * ratio);
    }
    if (percent) {
      height = Math.round(height * ((maxWidth * percent) / width));
      width = Math.round(maxWidth * percent);
    }
    if (width > maxWidth) {
      height = Math.round(height * (maxWidth / width));
      width = maxWidth;
    }
    const floating = imagePlacement(node.attrs ?? {}, Math.max(0, maxWidth - width));
    const alt = String(node.attrs?.alt ?? '');
    if (linkedTarget) linkedPictureCount += 1;
    return new ImageRun({ type, data: linkedTarget ? linkedPictureBytes(linkedTarget) : bytes, transformation: { width, height, ...(node.attrs?.rotate ? { rotation: Number(node.attrs.rotate) } : {}), ...(node.attrs?.flipH || node.attrs?.flipV ? { flip: { horizontal: Boolean(node.attrs.flipH), vertical: Boolean(node.attrs.flipV) } } : {}) }, ...(floating ? { floating } : {}), ...(alt ? { altText: { title: alt, description: alt, name: alt } } : {}) });
  } catch {
    return null;
  }
}

function noteReference(node: JSONContent, base: Record<string, unknown>): ParagraphChild {
  const [store, Reference] = node.attrs?.kind === 'end' ? [endnoteStore, EndnoteReferenceRun] : [footnoteStore, FootnoteReferenceRun];
  const id = Object.keys(store).length + 1;
  store[String(id)] = { children: [new Paragraph({ children: [new TextRun({ ...base, text: String(node.attrs?.text ?? '') })] })] };
  return new Reference(id);
}

function linkRun(href: string, run: ParagraphChild): ParagraphChild {
  if (!href.startsWith('#')) return new ExternalHyperlink({ link: href, children: [run] });
  return new InternalHyperlink({ anchor: wordBookmark(href.slice(1).replace(/^bm-/, '')), children: [run] });
}

function linkedImage(node: JSONContent, run: ParagraphChild): ParagraphChild {
  const href = String(node.marks?.find((mark) => mark.type === 'link')?.attrs?.href ?? '');
  return href ? linkRun(href, run) : run;
}

async function inlineChildren(nodes: JSONContent[] = [], context: Context, base: Record<string, unknown> = {}): Promise<ParagraphChild[]> {
  const output: ParagraphChild[] = [];
  for (const node of nodes) {
    const children: ParagraphChild[] = [];
    if (node.type === 'text') {
      const marks = (node.marks ?? []) as Mark[];
      const link = marks.find((mark) => mark.type === 'link');
      const options = { ...runOptions(marks, base), text: node.text ?? '', ...(link ? { style: 'Hyperlink' } : {}) };
      const revision = marks.find((mark) => mark.type === 'insertion' || mark.type === 'deletion');
      const run = !revision ? new TextRun(options) : revision.type === 'insertion' ? new InsertedTextRun({ ...options, ...revisionChange(revision) }) : new DeletedTextRun({ ...options, ...revisionChange(revision) });
      children.push(link ? linkRun(String(link.attrs?.href ?? ''), run) : run);
    } else if (node.type === 'bookmark' && node.attrs?.name) {
      const id = ++bookmarkCounter;
      children.push(new BookmarkStart(wordBookmark(String(node.attrs.name)), id) as unknown as ParagraphChild, new BookmarkEnd(id) as unknown as ParagraphChild);
    } else if (node.type === 'equation') {
      children.push(new DocxMath({ children: equationToMath(String(node.attrs?.latex ?? '')) }));
    } else if (node.type === 'footnote') {
      children.push(noteReference(node, {}));
    } else if (node.type === 'mergeField') {
      children.push(new TextRun({ ...runOptions(node.marks as Mark[], base), text: `«${String(node.attrs?.name ?? '')}»` }));
    } else if (node.type === 'mergeBlock') {
      children.push(new TextRun({ ...runOptions(node.marks as Mark[], base), text: `«${blockLabel(String(node.attrs?.kind ?? 'next') as BlockKind, String(node.attrs?.options ?? '{}'))}»` }));
    } else if (node.type === 'hardBreak') {
      children.push(new TextRun({ text: '', break: 1 }));
    } else if (node.type === 'image') {
      const run = await imageRun(node, context.contentWidth);
      if (run) children.push(linkedImage(node, run));
    } else if (node.type === 'textBox' || node.type === 'shapeGroup') {
      const run = await wordShapeRun(node, context);
      if (run) children.push(run);
    }
    output.push(...commented(node, children));
  }
  return output;
}

async function wordShapeRun(node: JSONContent, context: Context): Promise<ParagraphChild | null> {
  const shape = shapeOf(node.attrs);
  if (!shape) return null;
  const texts = new Map<number, (Paragraph | Table)[]>();
  const boxes = node.type === 'textBox' ? [{ member: 1, width: shape.width, content: node.content }] : (node.content ?? []).flatMap((box) => {
    const area = readArea(box.attrs?.wordShape);
    return area ? [{ member: area.member, width: area.width, content: box.content }] : [];
  });
  const drawn = diagramMembers(shape);
  const contents = new Map(boxes.map((box) => [box.member, (box.content ?? []) as BlockNode[]]));
  for (const box of boxes) {
    if (drawn.has(box.member)) continue;
    const inside = { ...context, listDepth: 0, ordered: false, listFrame: null, listTree: undefined, quote: false, inTable: false, contentWidth: Math.max(16, box.width) };
    const content = await blockNodes(box.content, inside);
    if (!content.length || content[content.length - 1] instanceof Table) content.push(new Paragraph({ children: [] }));
    texts.set(box.member, content);
  }
  return (await shapeRun(writtenShape(shape, contents), (member) => texts.get(member))) as unknown as ParagraphChild;
}

const revisionChange = (mark: Mark) => {
  const stamp = Number(mark.attrs?.date);
  return { id: ++revisionCounter, author: String(mark.attrs?.author || 'Office 23'), date: new Date(Number.isFinite(stamp) && stamp > 0 ? stamp : Date.now()).toISOString() };
};

const revisionOf = (node: JSONContent | undefined, type: 'insertion' | 'deletion') => ((node?.marks ?? []) as Mark[]).find((mark) => mark.type === type);

function paragraphMarkRevision(node: JSONContent): Record<string, unknown> {
  const deleted = readStamp(node.attrs?.deletedBreak);
  if (deleted) return { run: { deletion: revisionChange({ type: 'deletion', attrs: deleted }) } };
  const inline = (node.content ?? []).filter((child) => !child.attrs?.wordShape);
  const last = inline[inline.length - 1];
  const deletion = revisionOf(last, 'deletion');
  const scope = String(deletion?.attrs?.scope ?? '');
  if (deletion && (/a/i.test(scope) || scope.startsWith('block:'))) return { run: { deletion: revisionChange(deletion) } };
  const inserted = readStamp(node.attrs?.insertedBreak);
  if (inserted) return { run: { insertion: revisionChange({ type: 'insertion', attrs: inserted }) } };
  if (node.attrs && 'insertedBreak' in node.attrs) return {};
  const insertion = revisionOf(last, 'insertion');
  if (insertion && inline.every((child) => child.type === 'text' && revisionOf(child, 'insertion'))) return { run: { insertion: revisionChange(insertion) } };
  return {};
}

function rowFullyDeleted(row: JSONContent) {
  let texts = 0;
  let clean = true;
  const walk = (node: JSONContent) => {
    if (node.type === 'text') {
      if ((node.text ?? '').length) {
        texts += 1;
        if (!revisionOf(node, 'deletion')) clean = false;
      }
      return;
    }
    if (node.type && node.type !== 'paragraph' && !node.content && node.type !== 'hardBreak') clean = false;
    (node.content ?? []).forEach(walk);
  };
  walk(row);
  return clean && texts > 0;
}

function paragraphBase(node: JSONContent, context: Context): IParagraphOptions {
  const attrs = node.attrs ?? {};
  const options: Record<string, unknown> = { ...paragraphMarkRevision(node) };
  const alignment = ALIGN[String(attrs.textAlign ?? '')];
  if (alignment) options.alignment = alignment;
  const lineHeight = Number(attrs.lineHeight);
  const spacing: Record<string, number> = {};
  if (lineHeight) spacing.line = Math.round(lineHeight * 240);
  if (attrs.spaceBefore !== undefined && attrs.spaceBefore !== null) spacing.before = Number(attrs.spaceBefore) * 20;
  if (attrs.spaceAfter !== undefined && attrs.spaceAfter !== null) spacing.after = Number(attrs.spaceAfter) * 20;
  if (Object.keys(spacing).length) options.spacing = spacing;
  const indent = Number(attrs.indent) || 0;
  const right = Number(attrs.indentRight) || 0;
  const firstLine = Number(attrs.firstLine) || 0;
  if (indent || right || firstLine || context.quote) {
    options.indent = {
      left: Math.round(indent * 720) + (context.quote ? 567 : 0),
      ...(right ? { right: Math.round(right * TWIP) } : {}),
      ...(firstLine > 0 ? { firstLine: Math.round(firstLine * TWIP) } : {}),
      ...(firstLine < 0 ? { hanging: Math.round(-firstLine * TWIP) } : {}),
    };
  }
  if (context.quote) options.border = { left: { style: BorderStyle.SINGLE, size: 18, color: 'BCC6DC', space: 12 } };
  const shading = hex(attrs.shading);
  if (shading) options.shading = { type: ShadingType.CLEAR, fill: shading, color: 'auto' };
  if (attrs.borderSides) {
    const sides = String(attrs.borderSides) === 'box' ? ['top', 'bottom', 'left', 'right'] : String(attrs.borderSides).split(',');
    const edge = { style: BORDER_STYLES[String(attrs.borderStyle ?? 'solid')] ?? BorderStyle.SINGLE, size: Math.max(2, Math.round((Number(attrs.borderWidth) || 1) * 6)), color: hex(attrs.borderColor) ?? '334155', space: 4 };
    options.border = Object.fromEntries(sides.map((side) => [side, edge]));
  }
  if (attrs.keepNext) options.keepNext = true;
  if (attrs.pageBreakBefore) options.pageBreakBefore = true;
  if (attrs.styleId) options.style = STYLE_IDS[String(attrs.styleId)] ?? String(attrs.styleId);
  return options as IParagraphOptions;
}

function equationParagraph(node: JSONContent, context: Context) {
  const presentation = normalizePresentation({ display: node.attrs?.display !== false, ...node.attrs });
  const math = new DocxMath({ children: equationToMath(String(node.attrs?.latex ?? '')) });
  const border = presentation.boxed ? { style: BorderStyle.SINGLE, size: 6, color: hex(presentation.color) ?? '334155', space: 4 } : null;
  const boxed = border ? { border: { top: border, bottom: border, left: border, right: border } } : {};
  if (!presentation.numbered) {
    return new Paragraph({ alignment: ALIGN[presentation.align], ...boxed, children: [math] });
  }
  const twips = Math.round(context.contentWidth * TWIP);
  const lead = presentation.align === 'center' ? [new TextRun({ text: TAB })] : [];
  const anchor = presentation.align === 'center' ? Math.round(twips / 2) : presentation.align === 'right' ? twips - 1200 : 0;
  return new Paragraph({
    ...boxed,
    tabStops: [...(anchor ? [{ type: presentation.align === 'center' ? TabStopType.CENTER : TabStopType.RIGHT, position: anchor }] : []), { type: TabStopType.RIGHT, position: twips }],
    children: [...lead, ...(presentation.align === 'right' ? [new TextRun({ text: TAB })] : []), math, new TextRun({ text: TAB }), new TextRun({ text: `(${++equationCounter})` })],
  });
}

async function blockNodes(nodes: JSONContent[] = [], context: Context): Promise<(Paragraph | Table)[]> {
  const output: (Paragraph | Table)[] = [];
  for (const node of withHostedShapes(nodes as BlockNode[]) as JSONContent[]) output.push(...(await blockNode(node, context)));
  return output;
}

async function blockNode(node: JSONContent, context: Context): Promise<(Paragraph | Table)[]> {
  switch (node.type) {
    case 'paragraph': {
      const only = node.content?.length === 1 && node.content[0].type === 'image' ? node.content[0] : null;
      const centered = only?.attrs?.align === 'center' ? { alignment: AlignmentType.CENTER } : {};
      return [new Paragraph({ ...paragraphBase(node, context), ...centered, children: await inlineChildren(node.content, context) })];
    }
    case 'equation':
      return [equationParagraph(node, context)];
    case 'textBox':
      return [await textBoxNode(node, context)];
    case 'columnSection':
      return blockNodes(node.content, context);
    case 'heading': {
      const level = Math.min(6, Math.max(1, Number(node.attrs?.level) || 1));
      const label = String(node.attrs?.numberLabel ?? '');
      return [new Paragraph({ ...paragraphBase(node, context), heading: HEADINGS[level - 1], ...(label ? { numbering: headingNumber(label, level - 1) } : {}), children: await inlineChildren(node.content, context) })];
    }
    case 'blockquote':
      return blockNodes(node.content, { ...context, quote: true });
    case 'codeBlock': {
      const lines = (node.content ?? []).map((child) => child.text ?? '').join('').split('\n');
      return lines.map((line) => new Paragraph({
        shading: { type: ShadingType.CLEAR, fill: 'F4F5F7', color: 'auto' },
        spacing: { before: 0, after: 0 },
        children: [new TextRun({ text: line || ' ', font: 'Consolas', size: 20 })],
      }));
    }
    case 'horizontalRule':
      return [new Paragraph({ border: { bottom: { style: BorderStyle.SINGLE, size: 6, color: 'C8CED8', space: 1 } }, children: [] })];
    case 'pageBreak':
      return [new Paragraph({ children: [new PageBreak()] })];
    case 'image': {
      const run = await imageRun(node, context.contentWidth);
      return run ? [new Paragraph({ alignment: AlignmentType.CENTER, children: [linkedImage(node, run)] })] : [];
    }
    case 'bulletList':
    case 'orderedList': {
      const ordered = node.type === 'orderedList';
      const style = node.attrs?.listStyle ? String(node.attrs.listStyle) : '';
      const tree = ordered && context.listDepth < MAX_LEVELS ? (context.ordered ? context.listTree : undefined) ?? plannedTree(node, context.listDepth) : undefined;
      const frame = ordered ? listFrame(node, context.listDepth, context.listFrame) : null;
      const plan = tree?.levels[context.listDepth];
      if (tree && frame && plan && (sameLook(plan, frame) || needsPath(node, frame))) {
        const listInstance = treeInstance(tree, context.listDepth, frame, listStart(node));
        const items: (Paragraph | Table)[] = [];
        for (const item of node.content ?? []) items.push(...(await listItem(item, { ...context, listDepth: context.listDepth + 1, ordered, listInstance, listReference: tree.reference, listFrame: frame, listTree: tree })));
        return items;
      }
      const instance = ordered ? ++orderedInstanceCounter : context.listInstance;
      const start = ordered ? listStart(node) : 1;
      const restart = start !== 1;
      const place = levelPlace(node);
      const formatName = style || (place && !ordered ? DEFAULT_BULLETS[context.listDepth % 3] : restart || place ? 'outline-default' : '');
      const reference = formatName ? listReference(`${ordered ? 'ol' : 'ul'}:${restart ? `${start}:${context.listDepth}` : ':'}${place ? `~${place.left}~${place.first}` : ''}:${formatName}`) : '';
      const out: (Paragraph | Table)[] = [];
      for (const item of node.content ?? []) {
        out.push(...(await listItem(item, { ...context, listDepth: context.listDepth + 1, ordered, listInstance: instance, listReference: reference, listFrame: frame, listTree: undefined })));
      }
      return out;
    }
    case 'taskList': {
      const out: (Paragraph | Table)[] = [];
      for (const item of node.content ?? []) {
        const checked = Boolean(item.attrs?.checked);
        const [first, ...rest] = withHostedShapes((item.content ?? []) as BlockNode[]) as JSONContent[];
        const children = await inlineChildren(first?.content, context);
        out.push(new Paragraph({ ...paragraphBase(first ?? {}, context), indent: { left: 360 * (context.listDepth + 1) }, children: [new TextRun({ text: checked ? '☑ ' : '☐ ' }), ...children] }));
        out.push(...(await blockNodes(rest.map((child) => (child.type === 'paragraph' ? listContinuation(child, (context.listDepth + 1) / 2) : child)), { ...context, listDepth: context.listDepth + 1, ordered: false, listFrame: null, listTree: undefined })));
      }
      return out;
    }
    case 'table':
      return [await tableNode(node, context)];
    default:
      if (node.content) return blockNodes(node.content, context);
      return [];
  }
}

const levelPlace = (list: JSONContent): LevelPlace | undefined => {
  const match = /^(-?\d{1,5}),(-?\d{1,5})$/.exec(String(list.attrs?.levelIndent ?? ''));
  return match ? { left: Number(match[1]), first: Number(match[2]) } : undefined;
};
const placeIndent = ({ left, first }: LevelPlace) => ({ left, ...(first < 0 ? { hanging: -first } : { firstLine: first }) });
const DEFAULT_BULLETS = ['disc', 'circle', 'square'];

const listReference = (format: string) => {
  const known = [...listFormats.entries()].find(([, value]) => value === format)?.[0];
  if (known) return known;
  const reference = `minh-${format.slice(0, 2)}-${listFormats.size}`;
  listFormats.set(reference, format);
  return reference;
};

const MAX_LEVELS = 9;
const HEADING_LIST = 'minh-headings';

const nestedLists = (list: JSONContent) => (list.content ?? []).flatMap((item) => item.content ?? []).filter((child) => child.type === 'orderedList');
const isMultilevel = (style: string) => style.startsWith('multi-');
const nestedFrame = (list: JSONContent, outer: ListFrame) => listFrame(list, outer.ordered + outer.path.length, outer);
const needsPath = (list: JSONContent, frame: ListFrame): boolean => isLegalLabel(frame.style) || isMultilevel(frame.style) || nestedLists(list).some((nested) => needsPath(nested, nestedFrame(nested, frame)));
const sameLook = (left: ListLook, right: ListLook) => left.style === right.style && (!isMultilevel(left.style) || left.from === right.from) && (!isLegalLabel(left.style) || left.ordered === right.ordered);
const printsLegal = ({ style, from, ordered }: ListLook, level: number) => (style === 'multi-legal' && level > from) || (isLegalLabel(style) && level > ordered);
const startsUnnumbered = (list: JSONContent): boolean => (list.content ?? []).some((item) => !['paragraph', 'heading'].includes(item.content?.[0]?.type ?? '')) || nestedLists(list).some(startsUnnumbered);

function plannedTree(root: JSONContent, depth: number): ListTree | undefined {
  const rootFrame = listFrame(root, depth, null);
  if (!needsPath(root, rootFrame)) return undefined;
  const planned = new Map<number, ListPlan>();
  const visit = (list: JSONContent, level: number, frame: ListFrame, every: boolean) => {
    const plan = { style: frame.style, from: frame.from, ordered: depth, start: listStart(list), place: levelPlace(list) };
    const known = planned.get(level);
    if (known ? printsLegal(known, level) && !printsLegal(plan, level) : every || needsPath(list, frame)) planned.set(level, plan);
    nestedLists(list).forEach((nested) => visit(nested, level + 1, nestedFrame(nested, frame), every));
  };
  visit(root, depth, rootFrame, false);
  visit(root, depth, rootFrame, true);
  const levels = Array.from({ length: MAX_LEVELS }, (_, level) => planned.get(level) ?? { style: isMultilevel(rootFrame.style) ? rootFrame.style : '', from: depth, ordered: depth, start: 1, ...(level < depth && { bullet: true }) });
  const instance = ++orderedInstanceCounter;
  return { reference: listReference(`tree:${startsUnnumbered(root) ? instance : ''}:${JSON.stringify(levels)}`), instance, levels, counters: new Map(), used: new Set(), looks: new Map() };
}

function treeInstance(tree: ListTree, level: number, { style, from, ordered }: ListFrame, start: number): number {
  const look = { style, from, ordered };
  const plan = tree.levels[level];
  const next = (tree.counters.get(level) ?? plan.start - 1) + 1;
  tree.looks.set(level, look);
  const parents = style === 'multi-legal' || isLegalLabel(style) ? [...tree.looks].filter(([at, own]) => at < level && !sameLook(tree.levels[at], own)) : [];
  if (!parents.length && sameLook(plan, look) && start === next && (tree.used.has(level) || start === plan.start)) {
    tree.used.add(level);
    return tree.instance;
  }
  const instance = ++orderedInstanceCounter;
  listRestarts.push({ reference: tree.reference, instance, level, start, parents, ...(sameLook(plan, look) ? {} : { look }) });
  tree.counters.set(level, start - 1);
  return instance;
}

function countItem(counters: Map<number, number>, level: number, value: number) {
  counters.set(level, value);
  for (const deeper of [...counters.keys()]) if (deeper > level) counters.delete(deeper);
}

function headingNumber(label: string, level: number) {
  const learned = headingLevels.has(level) ? null : inferLevel(label, level, headingLevels, headingCounters);
  const inferred = learned && { ...learned, start: 1 };
  if (inferred && labelValue(label, level, new Map(headingLevels).set(level, inferred), headingCounters) !== null) headingLevels.set(level, inferred);
  const value = labelValue(label, level, headingLevels, headingCounters);
  if (value === null) return { reference: listReference(`ol:::heading:${label}`), level: 0, instance: 0 };
  const opens = !headingRun.instance && !headingRun.opened.has(level);
  const next = opens ? headingLevels.get(level)!.start : (headingCounters.get(level) ?? 0) + 1;
  const continues = value === next && ((headingCounters.has(level) && !headingRun.implied.has(level)) || headingRun.level !== level);
  headingRun.opened.add(level);
  countItem(headingCounters, level, value);
  headingRun.implied.delete(level);
  for (let at = 0; at < level; at += 1) {
    if (headingCounters.has(at)) continue;
    headingCounters.set(at, 1);
    headingRun.implied.add(at);
  }
  if (continues) return { reference: HEADING_LIST, level, instance: headingRun.instance };
  const instance = ++orderedInstanceCounter;
  headingRun = { ...headingRun, instance, level };
  listRestarts.push({ reference: HEADING_LIST, instance, level, start: value });
  return { reference: HEADING_LIST, level, instance };
}

async function listItem(item: JSONContent, context: Context): Promise<(Paragraph | Table)[]> {
  const out: (Paragraph | Table)[] = [];
  let first = true;
  for (const child of withHostedShapes((item.content ?? []) as BlockNode[]) as JSONContent[]) {
    if (first && (child.type === 'paragraph' || child.type === 'heading')) {
      const level = Math.min(8, context.listDepth - 1);
      const tree = context.ordered ? context.listTree : undefined;
      if (tree) countItem(tree.counters, level, (tree.counters.get(level) ?? tree.levels[level].start - 1) + 1);
      const numbering = context.listReference
        ? { numbering: { reference: context.listReference, level, instance: context.ordered ? context.listInstance : 0 } }
        : context.ordered
          ? { numbering: { reference: 'minh-ordered', level, instance: context.listInstance } }
          : { bullet: { level } };
      out.push(new Paragraph({ ...paragraphBase(child, { ...context, quote: false }), ...numbering, children: await inlineChildren(child.content, context) }));
      first = false;
    } else {
      out.push(...(await blockNode(child.type === 'paragraph' ? listContinuation(child, context.listDepth) : child, context)));
    }
  }
  return out;
}

const listContinuation = (node: JSONContent, depth: number): JSONContent => ({ ...node, attrs: { ...node.attrs, indent: (Number(node.attrs?.indent) || 0) + depth } });

async function textBoxNode(node: JSONContent, context: Context): Promise<Table> {
  const attrs = node.attrs ?? {};
  const percent = attrs.align === 'full' ? 100 : Number(attrs.boxWidth) || 50;
  const stroke = attrs.stroke === 'transparent' ? NO_BORDER : { style: BorderStyle.SINGLE, size: 8, color: hex(attrs.stroke) ?? '94A3B8' };
  const children = await blockNodes(node.content, { ...context, inTable: true });
  const fill = hex(attrs.fill);
  return new Table({
    width: { size: percent, type: WidthType.PERCENTAGE },
    columnWidths: [Math.round((context.contentWidth * TWIP * percent) / 100)],
    alignment: attrs.align === 'right' ? AlignmentType.RIGHT : attrs.align === 'center' ? AlignmentType.CENTER : AlignmentType.LEFT,
    rows: [new TableRow({ children: [new TableCell({ children: children.length ? children : [new Paragraph({ children: [] })], shading: fill ? { type: ShadingType.CLEAR, fill, color: 'auto' } : undefined, margins: { top: 120, bottom: 120, left: 160, right: 160 }, borders: { top: stroke, bottom: stroke, left: stroke, right: stroke } })] })],
  });
}

const NO_BORDER = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
const THIN = (color = 'C8CED8') => ({ style: BorderStyle.SINGLE, size: 4, color });
const TABLE_BORDERS: Record<string, Record<string, unknown>> = {
  plain: { top: NO_BORDER, bottom: NO_BORDER, left: NO_BORDER, right: NO_BORDER, insideHorizontal: NO_BORDER, insideVertical: NO_BORDER },
  lines: { top: THIN(), bottom: THIN(), left: NO_BORDER, right: NO_BORDER, insideHorizontal: THIN(), insideVertical: NO_BORDER },
  report: { top: { style: BorderStyle.SINGLE, size: 12, color: '1F3864' }, bottom: { style: BorderStyle.SINGLE, size: 12, color: '1F3864' }, left: NO_BORDER, right: NO_BORDER, insideHorizontal: THIN('E2E8F0'), insideVertical: NO_BORDER },
};
const HEADER_FILLS: Record<string, { fill: string; text?: string }> = { blue: { fill: '2B579A', text: 'FFFFFF' }, dark: { fill: '1F2430', text: 'FFFFFF' }, green: { fill: '107C41', text: 'FFFFFF' }, striped: { fill: 'E8EDF5' }, grid: { fill: 'F1F4F8' }, lines: { fill: 'F8FAFC' } };
const CELL_EDGES: Record<string, string[]> = { all: ['top', 'bottom', 'left', 'right'], bottom: ['bottom'], top: ['top'], sides: ['left', 'right'], none: [] };

const cellBorders = (value: unknown) => {
  if (!value) return undefined;
  const on = CELL_EDGES[String(value)] ?? [];
  return Object.fromEntries(['top', 'bottom', 'left', 'right'].map((edge) => [edge, on.includes(edge) ? THIN('334155') : NO_BORDER]));
};

const TEXT_DIRECTION: Record<string, (typeof TextDirection)[keyof typeof TextDirection]> = { 'vertical-rl': TextDirection.TOP_TO_BOTTOM_RIGHT_TO_LEFT, 'vertical-lr': TextDirection.BOTTOM_TO_TOP_LEFT_TO_RIGHT };
const TABLE_ALIGN: Record<string, (typeof AlignmentType)[keyof typeof AlignmentType]> = { center: AlignmentType.CENTER, right: AlignmentType.RIGHT };
const V_ALIGN: Record<string, (typeof VerticalAlignTable)[keyof typeof VerticalAlignTable]> = { top: VerticalAlignTable.TOP, middle: VerticalAlignTable.CENTER, bottom: VerticalAlignTable.BOTTOM };

const MIN_COLUMN = 25;

function cellColumns(table: JSONContent): Map<JSONContent, number> {
  const columns = new Map<JSONContent, number>();
  const covered: number[] = [];
  for (const row of table.content ?? []) {
    let column = 0;
    const taken: [number, number][] = [];
    for (const cell of row.content ?? []) {
      while (covered[column] > 0) column += 1;
      columns.set(cell, column);
      for (let index = 0; index < (Number(cell.attrs?.colspan) || 1); index += 1, column += 1) taken.push([column, Number(cell.attrs?.rowspan) || 1]);
    }
    covered.forEach((rows, index) => { covered[index] = Math.max(0, rows - 1); });
    taken.forEach(([index, rows]) => { covered[index] = rows - 1; });
  }
  return columns;
}

async function tableNode(node: JSONContent, context: Context): Promise<Table> {
  const preset = String(node.attrs?.tableStyle ?? 'grid');
  const headFill = HEADER_FILLS[preset];
  const rows: TableRow[] = [];
  let rowIndex = 0;
  const firstRow = node.content?.[0]?.content ?? [];
  const columnWidths = firstRow.flatMap((cell) => {
    const widths = cell.attrs?.colwidth as number[] | null | undefined;
    return widths?.length ? widths.map((value) => Math.round(value * TWIP)) : Array.from({ length: Number(cell.attrs?.colspan) || 1 }, () => 0);
  });
  const hasWidths = columnWidths.some(Boolean);
  const padding = node.attrs?.cellPadding === null || node.attrs?.cellPadding === undefined ? null : Math.round(Number(node.attrs.cellPadding) * TWIP);
  const cellMargins = padding === null ? { top: 80, bottom: 80, left: 120, right: 120 } : { top: padding, bottom: padding, left: padding, right: padding };
  const autofit = String(node.attrs?.autofit ?? '');
  const tableWidth = Number(node.attrs?.tableWidth);
  const open = columnWidths.filter((value) => !value).length;
  const room = context.contentWidth * TWIP * (tableWidth > 0 ? tableWidth / 100 : 1) - columnWidths.reduce((sum, value) => sum + value, 0);
  const fallback = open ? Math.round(Math.max(room / open, MIN_COLUMN * TWIP)) : 0;
  const cellRoom = (column: number, span: number) => {
    if (autofit === 'contents' || !columnWidths.length) return context.contentWidth;
    const width = columnWidths.slice(column, column + span).reduce((sum, value) => sum + (value || fallback), 0);
    return Math.min(context.contentWidth, Math.max(MIN_COLUMN, (width - cellMargins.left - cellMargins.right) / TWIP));
  };
  const map = cellColumns(node);
  for (const row of node.content ?? []) {
    const cells: TableCell[] = [];
    let header = false;
    for (const cell of row.content ?? []) {
      header = header || cell.type === 'tableHeader';
      const headerText = cell.type === 'tableHeader' && headFill?.text ? { color: headFill.text } : {};
      const isHeaderCell = cell.type === 'tableHeader';
      const cellContent = isHeaderCell
        ? (cell.content ?? []).map((paragraph) => ({ ...paragraph, content: (paragraph.content ?? []).map((text) => ({ ...text, marks: [...(text.marks ?? []), { type: 'bold' }, ...(headerText.color ? [{ type: 'textStyle', attrs: { color: `#${headerText.color}` } }] : [])] })) }))
        : cell.content;
      const children = await blockNodes(cellContent, { ...context, contentWidth: cellRoom(map.get(cell) ?? 0, Number(cell.attrs?.colspan) || 1), inTable: true, listDepth: 0, ordered: false, listFrame: null, listTree: undefined });
      const stripe = preset === 'striped' && rowIndex % 2 === 0 && cell.type !== 'tableHeader' ? 'F5F7FB' : undefined;
      const background = hex(cell.attrs?.backgroundColor) ?? (cell.type === 'tableHeader' ? headFill?.fill : stripe);
      const content = children.length ? children : [new Paragraph({ children: [] })];
      cells.push(new TableCell({
        children: content,
        columnSpan: Number(cell.attrs?.colspan) > 1 ? Number(cell.attrs?.colspan) : undefined,
        rowSpan: Number(cell.attrs?.rowspan) > 1 ? Number(cell.attrs?.rowspan) : undefined,
        shading: background ? { type: ShadingType.CLEAR, fill: background, color: 'auto' } : undefined,
        margins: cellMargins,
        textDirection: TEXT_DIRECTION[String(cell.attrs?.textDirection ?? '')],
        verticalAlign: V_ALIGN[String(cell.attrs?.vAlign ?? '')],
        borders: cellBorders(cell.attrs?.cellBorders),
      }));
    }
    const rowHeight = Number(row.attrs?.rowHeight);
    rows.push(new TableRow({
      children: cells,
      tableHeader: Boolean(row.attrs?.repeatHeader) || (header && rowIndex === 0),
      ...(rowFullyDeleted(row) ? { deletion: revisionChange(revisionOf(row.content?.[0]?.content?.[0]?.content?.[0], 'deletion') ?? { type: 'deletion' }) } : {}),
      ...(rowHeight > 0 ? { height: { value: Math.round(rowHeight * TWIP), rule: HeightRule.ATLEAST } } : {}),
    }));
    rowIndex++;
  }
  return new Table({
    rows,
    width: tableWidth > 0 ? { size: tableWidth, type: WidthType.PERCENTAGE } : autofit === 'contents' ? { size: 0, type: WidthType.AUTO } : { size: 100, type: WidthType.PERCENTAGE },
    borders: TABLE_BORDERS[preset] as never,
    ...(TABLE_ALIGN[String(node.attrs?.tableAlign ?? '')] ? { alignment: TABLE_ALIGN[String(node.attrs?.tableAlign)] } : {}),
    ...(hasWidths ? { columnWidths: columnWidths.map((value) => value || fallback), layout: autofit === 'contents' ? TableLayoutType.AUTOFIT : TableLayoutType.FIXED } : {}),
  });
}

const REGION_RUN = { color: '6B7280', size: 18 };

const tokenRuns = (text: string, title: string): TextRun[] => {
  const parts = text.split(/(\{page\}|\{pages\}|\{title\}|\{date\})/);
  return parts.filter(Boolean).map((part) => {
    if (part === '{page}') return new TextRun({ ...REGION_RUN, children: [PageNumber.CURRENT] });
    if (part === '{pages}') return new TextRun({ ...REGION_RUN, children: [PageNumber.TOTAL_PAGES] });
    if (part === '{title}') return new TextRun({ ...REGION_RUN, text: title });
    if (part === '{date}') return new TextRun({ ...REGION_RUN, text: new Date().toLocaleDateString('vi-VN') });
    return new TextRun({ ...REGION_RUN, text: part });
  });
};

const pageNumberRuns = (format: PageSettings['pageNumberFormat']): TextRun[] => {
  const field = new TextRun({ ...REGION_RUN, children: [PageNumber.CURRENT] });
  if (format === 'plain' || format === 'roman') return [field];
  if (format === 'page') return [new TextRun({ ...REGION_RUN, text: 'Trang ' }), field];
  if (format === 'dash') return [new TextRun({ ...REGION_RUN, text: '– ' }), field, new TextRun({ ...REGION_RUN, text: ' –' })];
  return [new TextRun({ ...REGION_RUN, text: 'Trang ' }), field, new TextRun({ ...REGION_RUN, text: ' / ' }), new TextRun({ ...REGION_RUN, children: [PageNumber.TOTAL_PAGES] })];
};

function regionParagraph(page: PageSettings, text: string, zone: 'header' | 'footer', contentWidth: number, title: string, withNumber: boolean) {
  const parts = text.split('\t');
  const zones = parts.length === 1 ? [parts[0], '', ''] : [parts[0] ?? '', parts[1] ?? '', parts[2] ?? ''];
  const slots: TextRun[][] = zones.map((value) => tokenRuns(value, title));
  const position = page.pageNumberPosition ?? 'bottom-right';
  if (withNumber && page.pageNumbers && position.startsWith(zone === 'header' ? 'top' : 'bottom')) {
    const slot = position.endsWith('left') ? 0 : position.endsWith('center') ? 1 : 2;
    slots[slot] = [...slots[slot], ...(slots[slot].length ? [new TextRun({ ...REGION_RUN, text: '  ' })] : []), ...pageNumberRuns(page.pageNumberFormat)];
  }
  const twips = Math.round(contentWidth * TWIP);
  return new Paragraph({
    tabStops: [{ type: TabStopType.CENTER, position: Math.round(twips / 2) }, { type: TabStopType.RIGHT, position: twips }],
    children: [...slots[0], new TextRun({ text: '\t' }), ...slots[1], new TextRun({ text: '\t' }), ...slots[2]],
  });
}

const paragraphStyle = (def: DocStyleDef) => ({
  run: {
    ...(def.font ? { font: def.font } : {}),
    ...(def.size ? { size: Math.round(def.size * 2) } : {}),
    ...(def.color ? { color: hex(def.color) } : {}),
    ...(def.bold !== undefined ? { bold: def.bold } : {}),
    ...(def.italic !== undefined ? { italics: def.italic } : {}),
    ...(def.underline ? { underline: {} } : {}),
    ...(def.caps ? { allCaps: true } : {}),
  },
  paragraph: {
    ...(def.align && ALIGN[def.align] ? { alignment: ALIGN[def.align] } : {}),
    spacing: {
      ...(def.before !== undefined ? { before: Math.round(def.before * 20) } : {}),
      ...(def.after !== undefined ? { after: Math.round(def.after * 20) } : {}),
      ...(def.line ? { line: Math.round(def.line * 240) } : {}),
    },
  },
});

const docStyles = (page: PageSettings) => {
  const styles = resolveStyles(page);
  const builtIn = { h1: 'heading1', h2: 'heading2', h3: 'heading3', h4: 'heading4', h5: 'heading5', h6: 'heading6', title: 'title' } as const;
  const defaults: Record<string, unknown> = { document: { run: { font: page.fontFamily ?? 'Arial', size: Math.round((page.fontSize ?? 12) * 2) }, paragraph: paragraphStyle(styles.normal).paragraph } };
  for (const [id, key] of Object.entries(builtIn)) defaults[key] = paragraphStyle(styles[id]);
  const paragraphStyles = Object.entries(styles).filter(([id]) => !(id in builtIn) && id !== 'normal').map(([id, def]) => ({
    id: STYLE_IDS[id] ?? id,
    name: def.name,
    basedOn: 'Normal',
    next: 'Normal',
    quickFormat: true,
    ...paragraphStyle(def),
  }));
  return { default: defaults, paragraphStyles };
};

const levelPath = (from: number, level: number) => Array.from({ length: level - from + 1 }, (_, index) => `%${from + index + 1}`).join('.');
const MULTILEVEL_FORMATS: Record<string, (level: number, from: number) => { format: (typeof LevelFormat)[keyof typeof LevelFormat]; text: string }> = {
  'multi-outline': (level, from) => ({ format: LEVEL_FORMATS[outlineFormat(level - from)], text: `%${level + 1}.` }),
  'multi-legal': (level, from) => ({ format: LevelFormat.DECIMAL, text: `${levelPath(from, level)}.` }),
};

function levelOptions(kind: string, style: string, level: number, start?: number, { from, ordered, place }: Pick<ListPlan, 'from' | 'ordered' | 'place'> = { from: 0, ordered: 0 }): ILevelsOptions {
  if (style.startsWith('heading:')) return { level, format: LevelFormat.NONE, text: style.slice('heading:'.length), suffix: LevelSuffix.SPACE, alignment: AlignmentType.START, style: { paragraph: { indent: { left: 0, firstLine: 0 } } } };
  const label = kind === 'ol' ? listLabel(style) : null;
  const number = NUMBER_FORMATS[style];
  const multi = MULTILEVEL_FORMATS[style]?.(level, Math.min(from, level));
  return {
    level,
    format: label ? LEVEL_FORMATS[label.format] ?? LevelFormat.DECIMAL : multi?.format ?? (kind === 'ol' ? (number?.format ?? LevelFormat.DECIMAL) : LevelFormat.BULLET),
    text: label ? labelWith(label.text, `%${level + 1}`, levelPath(Math.min(ordered, level), level)) : multi?.text ?? (kind === 'ol' ? (number?.text(level + 1) ?? `%${level + 1}.`) : (BULLET_TEXT[style] ?? style)),
    ...(start === undefined ? {} : { start }),
    ...(printsLegal({ style, from, ordered }, level) ? { isLegalNumberingStyle: true } : {}),
    alignment: AlignmentType.START,
    style: { paragraph: { indent: place ? placeIndent(place) : { left: 720 * (level + 1), hanging: 360 } } },
  };
}

const headingOptions = (): ILevelsOptions[] => Array.from({ length: MAX_LEVELS }, (_, level) => {
  const known = headingLevels.get(level);
  return {
    level,
    format: known ? LEVEL_FORMATS[cssFormat(known.format)] : LevelFormat.NONE,
    text: known?.text ?? '',
    start: known?.start ?? 1,
    ...(known?.legal ? { isLegalNumberingStyle: true } : {}),
    suffix: LevelSuffix.SPACE,
    alignment: AlignmentType.START,
    style: { paragraph: { indent: { left: 0, firstLine: 0 } } },
  };
});

class ReplacedLevel extends LevelOverride {
  constructor(level: number, look?: ListLook, start?: number) {
    super(level, start);
    if (look) this.root.push(new Level(levelOptions('ol', look.style || 'outline-default', level, start, look)));
  }
}

function applyRestarts(numbering: Document['Numbering']) {
  for (const restart of listRestarts) {
    numbering.createConcreteNumberingInstance(restart.reference, restart.instance);
    const created = numbering.ConcreteNumbering.at(-1);
    if (created) (created as unknown as { root: unknown[] }).root.splice(2, Infinity, ...(restart.parents ?? []).map(([at, look]) => new ReplacedLevel(at, look)), new ReplacedLevel(restart.level, restart.look, restart.start));
  }
}

const listLevels = () => {
  const config: { reference: string; levels: ILevelsOptions[] }[] = headingLevels.size ? [{ reference: HEADING_LIST, levels: headingOptions() }] : [];
  for (const [reference, value] of listFormats) {
    if (value.startsWith('tree:')) {
      const plans: ListPlan[] = JSON.parse(value.slice(value.indexOf('[')));
      config.push({ reference, levels: plans.map((plan, level) => plan.bullet ? levelOptions('ul', 'disc', level) : levelOptions('ol', plan.style || 'outline-default', level, plan.start, plan)) });
      continue;
    }
    const [kind, startValue, startPlace, ...named] = value.split(':');
    const [startLevel, left, first] = startPlace.split('~');
    const place = left === undefined ? undefined : { left: Number(left), first: Number(first) };
    const levels = Array.from({ length: MAX_LEVELS }, (_, level) => levelOptions(kind, named.join(':'), level, startValue && Number(startLevel) === level ? Number(startValue) : undefined, { from: 0, ordered: 0, place }));
    config.push({ reference, levels });
  }
  return config;
};

async function writeNoBreakHyphens(zip: import('jszip')) {
  for (const file of zip.file(/^word\/(?:document|header\d*|footer\d*|footnotes|endnotes)\.xml$/)) {
    const xml = await file.async('string');
    const next = xml.replace(/<w:t(?:\s[^>]*)?>([^<]*\u2011[^<]*)<\/w:t>/g, (_, text: string) =>
      text.split('\u2011').map((part) => (part ? `<w:t xml:space="preserve">${part}</w:t>` : '')).join('<w:noBreakHyphen/>'));
    if (next !== xml) zip.file(file.name, next);
  }
}

export async function exportDocx(sourceJson: JSONContent, sourcePage: PageSettings, sourceTitle: string, sourceComments: CommentItem[] = []): Promise<Blob> {
  const [json, page, title, comments] = xmlSafeStrings([sourceJson, sourcePage, sourceTitle, sourceComments] as const);
  orderedInstanceCounter = 0;
  bookmarkCounter = 0;
  linkedPictureCount = 0;
  equationCounter = 0;
  revisionCounter = 0;
  restartShapeIds();
  listFormats = new Map();
  listRestarts = [];
  headingLevels = new Map();
  headingCounters = new Map();
  headingRun = { instance: 0, level: -1, opened: new Set(), implied: new Set() };
  footnoteStore = {};
  endnoteStore = {};
  const writtenComments = planComments(json, comments);
  const size = PAGE_SIZES[page.size];
  const landscape = page.orientation === 'landscape';
  const width = landscape ? size.height : size.width;
  const contentWidth = Math.max(200, width - page.margins.left - page.margins.right);
  const context: Context = { listDepth: 0, ordered: false, listInstance: 0, listFrame: null, inTable: false, quote: false, contentWidth };
  const groups: { columns: number; nodes: JSONContent[] }[] = [];
  const baseColumns = page.columns ?? 1;
  for (const node of json.content ?? []) {
    const columns = node.type === 'columnSection' ? Number(node.attrs?.count) || 2 : baseColumns;
    const last = groups[groups.length - 1];
    if (last && last.columns === columns && node.type !== 'columnSection') last.nodes.push(node);
    else groups.push({ columns, nodes: [node] });
  }
  if (!groups.length) groups.push({ columns: baseColumns, nodes: [] });
  const sectionBodies: { columns: number; children: (Paragraph | Table)[] }[] = [];
  for (const group of groups) sectionBodies.push({ columns: group.columns, children: await blockNodes(group.nodes, context) });
  const levels = Array.from({ length: 9 }, (_, level) => ({
    level,
    format: LevelFormat.DECIMAL,
    text: `%${level + 1}.`,
    alignment: AlignmentType.START,
    style: { paragraph: { indent: { left: 720 * (level + 1), hanging: 360 } } },
  }));
  const region = (text: string | undefined, zone: 'header' | 'footer', withNumber = true) => regionParagraph(page, text ?? '', zone, contentWidth, title, withNumber);
  const headers = {
    default: new Header({ children: [region(page.header, 'header')] }),
    ...(page.differentFirstPage ? { first: new Header({ children: [region(page.headerFirst, 'header', false)] }) } : {}),
    ...(page.differentOddEven ? { even: new Header({ children: [region(page.headerEven, 'header')] }) } : {}),
  };
  const footers = {
    default: new Footer({ children: [region(page.footer, 'footer')] }),
    ...(page.differentFirstPage ? { first: new Footer({ children: [region(page.footerFirst, 'footer', false)] }) } : {}),
    ...(page.differentOddEven ? { even: new Footer({ children: [region(page.footerEven, 'footer')] }) } : {}),
  };
  const roman = page.pageNumberFormat === 'roman';
  const document = new Document({
    creator: page.properties?.author || 'Office 23',
    title,
    subject: page.properties?.subject,
    keywords: page.properties?.keywords,
    styles: docStyles(page) as never,
    footnotes: footnoteStore,
    ...(Object.keys(endnoteStore).length ? { endnotes: endnoteStore } : {}),
    ...(writtenComments.length ? { comments: { children: writtenComments } } : {}),
    evenAndOddHeaderAndFooters: Boolean(page.differentOddEven),
    numbering: { config: [{ reference: 'minh-ordered', levels }, ...listLevels()] as never },
    sections: sectionBodies.map((body, index) => ({
      properties: {
        ...(index ? { type: SectionType.CONTINUOUS } : {}),
        ...(index === 0 && page.differentFirstPage ? { titlePage: true } : {}),
        column: { count: body.columns, space: page.columnGap ? Math.round(page.columnGap * 15) : 480, equalWidth: true, ...(page.columnLine ? { separate: true } : {}) },
        page: {
          size: { width: size.width * TWIP, height: size.height * TWIP, orientation: landscape ? PageOrientation.LANDSCAPE : PageOrientation.PORTRAIT },
          margin: { top: page.margins.top * TWIP, right: page.margins.right * TWIP, bottom: page.margins.bottom * TWIP, left: page.margins.left * TWIP, header: 480, footer: 480 },
          ...(index === 0 ? { pageNumbers: { start: page.pageNumberStart ?? 1, formatType: roman ? NumberFormat.UPPER_ROMAN : NumberFormat.DECIMAL } } : {}),
        },
      },
      ...(index === 0 ? { headers, footers } : {}),
      children: body.children.length ? body.children : [new Paragraph({ children: [] })],
    })),
  });
  applyRestarts(document.Numbering);
  const blob = await Packer.toBlob(document);
  const watermark = docWatermarkSpec(page);
  const placed = placedShapeObjects();
  const linkedPictures = linkedPictureCount + linkedShapePictures();
  const hyphens = /\u2011/.test(JSON.stringify([json, page]));
  if (!watermark && !placed.length && !linkedPictures && !hyphens) return blob;
  const JSZip = (await import('jszip')).default;
  const zip = await JSZip.loadAsync(await blob.arrayBuffer());
  if (placed.length) {
    const { addShapeObjects } = await import('./docxObjects');
    await addShapeObjects(zip, placed);
  }
  if (linkedPictures) await linkPictures(zip);
  if (hyphens) await writeNoBreakHyphens(zip);
  const marked = watermark ? await injectDocxWatermark(zip, watermark, contentWidth) : false;
  if (!marked && !placed.length && !linkedPictures && !hyphens) return blob;
  return zip.generateAsync({ type: 'blob', mimeType: blob.type || 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', compression: 'DEFLATE' });
}

export async function importDocx(buffer: ArrayBuffer): Promise<string> {
  const [mammoth, { markDocxLook }] = await Promise.all([import('mammoth'), import('./docxImport')]);
  const look = await markDocxLook(buffer).catch(() => ({ buffer, styleMap: [] as string[], restore: (html: string) => html }));
  const result = await mammoth.convertToHtml({ arrayBuffer: look.buffer }, {
    styleMap: [
      ...look.styleMap,
      "p[style-name='Title'] => h1:fresh",
      "p[style-name='Subtitle'] => h2:fresh",
      "p[style-name='Quote'] => blockquote > p:fresh",
      "p[style-name='Intense Quote'] => blockquote > p:fresh",
      'u => u',
      'strike => s',
    ],
  });
  return look.restore(result.value);
}

export { jsonToMarkdown } from './docMarkdown';
