import type { JSONContent } from '@tiptap/react';

const DELETED_MARK = 'deletion';
const EMPTIED = new Set(['listItem', 'taskItem', 'tableRow', 'bulletList', 'orderedList', 'taskList', 'table', 'blockquote']);

const deletionOf = (node: JSONContent) => (node.marks ?? []).find((mark) => mark.type === DELETED_MARK);

export const isDeletedText = (node: JSONContent) => Boolean(node.content?.length && node.content.every(deletionOf));

const breakDeleted = (node: JSONContent) => {
  if (node.attrs?.deletedBreak) return true;
  const scope = String((node.content?.length ? deletionOf(node.content[node.content.length - 1]) : undefined)?.attrs?.scope ?? '');
  return /a/i.test(scope) || scope.startsWith('block:');
};

const hasDeletion = (node: JSONContent): boolean => Boolean(deletionOf(node)) || Boolean(node.attrs?.deletedBreak) || (node.content ?? []).some(hasDeletion);

function accepted(node: JSONContent): JSONContent | null {
  if (deletionOf(node)) return null;
  if (!node.content?.length || !hasDeletion(node)) return node;
  const content = node.content.map(accepted).filter((child): child is JSONContent => child !== null);
  if (node.type === 'tableRow') return node.content.every((cell) => (cell.content ?? []).every(isDeletedText)) ? null : { ...node, content };
  if (node.type === 'tableCell' || node.type === 'tableHeader') return { ...node, content: content.length ? content : [{ type: 'paragraph' }] };
  if (!content.length && (EMPTIED.has(node.type ?? '') || breakDeleted(node))) return null;
  return { ...node, content };
}

export const withoutDeletedText = (json: JSONContent): JSONContent => accepted(json) ?? { type: json.type === 'text' ? 'text' : 'doc', ...(json.type === 'text' ? { text: '' } : { content: [] }) };
