import { uid } from './workbookBasics';
import type { SlideComment, SlideData, SlideElement } from './slideTypes';

const MARKER_STEP = 4;
const MARKERS_PER_ROW = 20;
const EDGE = 2;

export function newSlideComment(slide: SlideData, element: SlideElement | null | undefined, author: string, text: string): SlideComment {
  const before = (slide.comments ?? []).filter((comment) => comment.elementId === element?.id).length;
  const shift = (before % MARKERS_PER_ROW) * MARKER_STEP;
  return {
    id: uid('cm'),
    author,
    text,
    createdAt: Date.now(),
    ...(element ? { elementId: element.id } : {}),
    position: element ? { x: element.width - shift, y: 0 } : { x: EDGE + shift, y: EDGE },
    read: true,
  };
}

export const newCommentReply = (author: string, text: string) => ({ id: uid('rp'), author, text, createdAt: Date.now() });

export function duplicateComments(comments: SlideComment[], elementIds: Map<string, string>): SlideComment[] {
  return comments.map((comment) => ({
    ...comment,
    id: uid('cm'),
    ...(comment.elementId ? { elementId: elementIds.get(comment.elementId) ?? comment.elementId } : {}),
    ...(comment.replies ? { replies: comment.replies.map((reply) => ({ ...reply, id: uid('rp') })) } : {}),
  }));
}

export function commentPoint(comment: SlideComment, elements: SlideElement[]): { x: number; y: number } {
  const element = comment.elementId ? elements.find((item) => item.id === comment.elementId) : undefined;
  const offset = comment.position ?? { x: element?.width ?? EDGE, y: element ? 0 : EDGE };
  const clamp = (value: number) => Math.max(0, Math.min(100, value));
  return { x: clamp((element?.x ?? 0) + offset.x), y: clamp((element?.y ?? 0) + offset.y) };
}
