import type { ObjectPart, ShapeObject } from './docShapeBlocks';
import { chartSource, readChart, type Cache, type ChartDraft, type ChartInfo, type ReadSeries } from './docxChart';
import { countsByFormula, planCells, saveBook, type CellEdit, type ChartBook } from './docxChartBook';
import { dateSerial } from './docxChartDates';
import { CHART_LINK, linkedPart, relatedPart, withPart } from './docxObjects';
import { applyPatches, escapeXml, part, partsOf, withAttribute, type Patch, type SpanNode } from './xmlSpans';

const DRAWING_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main';

const prefixOf = (node: SpanNode) => node.name.slice(0, node.name.lastIndexOf(':') + 1);

function cachePatch(source: string, { node, values }: Cache, next: string[]): Patch[] {
  if (next.length !== values.length || next.every((value, index) => value === values[index])) return [];
  const points = partsOf(node, 'pt');
  const prefix = prefixOf(node);
  const known = new Map(points.map((point) => [Number(point.attrs.idx), point]));
  const written = next.map((value, index) => {
    const point = known.get(index);
    if (value === values[index]) return point ? source.slice(point.start, point.end) : '';
    if (!value) return '';
    const head = point ? source.slice(point.start, point.inner).replace(/\s*\/>$/, '>') : `<${prefix}pt idx="${index}">`;
    return `${head}<${prefix}v>${escapeXml(value)}</${prefix}v></${prefix}pt>`;
  }).join('');
  const count = part(node, 'ptCount')!;
  return [{ start: points[0]?.start ?? count.end, end: points[points.length - 1]?.end ?? count.end, text: written }];
}

function titlePatches(source: string, root: SpanNode, chart: SpanNode, title: SpanNode | undefined, next: string): Patch[] {
  const prefix = prefixOf(chart);
  const deleted = part(chart, 'autoTitleDeleted');
  const flag = (value: string): Patch[] => (deleted ? [{ start: deleted.start, end: deleted.inner, text: withAttribute(source.slice(deleted.start, deleted.inner), 'val', value) }] : []);
  if (!next) {
    const at = title?.end ?? chart.inner;
    return [...(title ? [{ start: title.start, end: title.end, text: deleted ? '' : `<${prefix}autoTitleDeleted val="1"/>` }] : deleted ? [] : [{ start: at, end: at, text: `<${prefix}autoTitleDeleted val="1"/>` }]), ...flag('1')];
  }
  const written = part(title, 'tx');
  const rich = part(written, 'rich');
  const lines = next.split('\n').map((line) => line.trim()).filter(Boolean);
  const [first] = partsOf(rich, 'p');
  const look = first && part(first, 'r', 'rPr');
  const settings = first && part(first, 'pPr');
  const scope = root.attrs['xmlns:a'] === DRAWING_NS ? '' : ` xmlns:a="${DRAWING_NS}"`;
  const slice = (node: SpanNode | undefined) => (node && (prefixOf(node) === 'a:' || root.attrs[`xmlns:${prefixOf(node).slice(0, -1)}`]) ? source.slice(node.start, node.end) : '');
  const paragraphs = lines.map((line) => `<a:p${scope}>${slice(settings)}<a:r>${slice(look)}<a:t>${escapeXml(line)}</a:t></a:r></a:p>`).join('');
  if (rich && first) {
    const all = partsOf(rich, 'p');
    return [{ start: first.start, end: all[all.length - 1].end, text: paragraphs }, ...flag('0')];
  }
  const body = `<${prefix}tx><${prefix}rich><a:bodyPr${scope}/><a:lstStyle${scope}/>${paragraphs}</${prefix}rich></${prefix}tx>`;
  if (written) return [{ start: written.start, end: written.end, text: body }, ...flag('0')];
  if (title && title.close < title.end && title.inner <= title.close && title.children.length) return [{ start: title.inner, end: title.inner, text: body }, ...flag('0')];
  const fresh = `<${prefix}title>${body}<${prefix}overlay val="0"/></${prefix}title>`;
  return [{ start: title?.start ?? chart.inner, end: title?.end ?? chart.inner, text: deleted ? fresh : `${fresh}<${prefix}autoTitleDeleted val="0"/>` }, ...flag('0')];
}

const sameList = (left: string[], right: string[]) => left.length === right.length && left.every((value, index) => value === right[index]);

const rawCategories = ({ draft, dates }: ChartInfo, own: string[], next: string[]): string[] =>
  next.map((value, index) => (value === draft.categories[index] ? own[index] : (dates && dateSerial(value, dates.from1904)) ?? value));

type ReadChart = NonNullable<ReturnType<typeof readChart>>;

function editsOf(read: ReadChart, next: ChartDraft): CellEdit[] {
  const { info } = read;
  const categoriesChanged = !sameList(next.categories, info.draft.categories);
  return read.series.flatMap((item, index) => [
    ...(item.title ? [{ cache: item.title, next: item.title.values.length === 1 ? [next.names[index]] : item.title.values }] : []),
    ...(item.values ? [{ cache: item.values, next: next.values[index] }] : []),
    ...(item.categories ? [{ cache: item.categories, next: categoriesChanged ? rawCategories(info, item.categories.values, next.categories) : item.categories.values }] : []),
  ]);
}

export function chartWorkbook(object: ShapeObject): { linked: boolean; part?: ObjectPart } {
  const chart = linkedPart(object, CHART_LINK);
  const link = part(readChart(chart?.data ?? '')?.root, 'externalData');
  if (!chart || !link) return { linked: false };
  const id = Object.entries(link.attrs).find(([name]) => name.endsWith(':id'))?.[1];
  const target = chart.rels?.find((item) => item.id === id && !item.external)?.target;
  const found = target ? relatedPart(object, chart, target) : undefined;
  return { linked: true, part: found?.binary && /\.xls[xm]$/i.test(found.path) ? found : undefined };
}

