import { PDFArray, PDFDict, PDFHexString, PDFName, PDFNumber, PDFPageLeaf, PDFRawStream, PDFRef, PDFStream, PDFString, decodePDFRawStream, type PDFContext, type PDFDocument, type PDFObject, type PDFObjectCopier } from 'pdf-lib';
import { latin1 } from '../../lib/mediaConversionPdfActualText';

export class PdfToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PdfToolError';
  }
}

type Entry = { key: PDFObject; value: PDFObject };
export type Destinations = { names: Map<string, Entry>; strings: Map<string, Entry> };
type PageLabel = { style?: PDFObject; prefix?: PDFObject; number: number };

const name = PDFName.of;
const isText = (value: unknown): value is PDFString | PDFHexString => value instanceof PDFString || value instanceof PDFHexString;
const keyText = (value: unknown) => isText(value) || value instanceof PDFName ? latin1(value.asBytes()) : undefined;
const dictOf = (parent: PDFDict | undefined, key: string) => { const value = parent?.lookup(name(key)); return value instanceof PDFDict ? value : undefined; };
const arrayOf = (parent: PDFDict | undefined, key: string) => { const value = parent?.lookup(name(key)); return value instanceof PDFArray ? value.asArray() : []; };
const numberOf = (parent: PDFDict | undefined, key: string) => { const value = parent?.lookup(name(key)); return value instanceof PDFNumber ? value.asNumber() : undefined; };
const isNamed = (value: unknown, expected: string) => value === name(expected);

export function reversibleEdits() {
  const steps: (() => void)[] = [];
  const write = (dict: PDFDict, key: string, value: PDFObject | undefined) => { if (value) dict.set(name(key), value); else dict.delete(name(key)); };
  return {
    set(dict: PDFDict, key: string, value: PDFObject | undefined) {
      const original = dict.get(name(key));
      steps.push(() => write(dict, key, original));
      write(dict, key, value);
    },
    undo() { while (steps.length) steps.pop()!(); },
  };
}
export type Edits = ReturnType<typeof reversibleEdits>;

function forEachDict(context: PDFContext, visit: (dict: PDFDict) => void, after = 0, until = Infinity) {
  for (const [ref, root] of context.enumerateIndirectObjects()) {
    if (ref.objectNumber <= after || ref.objectNumber > until) continue;
    const pending: PDFObject[] = [root];
    while (pending.length) {
      const object = pending.pop()!;
      const dict = object instanceof PDFStream ? object.dict : object;
      if (dict instanceof PDFDict) { visit(dict); pending.push(...dict.values()); }
      else if (dict instanceof PDFArray) pending.push(...dict.asArray());
    }
  }
}

function treeEntries(root: PDFObject | undefined, leaf: 'Names' | 'Nums'): Entry[] {
  const entries: Entry[] = [];
  const seen = new Set<PDFObject>();
  const read = (node: PDFObject | undefined) => {
    if (!(node instanceof PDFDict) || seen.has(node)) return;
    seen.add(node);
    const values = arrayOf(node, leaf);
    for (let i = 0; i + 1 < values.length; i += 2) {
      const key = node.context.lookup(values[i]);
      if (key) entries.push({ key, value: values[i + 1] });
    }
    for (const kid of arrayOf(node, 'Kids')) read(node.context.lookup(kid));
  };
  read(root);
  return entries;
}

export function readDestinations(doc: PDFDocument): Destinations {
  const names = (dictOf(doc.catalog, 'Dests')?.entries() ?? []).map(([key, value]): [string, Entry] => [keyText(key)!, { key, value }]);
  const strings = treeEntries(dictOf(doc.catalog, 'Names')?.lookup(name('Dests')), 'Names').flatMap((entry): [string, Entry][] => {
    const text = keyText(entry.key);
    return text === undefined ? [] : [[text, entry]];
  });
  return { names: new Map(names), strings: new Map(strings) };
}

function findDestination({ names, strings }: Destinations, reference: PDFObject): PDFObject | undefined {
  const text = keyText(reference);
  if (text === undefined) return undefined;
  return (reference instanceof PDFName ? names.get(text) ?? strings.get(text) : strings.get(text) ?? names.get(text))?.value;
}

function destinationArray(context: PDFContext, value: PDFObject | undefined): PDFArray | undefined {
  const found = context.lookup(value);
  const array = found instanceof PDFDict ? found.lookup(name('D')) : found;
  return array instanceof PDFArray ? array : undefined;
}

