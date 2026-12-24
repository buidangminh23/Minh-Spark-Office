import { PDFDict, PDFName, PDFNumber, PDFRef, type PDFDocument, type PDFObject, type PDFObjectCopier } from 'pdf-lib';

type OutlineItem = { source: PDFDict; destination: 'Dest' | 'A' | null; open: boolean; children: OutlineItem[] };

const name = PDFName.of;

function keptItems(parent: PDFDict, isKept: (destination: PDFObject) => boolean, seen: Set<PDFDict>): OutlineItem[] {
  const items: OutlineItem[] = [];
  let node = parent.lookupMaybe(name('First'), PDFDict);
  while (node && !seen.has(node)) {
    seen.add(node);
    const children = keptItems(node, isKept, seen);
    const key = (['Dest', 'A'] as const).find((entry) => node!.has(name(entry)));
    const destination = key && isKept(node.get(name(key))!) ? key : null;
    const count = node.lookup(name('Count'));
    if (destination || children.length) items.push({ source: node, destination, open: count instanceof PDFNumber && count.asNumber() > 0, children });
    node = node.lookupMaybe(name('Next'), PDFDict);
  }
  return items;
}

function writeItems(target: PDFDocument, copier: PDFObjectCopier, parent: PDFDict, parentRef: PDFRef, items: OutlineItem[], previous?: PDFRef): number {
  const refs = items.map(() => target.context.nextRef());
  let visible = items.length;
  items.forEach((item, index) => {
    const node = target.context.obj({ Parent: parentRef }) as PDFDict;
    for (const key of ['Title', 'C', 'F', ...(item.destination ? [item.destination] : [])]) {
      const value = item.source.get(name(key));
      if (value) node.set(name(key), copier.copy(value));
    }
    const before = index > 0 ? refs[index - 1] : previous;
    if (before) node.set(name('Prev'), before);
    if (index < refs.length - 1) node.set(name('Next'), refs[index + 1]);
    if (item.children.length) {
      const nested = writeItems(target, copier, node, refs[index], item.children);
      node.set(name('Count'), PDFNumber.of(item.open ? nested : -nested));
      if (item.open) visible += nested;
    }
    target.context.assign(refs[index], node);
  });
  if (previous) target.context.lookup(previous, PDFDict).set(name('Next'), refs[0]);
  else parent.set(name('First'), refs[0]);
  parent.set(name('Last'), refs[refs.length - 1]);
  return visible;
}

export function copyOutline(source: PDFDocument, target: PDFDocument, copier: PDFObjectCopier, isKept: (destination: PDFObject) => boolean) {
  const outline = source.catalog.lookup(name('Outlines'));
  if (!(outline instanceof PDFDict)) return;
  const items = keptItems(outline, isKept, new Set([outline]));
  if (!items.length) return;
  const existingRef = target.catalog.get(name('Outlines'));
  const existing = target.catalog.lookup(name('Outlines'));
  const last = existing instanceof PDFDict ? existing.get(name('Last')) : undefined;
  if (existingRef instanceof PDFRef && existing instanceof PDFDict && last instanceof PDFRef && target.context.lookup(last) instanceof PDFDict) {
    const count = existing.lookup(name('Count'));
    const shown = count instanceof PDFNumber ? Math.abs(count.asNumber()) : 0;
    existing.set(name('Count'), PDFNumber.of(shown + writeItems(target, copier, existing, existingRef, items, last)));
    return;
  }
  const root = target.context.obj({ Type: 'Outlines' }) as PDFDict;
  const rootRef = target.context.register(root);
  root.set(name('Count'), PDFNumber.of(writeItems(target, copier, root, rootRef, items)));
  target.catalog.set(name('Outlines'), rootRef);
}
