import * as Y from 'yjs';
import { prosemirrorToYXmlFragment } from '@tiptap/y-tiptap';
import type { Node as PMNode } from '@tiptap/pm/model';
import type { CommentItem, FileContent, PageSettings } from '../storage';
import { writeFlat } from './flatSync';
import type { LiveDocument } from './liveDoc';
import { flattenWorkbook, SHEET_MAP } from './sheetSync';
import { flattenPresentation, SLIDE_MAP, writeSlides } from './slideSync';

type SeedTarget = Pick<LiveDocument, 'ydoc'>;

const SEED_ORIGIN = 'live-seed';
const DRAFT_CLIENT = 1;

function contentClient(update: Uint8Array) {
  let hash = 0x811c9dc5;
  for (const byte of update) hash = Math.imul(hash ^ byte, 0x01000193);
  return hash >>> 0;
}

export function applySeed(ydoc: Y.Doc, write: (draft: Y.Doc) => void) {
  const build = (clientID: number) => {
    const draft = new Y.Doc();
    draft.clientID = clientID;
    draft.transact(() => write(draft));
    const update = Y.encodeStateAsUpdate(draft);
    draft.destroy();
    return update;
  };
  Y.applyUpdate(ydoc, build(contentClient(build(DRAFT_CLIENT))), SEED_ORIGIN);
}

export function seedDocument(ydoc: Y.Doc, node: PMNode, page: PageSettings, comments: CommentItem[]) {
  if (ydoc.getXmlFragment('default').length) return false;
  applySeed(ydoc, (draft) => {
    prosemirrorToYXmlFragment(node, draft.getXmlFragment('default'));
    draft.getMap('docMeta').set('page', page);
    draft.getMap('docMeta').set('comments', comments);
  });
  return true;
}

export function hasLiveContent(live: SeedTarget, kind: FileContent['kind']) {
  if (kind === 'sheet') return live.ydoc.getMap(SHEET_MAP).size > 0;
  if (kind === 'slide') return live.ydoc.getMap(SLIDE_MAP).size > 0;
  return live.ydoc.getXmlFragment('default').length > 0 || live.ydoc.getMap('docMeta').size > 0;
}

export function seedStructured(live: SeedTarget, content: FileContent) {
  if (content.kind === 'sheet') {
    const { kind: _kind, workbook, ...extras } = content;
    applySeed(live.ydoc, (draft) => { writeFlat(draft.getMap(SHEET_MAP), flattenWorkbook(workbook, extras)); });
    return true;
  }
  if (content.kind === 'slide') {
    applySeed(live.ydoc, (draft) => { writeSlides(draft, new Map(), flattenPresentation(content)); });
    return true;
  }
  return false;
}

export function seedLate(live: Pick<LiveDocument, 'ydoc' | 'save'>, content: FileContent) {
  if (hasLiveContent(live, content.kind)) return false;
  if (seedStructured(live, content)) void live.save(true);
  return true;
}