export function chartCountsByFormula(object: ShapeObject, book: ChartBook | null | undefined): boolean {
  const read = readChart(chartSource(object));
  return !!read && countsByFormula(editsOf(read, read.info.draft), book);
}

export function chartProblem(object: ShapeObject, next: ChartDraft, book: ChartBook | null | undefined, freeze = false): string | null {
  const read = readChart(chartSource(object));
  if (!read) return 'Không đọc được dữ liệu của biểu đồ này.';
  const { info } = read;
  const { draft } = info;
  if (next.categories.length !== draft.categories.length || next.names.length !== draft.names.length || next.values.some((item) => item.length !== draft.categories.length)) return 'Hãy giữ nguyên số dòng và số cột của bảng dữ liệu.';
  if (next.values.some((list, at) => list.some((value, index) => value !== draft.values[at][index] && value !== '' && !Number.isFinite(Number(value))))) return 'Các ô số liệu phải là số.';
  if (!sameList(next.categories, draft.categories)) {
    if (info.fixedCategories) return 'Tên nhóm của biểu đồ này không sửa được ở đây.';
    const { dates } = info;
    const added = next.categories.filter((value, index) => value !== draft.categories[index]);
    if (dates && added.some((value) => dateSerial(value, dates.from1904) === undefined)) return 'Tên nhóm của biểu đồ này phải là ngày, ví dụ 31/12/2026.';
    if (!dates && info.numericCategories && added.some((value) => value !== '' && !Number.isFinite(Number(value)))) return 'Tên nhóm của biểu đồ này phải là số.';
  }
  const plan = planCells(read.root, editsOf(read, next), book, freeze);
  return typeof plan === 'string' ? plan : null;
}

function namePatches(source: string, item: ReadSeries, index: number, name: string): Patch[] {
  if (name === item.name) return [];
  if (item.title?.values.length === 1) return cachePatch(source, item.title, [name]);
  if (item.literal) return [{ start: item.literal.start, end: item.literal.end, text: `<${item.literal.name}>${escapeXml(name)}</${item.literal.name}>` }];
  const prefix = prefixOf(item.node);
  const known = part(item.node, 'tx');
  const at = part(item.node, 'order')?.end ?? part(item.node, 'idx')?.end;
  if (at === undefined || index < 0) return [];
  return [{ start: known?.start ?? at, end: known?.end ?? at, text: `<${prefix}tx><${prefix}v>${escapeXml(name)}</${prefix}v></${prefix}tx>` }];
}

export async function writeChart(object: ShapeObject, next: ChartDraft, book: ChartBook | null | undefined, freeze = false): Promise<ShapeObject> {
  const chart = linkedPart(object, CHART_LINK);
  const read = readChart(chartSource(object));
  if (!chart || !read || chartProblem(object, next, book, freeze)) return object;
  const { draft } = read.info;
  const edits = editsOf(read, next);
  const plan = planCells(read.root, edits, book, freeze);
  if (typeof plan === 'string') return object;
  const patches: Patch[] = next.title === draft.title ? [] : titlePatches(read.source, read.root, read.chart, read.title, next.title);
  read.series.forEach((item, index) => patches.push(...namePatches(read.source, item, index, next.names[index])));
  for (const { cache, next: values } of edits) if (!read.series.some((item) => item.title === cache)) patches.push(...cachePatch(read.source, cache, values));
  if (!patches.length) return object;
  const changed = withPart(object, chart.path, applyPatches(read.source, patches));
  const workbook = chartWorkbook(object).part;
  return book && workbook && plan.size ? withPart(changed, workbook.path, await saveBook(book, plan)) : changed;
}

const separatorOf = (cells: string[]) => (cells.some((cell) => cell.includes(';')) ? '\t' : ';');
const flat = (value: string) => value.replace(/[\t\r\n]+/g, ' ');

export function chartTable(draft: ChartDraft): string {
  const rows = [['', ...draft.names], ...draft.categories.map((name, index) => [name, ...draft.values.map((list) => list[index])])].map((row) => row.map(flat));
  const separator = separatorOf(rows.flat());
  return rows.map((row) => row.join(separator === ';' ? '; ' : separator)).join('\n');
}

export function draftFromTable(draft: ChartDraft, title: string, raw: string, number: (cell: string) => number): ChartDraft {
  const separator = chartTable(draft).includes('\t') ? '\t' : raw.includes(';') || !raw.includes('\t') ? ';' : '\t';
  const rows = raw.split(/\r?\n/).filter((line) => line.trim() || line.includes(separator)).map((line) => line.split(separator).map((cell) => cell.trim()));
  const [header = [], ...body] = rows;
  const keep = (cell: string | undefined, before: string | undefined) => (before !== undefined && (cell ?? '') === flat(before).trim() ? before : cell ?? '');
  const width = Math.max(header.length, ...body.map((row) => row.length), 1) - 1;
  const amount = (cell: string | undefined, before: string | undefined) => {
    const kept = keep(cell, before);
    if (kept === before || !kept) return kept;
    const value = number(kept);
    return Number.isFinite(value) ? String(value) : kept;
  };
  return {
    title: keep(title.trim(), draft.title),
    names: Array.from({ length: width }, (_, index) => keep(header[index + 1], draft.names[index])),
    categories: body.map((row, index) => keep(row[0], draft.categories[index])),
    values: Array.from({ length: width }, (_, at) => body.map((row, index) => amount(row[at + 1], draft.values[at]?.[index]))),
  };
}