function destinationSlot(dict: PDFDict): 'Dest' | 'D' | null {
  if (dict.has(name('Dest'))) return 'Dest';
  return isNamed(dict.lookup(name('S')), 'GoTo') && dict.has(name('D')) ? 'D' : null;
}

export function resolveDestinationPages(doc: PDFDocument, destinations: Destinations) {
  const pages = doc.getPages();
  const point = (value: PDFObject | undefined) => {
    const array = destinationArray(doc.context, value);
    const page = array?.size() ? array.lookup(0) : undefined;
    if (page instanceof PDFNumber && pages[page.asNumber()]) array!.set(0, pages[page.asNumber()].ref);
  };
  forEachDict(doc.context, (dict) => { const slot = destinationSlot(dict); if (slot) point(dict.get(name(slot))); });
  for (const { value } of [...destinations.names.values(), ...destinations.strings.values()]) point(value);
  point(doc.catalog.get(name('OpenAction')));
}

export function dropStructureDestinations(doc: PDFDocument) {
  forEachDict(doc.context, (dict) => { if (dict.has(name('SD')) && dict.has(name('D'))) dict.delete(name('SD')); });
}

export function pointsToDroppedPage(doc: PDFDocument, root: PDFObject, kept: Set<PDFRef>, destinations: Destinations) {
  const seen = new Set<PDFObject | PDFRef>();
  const pending: PDFObject[] = [root];
  while (pending.length) {
    const current = pending.pop()!;
    if (seen.has(current)) continue;
    seen.add(current);
    const object = current instanceof PDFRef ? doc.context.lookup(current) : current;
    if (current instanceof PDFRef && object instanceof PDFPageLeaf) {
      if (!kept.has(current)) return true;
      continue;
    }
    if (object instanceof PDFArray) pending.push(...object.asArray());
    else if (object instanceof PDFDict) {
      if (isNamed(object.get(name('Type')), 'Pages')) return true;
      const slot = destinationSlot(object);
      const target = slot && findDestination(destinations, object.lookup(name(slot))!);
      if (target) pending.push(target);
      for (const [key, value] of object.entries()) if (!isNamed(key, 'Parent')) pending.push(value);
    }
  }
  return false;
}

const isWidget = (dict: unknown): dict is PDFDict => dict instanceof PDFDict && isNamed(dict.lookup(name('Subtype')), 'Widget');

export function hideDroppedLinks(doc: PDFDocument, pageIndexes: number[], isKept: (object: PDFObject) => boolean, edits: Edits) {
  for (const index of new Set(pageIndexes)) {
    const { node } = doc.getPage(index);
    const entries = node.Annots()?.asArray() ?? [];
    const valid = entries.filter((entry) => {
      const annotation = doc.context.lookup(entry);
      if (!isWidget(annotation)) return isKept(entry);
      for (const key of ['A', 'AA']) {
        const action = annotation.get(name(key));
        if (action && !isKept(action)) edits.set(annotation, key, undefined);
      }
      return true;
    });
    if (valid.length !== entries.length) edits.set(node, 'Annots', doc.context.obj(valid));
  }
}

export function pruneForm(doc: PDFDocument, pageIndexes: number[], edits: Edits) {
  const { context } = doc;
  const chosen = new Set(pageIndexes);
  const owned = new Set<PDFDict>();
  const kept = new Set<PDFDict>();
  doc.getPages().forEach((page, index) => {
    for (const entry of page.node.Annots()?.asArray() ?? []) {
      const annotation = context.lookup(entry);
      if (!isWidget(annotation)) continue;
      owned.add(annotation);
      if (chosen.has(index)) kept.add(annotation);
    }
  });
  const states = new Map<PDFDict, boolean>();
  const survives = (entry: PDFObject): boolean => {
    const field = context.lookup(entry);
    if (!(field instanceof PDFDict)) return false;
    const known = states.get(field);
    if (known !== undefined) return known;
    states.set(field, true);
    const kids = arrayOf(field, 'Kids');
    let alive = kept.has(field);
    if (kids.length) {
      const remaining = kids.filter(survives);
      if (remaining.length !== kids.length) edits.set(field, 'Kids', context.obj(remaining));
      alive = remaining.length > 0;
    } else if (!owned.has(field)) {
      if (field.has(name('P'))) edits.set(field, 'P', undefined);
      alive = true;
    }
    states.set(field, alive);
    return alive;
  };
  const form = dictOf(doc.catalog, 'AcroForm');
  if (form) {
    edits.set(form, 'Fields', context.obj(arrayOf(form, 'Fields').filter(survives)));
    if (form.has(name('CO'))) edits.set(form, 'CO', context.obj(arrayOf(form, 'CO').filter(survives)));
  }
  for (const widget of kept) {
    let top = widget;
    const climbed = new Set([top]);
    for (let parent = dictOf(top, 'Parent'); parent && !climbed.has(parent); parent = dictOf(top, 'Parent')) climbed.add(top = parent);
    survives(top);
  }
}

