import { isComplexText, type DrawnLine } from './docxDrawing';
import { readArea, shapeOf, withHostedShapes, type BlockNode } from './docShapeBlocks';
import { diagramMembers, shapePaint, shapeScene } from './docShapes';

const PX_PER_PT = 4 / 3;
const DEFAULT_SIZE = 11 * PX_PER_PT;

type Mark = { type: string; attrs?: Record<string, unknown> };

const textOf = (node: BlockNode): string => (node.type === 'hardBreak' ? '\n' : node.text ?? (node.content ?? []).map(textOf).join(''));

const pixelSize = (value: unknown) => {
  const size = parseFloat(String(value ?? ''));
  return Number.isFinite(size) && size > 0 ? (String(value).endsWith('px') ? size : size * PX_PER_PT) : DEFAULT_SIZE;
};

function drawnLines(blocks: BlockNode[]): DrawnLine[] | null {
  const plain = blocks.every((block) => ['paragraph', 'heading'].includes(block.type ?? '') && (block.content ?? []).every((item) => item.type === 'text' || item.type === 'hardBreak'));
  if (!plain || isComplexText(blocks.map(textOf).join('\n'))) return null;
  return blocks.map((block) => {
    const marks = (block.content?.find((item) => item.type === 'text')?.marks ?? []) as Mark[];
    const style = marks.find((mark) => mark.type === 'textStyle')?.attrs;
    const color = String(style?.color ?? '');
    return {
      text: textOf(block),
      size: pixelSize(style?.fontSize),
      align: String(block.attrs?.textAlign ?? 'left'),
      bold: block.type === 'heading' || marks.some((mark) => mark.type === 'bold'),
      italic: marks.some((mark) => mark.type === 'italic'),
      ...(color ? { color } : {}),
    };
  });
}

const listLines = (blocks: BlockNode[]): BlockNode[] => blocks.flatMap((block) => {
  if (block.type !== 'bulletList' && block.type !== 'orderedList') return [block];
  return (block.content ?? []).flatMap((item, index) => listLines(item.content ?? []).map((line, at) => (at ? line : { ...line, content: [{ type: 'text', text: block.type === 'bulletList' ? '\u2022 ' : `${index + 1}. `, marks: line.content?.[0]?.marks }, ...(line.content ?? [])] })));
});

function pictured(node: BlockNode): { image?: BlockNode; boxes: BlockNode[] } {
  const shape = shapeOf(node.attrs);
  if (!shape) return { boxes: [] };
  const members = node.type === 'textBox' ? [{ member: 1, content: node.content ?? [] }] : (node.content ?? []).map((box) => ({ member: readArea(box.attrs?.wordShape)?.member ?? 0, content: box.content ?? [] }));
  const written = new Map<number, DrawnLine[]>();
  const drawn = diagramMembers(shape);
  const paint = shape.tree.name === 'wsp' ? shapePaint(shape) : { fill: 'transparent', stroke: 'transparent' };
  const boxes: BlockNode[] = [];
  for (const { member, content } of members) {
    const lines = drawnLines(drawn.has(member) ? listLines(content) : content);
    if (lines) written.set(member, lines);
    else boxes.push({ type: 'textBox', attrs: { align: 'center', boxWidth: '50', ...paint }, content: content.map(plainBlock) });
  }
  const { art } = shapeScene(shape, written);
  if (!art) return { boxes: boxes.length ? boxes : [{ type: 'textBox', attrs: { align: 'center', boxWidth: '50', ...paint }, content: members.flatMap((item) => item.content) }] };
  const { place } = shape;
  const label = members.map((item) => item.content.map(textOf).join(' ')).join(' ').trim();
  const attrs = {
    src: art.src, alt: shape.alt || label || shape.name, width: art.width, height: art.height,
    ...(place.wrap ? { wrap: place.wrap, align: place.align ?? 'inline', offsetX: place.offsetX + art.left, offsetY: place.offsetY + art.top, zIndex: place.zIndex } : place.align ? { align: place.align } : {}),
  };
  return { image: { type: 'image', attrs }, boxes };
}

function plainBlock(node: BlockNode): BlockNode {
  if (!node.content) return node;
  const content: BlockNode[] = [];
  for (const block of withHostedShapes(node.content)) {
    const boxes: BlockNode[] = [];
    const inner = (block.content ?? []).flatMap((item) => {
      if (!item.attrs?.wordShape) return [item];
      const result = pictured(item);
      boxes.push(...result.boxes);
      return result.image ? [result.image] : [];
    });
    if (block.content && inner.length < 1 && boxes.length) content.push(...boxes);
    else content.push(plainBlock(block.content ? { ...block, content: inner } : block), ...boxes);
  }
  return { ...node, content };
}

export const shapesAsPictures = <T extends BlockNode>(json: T): T => plainBlock(json) as T;
