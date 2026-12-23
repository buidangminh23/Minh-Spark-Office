import type { Transaction } from '@tiptap/pm/state';

export const PRESERVED_MARKS = ['link', 'comment', 'insertion', 'deletion', 'formatChange'];

export function clearFormattingMarks(tr: Transaction, preserved: readonly string[] = PRESERVED_MARKS): Transaction {
  const { empty, $from, ranges } = tr.selection;
  const marks = tr.doc.type.schema.marks;
  if (empty) {
    tr.setStoredMarks((tr.storedMarks ?? $from.marks()).filter((mark) => preserved.includes(mark.type.name)));
    return tr;
  }
  for (const range of ranges) for (const name of Object.keys(marks)) if (!preserved.includes(name)) tr.removeMark(range.$from.pos, range.$to.pos, marks[name]);
  return tr;
}

export const clearFormattingCommand = () => ({ tr }: { tr: Transaction }) => {
  clearFormattingMarks(tr);
  return true;
};
