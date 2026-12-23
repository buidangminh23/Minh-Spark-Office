import type { FileContent } from '../storage';
import { writeFlat } from './flatSync';
import type { LiveDocument } from './liveDoc';
import { flattenWorkbook, SHEET_MAP } from './sheetSync';
import { flattenPresentation, SLIDE_MAP, writeSlides } from './slideSync';

type SeedTarget = Pick<LiveDocument, 'ydoc'>;

export function hasLiveContent(live: SeedTarget, kind: FileContent['kind']) {
  if (kind === 'sheet') return live.ydoc.getMap(SHEET_MAP).size > 0;
  if (kind === 'slide') return live.ydoc.getMap(SLIDE_MAP).size > 0;
  return live.ydoc.getXmlFragment('default').length > 0 || live.ydoc.getMap('docMeta').size > 0;
}

export function seedStructured(live: SeedTarget, content: FileContent) {
  if (content.kind === 'sheet') {
    const { kind: _kind, workbook, ...extras } = content;
    writeFlat(live.ydoc.getMap(SHEET_MAP), flattenWorkbook(workbook, extras));
    return true;
  }
  if (content.kind === 'slide') {
    writeSlides(live.ydoc, new Map(), flattenPresentation(content));
    return true;
  }
  return false;
}

export function seedLate(live: Pick<LiveDocument, 'ydoc' | 'save'>, content: FileContent) {
  if (hasLiveContent(live, content.kind)) return false;
  if (seedStructured(live, content)) void live.save(true);
  return true;
}
