import type { Transaction } from '@tiptap/pm/state';

export type FixableIssue = { from: number; to: number; text: string; suggestion: string | null };

export function applyProofFixes(tr: Transaction, issues: FixableIssue[]): number {
  const fixable = issues.filter((issue) => issue.suggestion !== null).sort((a, b) => b.from - a.from);
  let last = Infinity;
  let applied = 0;
  for (const issue of fixable) {
    if (issue.to > last || issue.to > tr.doc.content.size) continue;
    if (tr.doc.textBetween(issue.from, issue.to) !== issue.text) continue;
    tr.insertText(issue.suggestion as string, issue.from, issue.to);
    last = issue.from;
    applied++;
  }
  return applied;
}

export function knownIds<T extends string>(ids: readonly string[], known: readonly T[]): T[] {
  const allowed = new Set<string>(known);
  return ids.filter((id): id is T => allowed.has(id));
}
