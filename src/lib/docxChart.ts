import type { ShapeObject } from './docShapeBlocks';
import { CHART_LINK, linkedPart } from './docxObjects';
import { dateText, isDateFormat } from './docxChartDates';
import { objectColors } from './docxDiagram';
import type { ChartPicture } from './docxDrawing';
import { css, readColor } from './drawingStyle';
import { chartMarkup } from './slideChartSvg';
import type { ChartSeries, ChartType, SlideElement } from './slideTypes';
import { parseSpans, part, partsOf, type SpanNode } from './xmlSpans';

const CHART_NS = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
const MAX_POINTS = 2000;
const SLICE = /(?:(<(?:circle|path)\b[^>]*? fill=")(#\w{6})("[^>]*>))?(<rect x="240" y="(\d+)"[^>]*? fill=")#\w{6}/g;

export interface Cache {
  node: SpanNode;
  range?: SpanNode;
  formula: string;
  numeric: boolean;
  values: string[];
}

export interface ReadSeries {
  node: SpanNode;
  plot: SpanNode;
  title?: Cache;
  literal?: SpanNode;
  name: string;
  categories?: Cache;
  values?: Cache;
}

export interface ChartDraft {
  title: string;
  categories: string[];
  names: string[];
  values: string[][];
}

export interface ChartInfo {
  draft: ChartDraft;
  numericCategories: boolean;
  dates?: { from1904: boolean };
  fixedCategories: boolean;
  editable: boolean;
}

interface ReadChart {
  source: string;
  root: SpanNode;
  chart: SpanNode;
  title?: SpanNode;
  series: ReadSeries[];
  scatter: boolean;
  info: ChartInfo;
}

const PLOT = /(?:^|:)\w+Chart$/;
const local = (name: string) => name.slice(name.indexOf(':') + 1);

function cacheOf(node: SpanNode | undefined): Cache | undefined {
  const reference = node?.children.find((item) => /^(?:strRef|numRef|strLit|numLit)$/.test(local(item.name)));
  if (!reference) return undefined;
  const literal = /Lit$/.test(reference.name);
  const cache = literal ? reference : part(reference, 'strCache') ?? part(reference, 'numCache');
  if (!cache) return undefined;
  const count = Number(part(cache, 'ptCount')?.attrs.val);
  if (!Number.isInteger(count) || count < 0 || count > MAX_POINTS) return undefined;
  const values = Array.from({ length: count }, () => '');
  for (const point of partsOf(cache, 'pt')) if (Number(point.attrs.idx) < count) values[Number(point.attrs.idx)] = part(point, 'v')?.text ?? '';
  const range = literal ? undefined : part(reference, 'f');
  return { node: cache, range, formula: range?.text ?? '', numeric: /num/.test(reference.name), values };
}

const isDated = (cache: Cache | undefined) => Boolean(cache?.numeric && isDateFormat(part(cache.node, 'formatCode')?.text ?? partsOf(cache.node, 'pt')[0]?.attrs.formatCode ?? ''));

const runsText = (node: SpanNode | undefined): string => (node?.children ?? []).map((item) => (local(item.name) === 't' ? item.text : local(item.name) === 'p' ? `${runsText(item)}\n` : runsText(item))).join('');

const orderOf = (node: SpanNode) => Number(part(node, 'order')?.attrs.val) || 0;

function plotType(plot: SpanNode): ChartType {
  const kind = local(plot.name);
  if (/^(?:scatter|bubble)/.test(kind)) return 'scatter';
  if (/^(?:line|area|radar|stock|surface)/.test(kind)) return 'line';
  if (/^doughnut/.test(kind)) return 'doughnut';
  if (/^(?:pie|ofPie)/.test(kind)) return 'pie';
  return part(plot, 'barDir')?.attrs.val === 'bar' ? 'bar' : 'column';
}

const charts = new Map<string, ReadChart | null>();
const MAX_CHARTS = 60;

export function readChart(source: string): ReadChart | null {
  const known = charts.get(source);
  if (known !== undefined) return known;
  if (charts.size >= MAX_CHARTS) charts.clear();
  const read = chartFrom(source);
  charts.set(source, read);
  return read;
}

function chartFrom(source: string): ReadChart | null {
  const root = parseSpans(source);
  if (!root || root.attrs['xmlns:c'] !== CHART_NS) return null;
  const chart = part(root, 'chart');
  const plots = (part(chart, 'plotArea')?.children ?? []).filter((item) => PLOT.test(item.name));
  const series = plots.flatMap((plot) => partsOf(plot, 'ser').map((node): ReadSeries => {
    const text = part(node, 'tx');
    const title = cacheOf(text);
    const literal = part(text, 'v');
    return { node, plot, title, literal, name: title?.values.join(' ') ?? literal?.text ?? '', categories: cacheOf(part(node, 'cat') ?? part(node, 'xVal')), values: cacheOf(part(node, 'val') ?? part(node, 'yVal')) };
  })).sort((left, right) => orderOf(left.node) - orderOf(right.node));
  if (!chart || !series.length) return null;
  const title = part(chart, 'title');
  const scatter = plotType(series[0].plot) === 'scatter';
  const count = Math.max(...series.map((item) => item.values?.values.length ?? 0));
  const listed = series.find((item) => item.categories?.values.length)?.categories;
  const same = series.every((item) => !item.categories || JSON.stringify(item.categories.values) === JSON.stringify(listed?.values));
  const calendar = part(root, 'date1904');
  const dates = !scatter && isDated(listed) ? { from1904: Boolean(calendar) && !/^(?:0|false)$/.test(calendar?.attrs.val ?? '1') } : undefined;
  const shown = (value: string) => (dates ? dateText(value, dates.from1904) : value);
  const written = part(title, 'tx');
  const text = written ? cacheOf(written)?.values.join(' ') ?? runsText(written).trimEnd() : '';
  return {
    source, root, chart, title, series, scatter,
    info: {
      draft: {
        title: text,
        categories: Array.from({ length: count }, (_, index) => (listed ? shown(listed.values[index] ?? '') : String(index + 1))),
        names: series.map((item) => item.name),
        values: series.map((item) => Array.from({ length: count }, (_, index) => item.values?.values[index] ?? '')),
      },
      numericCategories: listed?.numeric ?? false,
      dates,
      fixedCategories: !listed || !same || listed.values.length !== count,
      editable: count > 0 && count * series.length <= MAX_POINTS && series.every((item) => item.values?.values.length === count) && (!scatter || same),
    },
  };
}

export const chartSource = (object: ShapeObject) => linkedPart(object, CHART_LINK)?.data ?? '';

export const chartInfo = (object: ShapeObject): ChartInfo | undefined => (object.kind === 'chart' ? readChart(chartSource(object))?.info : undefined);

export function chartPicture(object: ShapeObject): ChartPicture | undefined {
  const read = readChart(chartSource(object));
  if (!read) return undefined;
  const colors = objectColors(object);
  const accent = (index: number) => `#${colors.theme.colors[`accent${(index % 6) + 1}`] ?? '4472C4'}`;
  const paintOf = (node: SpanNode | undefined) => {
    const look = part(node, 'spPr');
    const color = readColor(part(look, 'solidFill'), colors) ?? readColor(part(look, 'ln', 'solidFill'), colors);
    return color && css(color);
  };
  const [first] = read.series;
  const kind = plotType(first.plot);
  const axes = (plot: SpanNode) => partsOf(plot, 'axId').map((item) => item.attrs.val).sort().join(' ');
  const numbers = (values: string[] | undefined) => (values ?? []).map((value) => (value.trim() ? Number(value) || 0 : 0));
  const { draft } = read.info;
  const chartSeries = read.series.map((item, index): ChartSeries => {
    const own = plotType(item.plot);
    const sizes = cacheOf(part(item.node, 'bubbleSize'));
    const style = part(item.plot, 'scatterStyle')?.attrs.val ?? '';
    return {
      name: item.name || `Chuỗi ${index + 1}`,
      values: numbers(item.values?.values),
      color: paintOf(part(item.node, 'marker')) ?? paintOf(item.node) ?? accent(index),
      ...(own === kind ? {} : { plotType: own }),
      ...(axes(item.plot) === axes(first.plot) ? {} : { secondaryAxis: true }),
      ...(own === 'scatter' ? { xValues: item.categories?.numeric ? numbers(item.categories.values) : numbers(item.values?.values).map((_, at) => at + 1), showLine: !sizes && /^(?:line|smooth)/.test(style) && !part(item.node, 'spPr', 'ln', 'noFill') } : {}),
      ...(sizes ? { bubbleSizes: numbers(sizes.values) } : {}),
    };
  });
  const grouping = part(first.plot, 'grouping')?.attrs.val;
  const automatic = read.title && !part(read.title, 'tx') ? (read.series.length === 1 ? first.name : '') : '';
  let markup = chartMarkup({
    chartType: kind,
    chartTitle: draft.title.replace(/\n/g, ' ') || automatic,
    chartGrouping: grouping === 'stacked' || grouping === 'percentStacked' ? grouping : undefined,
    chartLegend: Boolean(part(read.chart, 'legend')),
    chartCategories: draft.categories,
    chartSeries,
  } as SlideElement);
  if (kind === 'pie' || kind === 'doughnut') {
    const points = new Map(partsOf(first.node, 'dPt').map((item) => [Number(part(item, 'idx')?.attrs.val), paintOf(item)]));
    markup = markup.replace(SLICE, (_, shape: string | undefined, _fill: string, after: string | undefined, key: string, y: string) => {
      const index = (Number(y) - 40) / 16;
      const fill = points.get(index) ?? accent(index);
      return `${shape ? `${shape}${fill}${after}` : ''}${key}${fill}`;
    });
  }
  const look = part(read.root, 'spPr');
  const back = readColor(part(look, 'solidFill'), colors);
  return { svg: markup.replace(/^<svg\b[^>]*>/, '').replace(/<\/svg>$/, ''), background: part(look, 'noFill') ? 'none' : back ? css(back) : '#FFFFFF' };
}
