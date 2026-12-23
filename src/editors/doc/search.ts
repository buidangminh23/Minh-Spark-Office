import { Extension } from '@tiptap/core';
import type { Node as PMNode } from '@tiptap/pm/model';
import { Plugin, PluginKey, TextSelection, type Transaction } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

export type SearchOptions = { matchCase: boolean; wholeWord: boolean; regex: boolean };
export type SearchRange = { from: number; to: number; groups?: (string | undefined)[]; named?: Record<string, string | undefined> };
export type SearchState = { term: string; options: SearchOptions; results: SearchRange[]; index: number; error: string | null };

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    search: {
      setSearch: (term: string, options?: Partial<SearchOptions>) => ReturnType;
      clearSearch: () => ReturnType;
      gotoMatch: (direction: 1 | -1) => ReturnType;
      replaceMatch: (replacement: string) => ReturnType;
      replaceAllMatches: (replacement: string) => ReturnType;
    };
  }
}

export const searchKey = new PluginKey<SearchState>('docSearch');
const OBJECT_CHAR = '￼';
const EMPTY: SearchState = { term: '', options: { matchCase: false, wholeWord: false, regex: false }, results: [], index: -1, error: null };

const buildPattern = (term: string, options: SearchOptions) => {
  const source = options.regex ? term : term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const wrapped = options.wholeWord ? `(?<![\\p{L}\\p{N}_])(?:${source})(?![\\p{L}\\p{N}_])` : source;
  return new RegExp(wrapped, `gu${options.matchCase ? '' : 'i'}`);
};

const composed = (text: string, offsets: number[]) => {
  if (text === text.normalize('NFC')) return { text, starts: offsets, ends: offsets.map((offset) => offset + 1) };
  const starts: number[] = [];
  const ends: number[] = [];
  let out = '';
  for (const { 0: cluster, index } of text.matchAll(/.\p{M}*/gsu)) {
    const next = cluster.normalize('NFC');
    for (let i = 0; i < next.length; i++) {
      starts.push(offsets[index]);
      ends.push(offsets[index + cluster.length - 1] + 1);
    }
    out += next;
  }
  return { text: out, starts, ends };
};

export const expandReplacement = (replacement: string, range: SearchRange) => {
  const { groups, named } = range;
  if (!groups) return replacement;
  return replacement.replace(/\$(?:(\$)|(&)|(\d{1,2})|<([^>]+)>)/g, (raw, dollar?: string, whole?: string, digits?: string, name?: string) => {
    if (dollar) return '$';
    if (whole) return groups[0] ?? '';
    if (name) return named && name in named ? named[name] ?? '' : raw;
    const value = Number(digits);
    if (value > 0 && value < groups.length) return groups[value] ?? '';
    const first = Number(digits![0]);
    return digits!.length === 2 && first > 0 && first < groups.length ? `${groups[first] ?? ''}${digits![1]}` : raw;
  }).replaceAll(OBJECT_CHAR, '');
};

export function findMatches(doc: PMNode, term: string, options: SearchOptions): { results: SearchRange[]; error: string | null } {
  if (!term) return { results: [], error: null };
  let pattern: RegExp;
  try {
    pattern = buildPattern(term.normalize('NFC'), options);
  } catch (error) {
    return { results: [], error: (error as Error).message };
  }
  const results: SearchRange[] = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    let text = '';
    const offsets: number[] = [];
    node.forEach((child, childOffset) => {
      if (child.marks.some((mark) => mark.type.name === 'deletion')) return;
      const start = pos + 1 + childOffset;
      const chunk = child.isText ? child.text ?? '' : OBJECT_CHAR;
      for (let i = 0; i < chunk.length; i++) offsets.push(start + i);
      text += chunk;
    });
    const plain = composed(text, offsets);
    for (const match of plain.text.matchAll(pattern)) {
      if (!match[0].length) continue;
      const start = match.index ?? 0;
      results.push({ from: plain.starts[start], to: plain.ends[start + match[0].length - 1], ...(options.regex ? { groups: [...match], named: match.groups } : {}) });
    }
    return false;
  });
  return { results, error: null };
}