export const hasFormFields = (doc: PDFDocument) => arrayOf(dictOf(doc.catalog, 'AcroForm'), 'Fields').length > 0;

export function unsupportedStructure(doc: PDFDocument): string | null {
  const form = dictOf(doc.catalog, 'AcroForm');
  if (form?.has(name('XFA'))) return 'AcroForm/XFA';
  for (const [key, value] of dictOf(doc.catalog, 'Names')?.entries() ?? []) {
    if (!isNamed(key, 'Dests') && treeEntries(doc.context.lookup(value), 'Names').length) return `Names/${key.decodeText()}`;
  }
  const seen = new Set<PDFDict>();
  for (let action = dictOf(doc.catalog, 'OpenAction'); action && !seen.has(action); action = dictOf(action, 'Next')) {
    seen.add(action);
    if (isNamed(action.lookup(name('S')), 'JavaScript')) return 'OpenAction/JavaScript';
  }
  return null;
}

export function isSigned(doc: PDFDocument) {
  let signed = false;
  if (doc.catalog.has(name('AcroForm'))) forEachDict(doc.context, (dict) => { signed ||= isNamed(dict.lookup(name('FT')), 'Sig') && !!dictOf(dict, 'V'); });
  return signed;
}

function writeDestinations(target: PDFDocument, copier: PDFObjectCopier, chosen: Destinations) {
  if (chosen.names.size) {
    const dests = dictOf(target.catalog, 'Dests') ?? target.context.obj({}) as PDFDict;
    for (const { key, value } of chosen.names.values()) dests.set(key as PDFName, copier.copy(value));
    if (!target.catalog.has(name('Dests'))) target.catalog.set(name('Dests'), dests);
  }
  if (chosen.strings.size) {
    const names = dictOf(target.catalog, 'Names') ?? target.context.obj({}) as PDFDict;
    const entries = [...treeEntries(names.lookup(name('Dests')), 'Names'), ...[...chosen.strings.values()].map(({ key, value }) => ({ key, value: copier.copy(value) }))];
    const sorted = entries.map((entry) => ({ ...entry, text: keyText(entry.key) ?? '' })).sort((a, b) => a.text < b.text ? -1 : a.text > b.text ? 1 : 0);
    names.set(name('Dests'), target.context.register(target.context.obj({ Names: sorted.flatMap(({ key, value }) => [key, value]) })));
    if (!target.catalog.has(name('Names'))) target.catalog.set(name('Names'), names);
  }
}

export function copyDestinations(source: PDFDocument, target: PDFDocument, copier: PDFObjectCopier, { names, strings }: Destinations, isKept: (destination: PDFObject) => boolean) {
  const chosen = (entries: Map<string, Entry>) => new Map([...entries].flatMap(([text, { key, value }]): [string, Entry][] => {
    const array = destinationArray(source.context, value);
    return array && isKept(array) ? [[text, { key, value: array }]] : [];
  }));
  writeDestinations(target, copier, { names: chosen(names), strings: chosen(strings) });
}

export function separateDestinations(source: PDFDocument, target: PDFDocument, destinations: Destinations) {
  const existing = readDestinations(target);
  const taken = new Set([...existing.names.keys(), ...existing.strings.keys()]);
  forEachDict(target.context, (dict) => {
    const slot = destinationSlot(dict);
    const text = slot && keyText(dict.lookup(name(slot)));
    if (text) taken.add(text);
  });
  forEachDict(source.context, (dict) => {
    const slot = destinationSlot(dict);
    const reference = slot && dict.lookup(name(slot));
    const text = keyText(reference);
    if (!slot || !reference || !text || !taken.has(text)) return;
    const explicit = destinationArray(source.context, findDestination(destinations, reference));
    if (explicit) dict.set(name(slot), explicit);
    else if (slot === 'Dest') dict.delete(name(slot));
    else dict.set(name(slot), PDFHexString.fromText(`${text} ${crypto.randomUUID()}`));
  });
  for (const text of taken) { destinations.names.delete(text); destinations.strings.delete(text); }
}

