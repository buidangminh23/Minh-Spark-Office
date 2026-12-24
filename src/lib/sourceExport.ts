import type { PresentationData, SlideData } from './slideTypes';
import { stampable } from './docShapeBlocks';
import { contentSignature, loadSourceFile, type SourceFile } from './sourceFiles';

export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

export const docSignature = (json: unknown, page: unknown) => contentSignature({ json: stampable(json), page });

type FlatDoc = { content?: unknown[] };

export async function docStamp(source: SourceFile, json: unknown, page: unknown, flat: FlatDoc): Promise<Pick<SourceFile, 'signature' | 'blocks'>> {
  const signature = docSignature(json, page);
  try {
    const { stampDocBlocks } = await import('./docxPreserve');
    const blocks = await stampDocBlocks(source.bytes, (flat.content ?? []) as never[]);
    return blocks ? { signature, blocks: { ...blocks, page: contentSignature(page) } } : { signature };
  } catch {
    return { signature };
  }
}

export async function docxKeepingSource(id: string, json: unknown, page: unknown, flat: FlatDoc, build: () => Promise<Blob>): Promise<Blob> {
  const source = await loadSourceFile(id);
  if (!source?.signature) return build();
  if (source.signature === docSignature(json, page)) return new Blob([source.bytes as BlobPart], { type: DOCX_MIME });
  const generated = await build();
  if (!source.blocks || source.blocks.page !== contentSignature(page)) return generated;
  try {
    const { mergeDocument } = await import('./docxPreserve');
    const merged = await mergeDocument(source.bytes, new Uint8Array(await generated.arrayBuffer()), source.blocks, (flat.content ?? []) as never[]);
    return new Blob([merged as BlobPart], { type: DOCX_MIME });
  } catch (error) {
    console.warn('Original document blocks could not be kept:', error);
    return generated;
  }
}

const presentationFrame = (presentation: PresentationData) => contentSignature({ ...presentation, slides: [] });

const COMMENTS_STAMP = 'comments';

function stripComments(presentation: PresentationData): PresentationData {
  return { ...presentation, slides: presentation.slides.map(({ comments: _comments, ...slide }) => slide) };
}

export const presentationStamp = (presentation: PresentationData): Pick<SourceFile, 'signature' | 'parts'> => {
  const plain = stripComments(presentation);
  return {
    signature: contentSignature(plain),
    parts: [presentationFrame(plain), ...plain.slides.map((slide) => contentSignature(slide)), COMMENTS_STAMP],
  };
};

export type PptxShapeIds = Map<string, number>;
export const shapeKey = (slideId: string, elementId: string) => `${slideId}\n${elementId}`;

export async function buildPptxKeepingSource(
  id: string | undefined,
  presentation: PresentationData,
  build: (presentation: PresentationData, shapeIds?: PptxShapeIds) => Promise<Uint8Array>,
): Promise<Uint8Array> {
  const source = id ? await loadSourceFile(id) : undefined;
  if (!source?.signature || !source.parts?.length) return build(presentation);
  const plain = stripComments(presentation);
  const [frame, ...stamps] = source.parts;
  const tracked = stamps.at(-1) === COMMENTS_STAMP;
  const slides = tracked ? stamps.slice(0, -1) : stamps;
  const unchanged = source.signature === contentSignature(plain);
  if (!unchanged && frame !== presentationFrame(plain)) return build(presentation);
  try {
    const { writePptxComments } = await import('./pptxComments');
    const sourceShape = (slide: SlideData) => (elementId: string) => slide.elements.find((item) => item.id === elementId)?.sourceShapeId;
    if (unchanged) return await writePptxComments(source.bytes, presentation.slides.map((slide) => ({ slide, keep: !tracked, shapeOf: sourceShape(slide) })));
    const { mergePresentation, planSlides } = await import('./pptxPreserve');
    const shapeIds: PptxShapeIds = new Map();
    const plan = planSlides(slides, plain.slides.map((slide) => contentSignature(slide)));
    const { keepSourceCharts } = await import('./pptxSourceCharts');
    const generated = await keepSourceCharts(source.bytes, await build(plain, shapeIds), plain,
      plan.flatMap((step, index) => (step.from === 'generated' ? [index] : [])), (slideId, elementId) => shapeIds.get(shapeKey(slideId, elementId)));
    const merged = await mergePresentation(source.bytes, generated, plan);
    return await writePptxComments(merged, presentation.slides.map((slide, index) => plan[index].from === 'source'
      ? { slide, keep: !tracked, shapeOf: sourceShape(slide) }
      : { slide, shapeOf: (elementId) => shapeIds.get(shapeKey(slide.id, elementId)) }));
  } catch (error) {
    console.warn('Original slides could not be kept:', error);
    return build(presentation);
  }
}
