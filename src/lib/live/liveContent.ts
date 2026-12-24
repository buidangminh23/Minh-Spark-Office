import type * as Y from 'yjs';
import { yXmlFragmentToProsemirrorJSON } from '@tiptap/y-tiptap';
import type { CommentItem, FileContent, PageSettings } from '../storage';
import { readFlat } from './flatSync';
import { fieldState, unflattenFields } from './liveFields';
import { SHEET_FIELD_MAP, SHEET_MAP, unflattenWorkbook } from './sheetSync';
import { readSlides, unflattenPresentation } from './slideSync';

export function contentFromLive(ydoc: Y.Doc, base: FileContent): FileContent | null {
  if (base.kind === 'sheet') return unflattenWorkbook(new Map([SHEET_MAP, SHEET_FIELD_MAP].flatMap((name) => [...readFlat(ydoc.getMap(name))])));
  if (base.kind === 'slide') return unflattenPresentation(readSlides(ydoc));
  if (base.kind !== 'doc') return null;
  const fragment = ydoc.getXmlFragment('default');
  if (!fragment.length) return null;
  const meta = ydoc.getMap('docMeta');
  const comments = unflattenFields(fieldState(readFlat(meta))).comments ?? meta.get('comments');
  return {
    kind: 'doc',
    json: yXmlFragmentToProsemirrorJSON(fragment),
    page: { ...base.page, ...(meta.get('page') as PageSettings | undefined) },
    ...(Array.isArray(comments) ? { comments: comments as CommentItem[] } : {}),
  };
}