export function readPageLabels(doc: PDFDocument): PageLabel[] {
  const ranges = treeEntries(doc.catalog.lookup(name('PageLabels')), 'Nums').flatMap(({ key, value }) => {
    const label = doc.context.lookup(value);
    return key instanceof PDFNumber && label instanceof PDFDict ? [{ start: key.asNumber(), label }] : [];
  }).sort((a, b) => a.start - b.start);
  return doc.getPageIndices().map((index) => {
    const range = ranges.findLast(({ start }) => start <= index);
    if (!range) return { style: name('D'), number: index + 1 };
    return { style: range.label.lookup(name('S')), prefix: range.label.lookup(name('P')), number: (numberOf(range.label, 'St') ?? 1) + index - range.start };
  });
}

export const hasPageLabels = (doc: PDFDocument) => doc.catalog.has(name('PageLabels'));

export function writePageLabels(doc: PDFDocument, labels: PageLabel[]) {
  const nums = labels.flatMap(({ style, prefix, number }, index) => {
    const before = labels[index - 1];
    const continues = before && String(before.style) === String(style) && String(before.prefix) === String(prefix) && (!style || before.number + 1 === number);
    return continues ? [] : [PDFNumber.of(index), doc.context.obj({ ...(style && { S: style }), ...(prefix && { P: prefix }), ...(style && number !== 1 && { St: number }) })];
  });
  doc.catalog.set(name('PageLabels'), doc.context.obj({ Nums: nums }));
}

export function shiftPageLabels(doc: PDFDocument, insertedAt: number) {
  const entries = treeEntries(doc.catalog.lookup(name('PageLabels')), 'Nums');
  if (!entries.length) return;
  const nums = entries.flatMap(({ key, value }) => key instanceof PDFNumber ? [PDFNumber.of(key.asNumber() + (key.asNumber() && key.asNumber() >= insertedAt ? 1 : 0)), value] : []);
  doc.catalog.set(name('PageLabels'), doc.context.obj({ Nums: nums }));
}

function actionText(context: PDFContext): string {
  const parts: string[] = [];
  const collect = (value: PDFObject | undefined, depth = 0) => {
    const object = context.lookup(value);
    if (isText(object)) parts.push(object.decodeText());
    else if (object instanceof PDFRawStream) parts.push(latin1(decodePDFRawStream(object).decode()));
    else if (object instanceof PDFArray && depth < 3) object.asArray().forEach((entry) => collect(entry, depth + 1));
  };
  forEachDict(context, (dict) => {
    const kind = dict.lookup(name('S'));
    if (isNamed(kind, 'JavaScript')) collect(dict.get(name('JS')));
    else if (['Hide', 'SubmitForm', 'ResetForm'].some((action) => isNamed(kind, action))) { collect(dict.get(name('T'))); collect(dict.get(name('Fields'))); }
  });
  return parts.join('\n');
}

const fieldName = (field: unknown) => { const text = field instanceof PDFDict ? field.lookup(name('T')) : undefined; return isText(text) ? text.decodeText() : ''; };
const uniqueName = (base: string, taken: Set<string>) => { for (let copy = 2; ; copy += 1) if (!taken.has(`${base}_${copy}`)) return `${base}_${copy}`; };

function renameFields(source: PDFDocument, target: PDFDocument, fields: PDFDict[]) {
  const existing = new Set(arrayOf(dictOf(target.catalog, 'AcroForm'), 'Fields').map((entry) => fieldName(target.context.lookup(entry))));
  const taken = new Set([...existing, ...fields.map(fieldName)]);
  const clashing = fields.filter((field) => fieldName(field) && existing.has(fieldName(field)));
  if (!clashing.length) return;
  const scripts = actionText(source.context);
  for (const field of clashing) {
    const original = fieldName(field);
    if (scripts.includes(original)) throw new PdfToolError(`Ô biểu mẫu "${original}" trùng tên với tệp trước và đang được công thức trong biểu mẫu sử dụng nên chưa thể gộp.`);
    const renamed = uniqueName(original, taken);
    taken.add(renamed);
    field.set(name('T'), PDFHexString.fromText(renamed));
  }
}

const isSameFont = (first: PDFDict | undefined, second: PDFDict | undefined) => !!first && !!second
  && ['BaseFont', 'Subtype'].every((key) => first.lookup(name(key)) === second.lookup(name(key))) && ![first, second].some((font) => font.has(name('FontDescriptor')) || font.has(name('DescendantFonts')));

