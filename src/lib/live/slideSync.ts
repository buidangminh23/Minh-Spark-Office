import type * as Y from 'yjs';
import type { SlideContent } from '../storage';
import type { PresentationData, SlideComment, SlideData, SlideElement } from '../slideTypes';
import { parseJson, readFlat, type FlatState } from './flatSync';
import { writeLocalChanges } from './localChanges';

export const SLIDE_MAP = 'slideState';
export const SLIDE_COMMENT_MAP = 'slideComments';

const isCommentKey = (key: string) => key.startsWith('c:') || key.startsWith('r:');
const only = (state: FlatState, comments: boolean): FlatState => new Map([...state].filter(([key]) => isCommentKey(key) === comments));

export function readSlides(ydoc: Y.Doc): FlatState {
  return new Map([...only(readFlat(ydoc.getMap(SLIDE_MAP)), false), ...readFlat(ydoc.getMap(SLIDE_COMMENT_MAP))]);
}

export function writeSlides(ydoc: Y.Doc, base: FlatState, local: FlatState, origin?: unknown) {
  let written = 0;
  ydoc.transact(() => {
    written += writeLocalChanges(ydoc.getMap(SLIDE_COMMENT_MAP), only(base, true), only(local, true), origin);
    written += writeLocalChanges(ydoc.getMap(SLIDE_MAP), only(base, false), only(local, false), origin);
  }, origin);
  return written;
}

export function sharedBase(state: FlatState, shared: FlatState): FlatState {
  return new Map([...state].flatMap(([key, value]) => {
    const now = shared.get(key);
    if (now === undefined) return [];
    return [[key, key.startsWith('s:') && parseJson<SlideData>(now)?.comments ? now : value] as [string, string]];
  }));
}

type SlideBase = Omit<SlideData, 'elements'> & { elementOrder: string[]; commentOrder?: string[] };
type CommentReply = NonNullable<SlideComment['replies']>[number];
type SharedComment = { slideId: string; comment: Omit<SlideComment, 'replies'>; replyOrder?: string[] };
type SharedReply = { slideId: string; commentId: string; reply: CommentReply };

function pick<T>(outer: Map<string, Map<string, T>>, key: string): Map<string, T> {
  if (!outer.has(key)) outer.set(key, new Map());
  return outer.get(key)!;
}

function inOrder<T>(order: string[] | undefined, pool: Map<string, T>): T[] {
  const known = (order ?? []).filter((id) => pool.has(id));
  return [...new Set([...known, ...pool.keys()])].map((id) => pool.get(id)!);
}

function flattenComments(state: FlatState, slideId: string, comments: SlideComment[]) {
  for (const { replies, ...comment } of comments) {
    const shared: SharedComment = { slideId, comment, ...(replies ? { replyOrder: replies.map((reply) => reply.id) } : {}) };
    state.set(`c:${slideId}:${comment.id}`, JSON.stringify(shared));
    for (const reply of replies ?? []) state.set(`r:${slideId}:${comment.id}:${reply.id}`, JSON.stringify({ slideId, commentId: comment.id, reply } satisfies SharedReply));
  }
}

export function flattenPresentation(content: SlideContent): FlatState {
  const state: FlatState = new Map();
  const { slides, ...deck } = content.presentation;
  state.set('deck', JSON.stringify(deck));
  state.set('order', JSON.stringify(slides.map((slide) => slide.id)));
  state.set('comments', JSON.stringify(content.comments ?? []));
  for (const slide of slides) {
    const { elements, comments, ...rest } = slide;
    const base: SlideBase = { ...rest, elementOrder: elements.map((element) => element.id), ...(comments ? { commentOrder: comments.map((comment) => comment.id) } : {}) };
    state.set(`s:${slide.id}`, JSON.stringify(base));
    for (const element of elements) state.set(`e:${slide.id}:${element.id}`, JSON.stringify(element));
    flattenComments(state, slide.id, comments ?? []);
  }
  return state;
}

export function unflattenPresentation(state: FlatState): SlideContent | null {
  const deck = parseJson<Omit<PresentationData, 'slides'>>(state.get('deck'));
  const order = parseJson<string[]>(state.get('order'));
  if (!deck || !order) return null;
  const bases = new Map<string, SlideBase>();
  const elements = new Map<string, Map<string, SlideElement>>();
  const comments = new Map<string, Map<string, SharedComment>>();
  const replies = new Map<string, Map<string, CommentReply>>();
  state.forEach((value, key) => {
    if (key.startsWith('s:')) {
      const base = parseJson<SlideBase>(value);
      if (base) bases.set(key.slice(2), base);
    } else if (key.startsWith('e:')) {
      const split = key.indexOf(':', 2);
      const element = parseJson<SlideElement>(value);
      if (split < 0 || !element) return;
      const slideId = key.slice(2, split);
      pick(elements, slideId).set(key.slice(split + 1), element);
    } else if (key.startsWith('c:')) {
      const shared = parseJson<SharedComment>(value);
      if (shared) pick(comments, shared.slideId).set(shared.comment.id, shared);
    } else if (key.startsWith('r:')) {
      const shared = parseJson<SharedReply>(value);
      if (shared) pick(replies, `${shared.slideId}\n${shared.commentId}`).set(shared.reply.id, shared.reply);
    }
  });
  const slideIds = order.filter((id) => bases.has(id));
  for (const id of bases.keys()) if (!slideIds.includes(id)) slideIds.push(id);
  const slides = slideIds.map((id) => {
    const { elementOrder, commentOrder, comments: embedded, ...base } = bases.get(id)!;
    const threads = inOrder(commentOrder, comments.get(id) ?? new Map<string, SharedComment>()).map(({ comment, replyOrder }) => {
      const answers = inOrder(replyOrder, replies.get(`${id}\n${comment.id}`) ?? new Map<string, CommentReply>());
      return { ...comment, ...(replyOrder || answers.length ? { replies: answers } : {}) };
    });
    const known = new Set(threads.map((thread) => thread.id));
    const shown = threads.length || commentOrder || embedded ? [...threads, ...(embedded ?? []).filter((comment) => !known.has(comment.id))] : undefined;
    return { ...base, elements: inOrder(elementOrder, elements.get(id) ?? new Map<string, SlideElement>()), ...(shown ? { comments: shown } : {}) } as SlideData;
  });
  if (!slides.length) return null;
  return { kind: 'slide', presentation: { ...deck, slides }, comments: parseJson(state.get('comments')) ?? [] };
}
