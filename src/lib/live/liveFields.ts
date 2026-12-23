import type { CommentItem } from '../storage';
import { parseJson, type FlatState } from './flatSync';

type Reply = NonNullable<CommentItem['replies']>[number];
export type LiveFieldValues = Record<string, unknown> & { comments?: CommentItem[] };

const FIELD = 'f:';
const COMMENT = 'fc:';
const REPLY = 'fr:';

export const isFieldKey = (key: string) => key.startsWith(FIELD) || key.startsWith(COMMENT) || key.startsWith(REPLY);

export function flattenFields(values: LiveFieldValues): FlatState {
  const state: FlatState = new Map();
  for (const [name, value] of Object.entries(values)) {
    if (value === undefined) continue;
    state.set(`${FIELD}${name}`, name === 'comments' ? 'true' : JSON.stringify(value));
  }
  for (const { replies, ...comment } of values.comments ?? []) {
    state.set(`${COMMENT}${comment.id}`, JSON.stringify(comment));
    for (const reply of replies ?? []) state.set(`${REPLY}${comment.id}:${reply.id}`, JSON.stringify({ commentId: comment.id, reply }));
  }
  return state;
}

export function unflattenFields(state: FlatState): LiveFieldValues {
  const values: LiveFieldValues = {};
  const comments = new Map<string, CommentItem>();
  const replies = new Map<string, Reply[]>();
  state.forEach((value, key) => {
    if (key.startsWith(COMMENT)) {
      const comment = parseJson<CommentItem>(value);
      if (comment) comments.set(comment.id, comment);
    } else if (key.startsWith(REPLY)) {
      const shared = parseJson<{ commentId: string; reply: Reply }>(value);
      if (shared) replies.set(shared.commentId, [...(replies.get(shared.commentId) ?? []), shared.reply]);
    } else if (key.startsWith(FIELD) && key !== `${FIELD}comments`) values[key.slice(FIELD.length)] = parseJson(value);
  });
  if (state.has(`${FIELD}comments`)) {
    values.comments = [...comments.values()]
      .map((comment) => {
        const answers = replies.get(comment.id);
        return answers ? { ...comment, replies: answers.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id)) } : comment;
      })
      .sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id));
  }
  return values;
}

export function fieldState(state: FlatState): FlatState {
  return new Map([...state].filter(([key]) => isFieldKey(key)));
}