function renameFormFonts(source: PDFDocument, target: PDFDocument) {
  const own = dictOf(dictOf(dictOf(source.catalog, 'AcroForm'), 'DR'), 'Font');
  const existing = dictOf(dictOf(dictOf(target.catalog, 'AcroForm'), 'DR'), 'Font');
  if (!own || !existing) return;
  const renamed = new Map<string, string>();
  const taken = new Set([...own.keys(), ...existing.keys()].map((key) => key.decodeText()));
  for (const [key, value] of own.entries()) {
    const text = key.decodeText();
    if (!existing.has(key) || isSameFont(dictOf(own, text), dictOf(existing, text))) continue;
    renamed.set(text, uniqueName(text, taken));
    taken.add(renamed.get(text)!);
    own.set(name(renamed.get(text)!), value);
    own.delete(key);
  }
  if (!renamed.size) return;
  forEachDict(source.context, (dict) => {
    const appearance = dict.lookup(name('DA'));
    if (isText(appearance)) dict.set(name('DA'), PDFString.of(appearance.decodeText().replace(/\/([^\s/()<>[\]{}%]+)/g, (whole, font: string) => renamed.has(font) ? `/${renamed.get(font)}` : whole)));
  });
}

export function separateForm(source: PDFDocument, target: PDFDocument) {
  const form = dictOf(source.catalog, 'AcroForm');
  if (!form) return;
  const fields = arrayOf(form, 'Fields').map((entry) => source.context.lookup(entry)).filter((field) => field instanceof PDFDict);
  renameFields(source, target, fields);
  for (const key of ['DA', 'Q']) {
    const value = form.get(name(key));
    if (value) for (const field of fields) if (!field.has(name(key))) field.set(name(key), value);
  }
  renameFormFonts(source, target);
}

export function appendForm(source: PDFDocument, target: PDFDocument, copier: PDFObjectCopier) {
  const added = dictOf(source.catalog, 'AcroForm');
  if (!added || !hasFormFields(source)) return;
  if (!dictOf(target.catalog, 'AcroForm')) target.catalog.set(name('AcroForm'), target.context.register(target.context.obj({ Fields: [] })));
  const form = dictOf(target.catalog, 'AcroForm')!;
  for (const key of ['Fields', 'CO']) {
    const entries = arrayOf(added, key);
    if (entries.length) form.set(name(key), target.context.obj([...arrayOf(form, key), ...entries.map((entry) => copier.copy(entry))]));
  }
  for (const key of ['DA', 'Q', 'NeedAppearances']) {
    const value = added.get(name(key));
    if (value && (!form.has(name(key)) || (key === 'NeedAppearances' && String(added.lookup(name(key))) === 'true'))) form.set(name(key), copier.copy(value));
  }
  const flags = (numberOf(form, 'SigFlags') ?? 0) | (numberOf(added, 'SigFlags') ?? 0);
  if (flags) form.set(name('SigFlags'), PDFNumber.of(flags));
  const resources = dictOf(added, 'DR');
  if (!resources) return;
  if (!dictOf(form, 'DR')) form.set(name('DR'), target.context.obj({}));
  const shared = dictOf(form, 'DR')!;
  for (const [category, value] of resources.entries()) {
    const own = shared.lookup(category);
    const extra = source.context.lookup(value);
    if (!own) shared.set(category, copier.copy(value));
    else if (own instanceof PDFDict && extra instanceof PDFDict) for (const [key, resource] of extra.entries()) if (!own.has(key)) own.set(key, copier.copy(resource));
  }
}

const parentKeys = ['StructParents', 'StructParent'] as const;

function moveTagKeys(context: PDFContext, offset: number | null, after: number, until?: number) {
  forEachDict(context, (dict) => {
    for (const key of parentKeys) {
      const value = numberOf(dict, key);
      if (value === undefined) continue;
      if (offset === null) dict.delete(name(key));
      else dict.set(name(key), PDFNumber.of(value + offset));
    }
  }, after, until);
}

