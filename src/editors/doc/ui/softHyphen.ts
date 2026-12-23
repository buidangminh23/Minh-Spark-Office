import type { Transaction } from '@tiptap/pm/state';

export const SOFT_HYPHEN = '\u00AD';

export function removeSoftHyphens(tr: Transaction): Transaction {
  const hits: number[] = [];
  tr.doc.descendants((node, pos) => {
    if (!node.isText || !node.text) return;
    for (let i = 0; i < node.text.length; i++) if (node.text[i] === SOFT_HYPHEN) hits.push(pos + i);
  });
  for (let i = hits.length - 1; i >= 0; i--) tr.delete(hits[i], hits[i] + 1);
  return tr;
}