const decorate = (doc: PMNode, state: SearchState) => DecorationSet.create(doc, state.results.map((range, i) => Decoration.inline(range.from, range.to, { class: i === state.index ? 'search-hit current' : 'search-hit' })));

const nearestIndex = (results: SearchRange[], position: number) => {
  const index = results.findIndex((range) => range.from >= position);
  return index >= 0 ? index : results.length ? 0 : -1;
};

export function replaceCurrent(tr: Transaction, current: SearchState, template: string) {
  const range = current.results[current.index];
  if (!range) return -1;
  const replacement = expandReplacement(template, range);
  tr.insertText(replacement, range.from, range.to);
  const next = findMatches(tr.doc, current.term, current.options).results;
  const index = nearestIndex(next, range.from + replacement.length);
  tr.setMeta(searchKey, { index });
  if (index >= 0) tr.setSelection(TextSelection.create(tr.doc, next[index].from, next[index].to)).scrollIntoView();
  return index;
}

export const SearchAndReplace = Extension.create({
  name: 'search',
  addProseMirrorPlugins() {
    return [new Plugin<SearchState>({
      key: searchKey,
      state: {
        init: () => EMPTY,
        apply(tr, previous, _old, newState) {
          const meta = tr.getMeta(searchKey) as Partial<SearchState> | undefined;
          if (!meta && !tr.docChanged) return previous;
          const next = { ...previous, ...meta };
          if (!next.term) return { ...EMPTY, options: next.options };
          const { results, error } = findMatches(newState.doc, next.term, next.options);
          const index = meta?.index !== undefined ? meta.index : Math.min(Math.max(next.index, 0), results.length - 1);
          return { ...next, results, error, index: results.length ? index : -1 };
        },
      },
      props: {
        decorations(state) {
          const current = searchKey.getState(state);
          return current?.results.length ? decorate(state.doc, current) : null;
        },
      },
    })];
  },
  addCommands() {
    return {
      setSearch: (term, options) => ({ state, tr, dispatch }) => {
        const previous = searchKey.getState(state) ?? EMPTY;
        const merged = { ...previous.options, ...options };
        const { results } = findMatches(state.doc, term, merged);
        if (dispatch) dispatch(tr.setMeta(searchKey, { term, options: merged, index: nearestIndex(results, state.selection.from) }));
        return true;
      },
      clearSearch: () => ({ tr, dispatch }) => {
        if (dispatch) dispatch(tr.setMeta(searchKey, { term: '', index: -1 }));
        return true;
      },
      gotoMatch: (direction) => ({ state, tr, dispatch, view }) => {
        const current = searchKey.getState(state);
        if (!current?.results.length) return false;
        const index = (current.index + direction + current.results.length) % current.results.length;
        const range = current.results[index];
        if (dispatch) {
          dispatch(tr.setMeta(searchKey, { index }).setSelection(TextSelection.create(tr.doc, range.from, range.to)).scrollIntoView());
          requestAnimationFrame(() => view.dom.querySelector('.search-hit.current')?.scrollIntoView({ block: 'center' }));
        }
        return true;
      },
      replaceMatch: (replacement) => ({ state, tr, dispatch }) => {
        const current = searchKey.getState(state);
        const range = current?.results[current.index];
        if (!current || !range) return false;
        if (dispatch) {
          replaceCurrent(tr, current, replacement);
          dispatch(tr);
        }
        return true;
      },
      replaceAllMatches: (replacement) => ({ state, tr, dispatch }) => {
        const current = searchKey.getState(state);
        if (!current?.results.length) return false;
        if (dispatch) {
          [...current.results].reverse().forEach((range) => tr.insertText(expandReplacement(replacement, range), range.from, range.to));
          dispatch(tr.setMeta(searchKey, { index: 0 }));
        }
        return true;
      },
    };
  },
});