function renameTagIds(context: PDFContext, after: number, prefix: string) {
  const renamed = (value: PDFString | PDFHexString) => PDFHexString.of([...`${prefix}${latin1(value.asBytes())}`].map((character) => character.charCodeAt(0).toString(16).padStart(2, '0')).join(''));
  forEachDict(context, (dict) => {
    const id = dict.lookup(name('ID'));
    if (isText(id) && dict.has(name('S')) && dict.has(name('P'))) dict.set(name('ID'), renamed(id));
    if (isNamed(dict.lookup(name('O')), 'Table') && dict.has(name('Headers'))) {
      dict.set(name('Headers'), context.obj(arrayOf(dict, 'Headers').map((entry) => { const header = context.lookup(entry); return isText(header) ? renamed(header) : entry; })));
    }
  }, after);
  return renamed;
}

const sharesMeaning = (first: PDFDict | undefined, second: PDFDict | undefined) => !first || !second || second.entries().every(([key, value]) => {
  const own = first.lookup(key);
  return !own || String(own) === String(second.context.lookup(value));
});

export function appendTags(source: PDFDocument, target: PDFDocument, copier: PDFObjectCopier, after: number) {
  const { context } = target;
  const sourceRef = source.catalog.get(name('StructTreeRoot'));
  const added = dictOf(source.catalog, 'StructTreeRoot');
  const existingRef = target.catalog.get(name('StructTreeRoot'));
  const tree = dictOf(target.catalog, 'StructTreeRoot');
  const isMergeable = sourceRef instanceof PDFRef && added && (!tree || (existingRef instanceof PDFRef && ['RoleMap', 'ClassMap'].every((key) => sharesMeaning(dictOf(tree, key), dictOf(added, key)))));
  if (!isMergeable) return moveTagKeys(context, null, after);
  const copiedRef = copier.copy(sourceRef);
  if (!tree) {
    moveTagKeys(context, null, 0, after);
    target.catalog.set(name('StructTreeRoot'), copiedRef);
    return;
  }
  const copied = context.lookup(copiedRef, PDFDict);
  const parents = treeEntries(tree.lookup(name('ParentTree')), 'Nums');
  let next = Math.max(numberOf(tree, 'ParentTreeNextKey') ?? 0, ...parents.map(({ key }) => key instanceof PDFNumber ? key.asNumber() + 1 : 0));
  forEachDict(context, (dict) => { for (const key of parentKeys) next = Math.max(next, (numberOf(dict, key) ?? -1) + 1); }, 0, after);
  moveTagKeys(context, next, after);
  const moved = treeEntries(copied.lookup(name('ParentTree')), 'Nums').map(({ key, value }) => ({ key: PDFNumber.of((key as PDFNumber).asNumber() + next), value }));
  tree.set(name('ParentTree'), context.register(context.obj({ Nums: [...parents, ...moved].flatMap(({ key, value }) => [key, value]) })));
  tree.set(name('ParentTreeNextKey'), PDFNumber.of(moved.reduce((highest, { key }) => Math.max(highest, key.asNumber() + 1), next)));
  const ids = treeEntries(copied.lookup(name('IDTree')), 'Names');
  if (ids.length || tree.has(name('IDTree'))) {
    const renamed = renameTagIds(context, after, `${after}-`);
    const entries = [...treeEntries(tree.lookup(name('IDTree')), 'Names'), ...ids.map(({ key, value }) => ({ key: isText(key) ? renamed(key) : key, value }))];
    const sorted = entries.map((entry) => ({ ...entry, text: keyText(entry.key) ?? '' })).sort((a, b) => a.text < b.text ? -1 : a.text > b.text ? 1 : 0);
    tree.set(name('IDTree'), context.register(context.obj({ Names: sorted.flatMap(({ key, value }) => [key, value]) })));
  }
  for (const key of ['RoleMap', 'ClassMap']) {
    const extra = dictOf(copied, key);
    if (extra) tree.set(name(key), context.obj({ ...Object.fromEntries([...extra.entries(), ...dictOf(tree, key)?.entries() ?? []].map(([entry, value]) => [entry.decodeText(), value])) }));
  }
  const namespaces = [...arrayOf(tree, 'Namespaces'), ...arrayOf(copied, 'Namespaces')];
  if (namespaces.length) tree.set(name('Namespaces'), context.obj(namespaces));
  const children = (root: PDFDict) => { const value = root.lookup(name('K')); return value instanceof PDFArray ? value.asArray() : [root.get(name('K'))].filter((entry) => entry !== undefined); };
  const appended = children(copied);
  for (const entry of appended) {
    const element = context.lookup(entry);
    if (element instanceof PDFDict && !(element instanceof PDFPageLeaf)) element.set(name('P'), existingRef as PDFRef);
  }
  tree.set(name('K'), context.obj([...children(tree), ...appended]));
  context.delete(copiedRef);
}
