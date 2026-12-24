import type { ChartAxis, ChartSeries, SlideElement } from './slideTypes';

export const escapeHtml = (value: unknown) => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
export const cssValue = (value: unknown) => escapeHtml(String(value ?? '').replace(/[;{}<>\\]|url\s*\(/gi, ''));
export const finite = (value: unknown) => (Number.isFinite(Number(value)) ? Number(value) : 0);

const WIDTH = 400;
const HEIGHT = 240;
const PLOT = { left: 40, right: 390, top: 30, bottom: 190 };
const AXIS_TITLE = 14;
export const PIE_COLORS = ['#0284C7', '#16A34A', '#F59E0B', '#DC2626', '#7C3AED', '#0D9488', '#DB2777', '#64748B'];

const range = (values: number[], zero: boolean): [number, number] => {
  const known = values.filter(Number.isFinite);
  const low = Math.min(...known, ...(zero || !known.length ? [0] : []));
  const high = Math.max(...known, ...(zero || !known.length ? [0] : []));
  return high > low ? [low, high] : [low, low + 1];
};
const bounded = ([low, high]: [number, number], axis: ChartAxis | undefined, unit = 1): [number, number] => {
  const from = Number.isFinite(axis?.min) ? axis!.min! * unit : undefined;
  const to = Number.isFinite(axis?.max) ? axis!.max! * unit : undefined;
  const [start, end] = [from ?? low, to ?? high];
  if (end > start) return [start, end];
  return to === undefined ? [start, start + unit] : from === undefined ? [end - unit, end] : [low, high];
};
const MAX_TICKS = 100;
const axisTicks = ([low, high]: [number, number], step: number, parts: number[]) => {
  const count = step > 0 ? Math.floor((high - low) / step + 1e-9) : 0;
  if (count < 1 || count > MAX_TICKS) return parts.map((part) => low + (high - low) * part);
  return Array.from({ length: count + 1 }, (_, index) => Number((low + index * step).toPrecision(12)));
};
const label = (x: number, y: number, text: unknown, anchorAt = 'middle') => `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" text-anchor="${anchorAt}" font-size="10" fill="#475569">${escapeHtml(text)}</text>`;
const rounded = (value: number) => Number(value.toPrecision(4));

function pieMarkup(el: SlideElement, series: ChartSeries): string {
  const values = series.values.map((value) => Math.max(0, finite(value)));
  const total = values.reduce((sum, value) => sum + value, 0) || 1;
  const names = el.chartCategories ?? [];
  let start = -Math.PI / 2;
  const slices = values.map((value, index) => {
    const end = start + (value / total) * Math.PI * 2;
    const point = (angle: number) => `${(130 + 80 * Math.cos(angle)).toFixed(2)} ${(120 + 80 * Math.sin(angle)).toFixed(2)}`;
    const fill = PIE_COLORS[index % PIE_COLORS.length];
    const shape = value >= total ? `<circle cx="130" cy="120" r="80" fill="${fill}"/>` : value ? `<path d="M130 120 L${point(start)} A80 80 0 ${end - start > Math.PI ? 1 : 0} 1 ${point(end)} Z" fill="${fill}" stroke="#FFFFFF"/>` : '';
    start = end;
    return `${shape}<rect x="240" y="${40 + index * 16}" width="9" height="9" fill="${fill}"/>${label(254, 48 + index * 16, `${names[index] ?? ''}: ${series.values[index]}`, 'start')}`;
  });
  return slices.join('') + (el.chartType === 'doughnut' ? '<circle cx="130" cy="120" r="42" fill="#FFFFFF"/>' : '');
}

function plotMarkup(el: SlideElement, all: ChartSeries[]): string {
  const scatter = el.chartType === 'scatter';
  const horizontal = el.chartType === 'bar';
  const [acrossTitle, upTitle] = [el.chartXAxis?.title, el.chartYAxis?.title];
  const plot = { ...PLOT, left: PLOT.left + (upTitle ? AXIS_TITLE : 0), bottom: PLOT.bottom - (acrossTitle ? AXIS_TITLE : 0) };
  const valueAxis = horizontal ? el.chartXAxis : el.chartYAxis;
  const categories = el.chartCategories ?? [];
  const count = Math.max(1, categories.length, ...all.map((series) => series.values.length));
  const stacked = Boolean(el.chartGrouping) && !scatter;
  const bars = all.filter((series) => !scatter && (series.plotType ?? el.chartType) !== 'line');
  const percent = el.chartGrouping === 'percentStacked';
  const total = (index: number) => (percent ? bars.reduce((sum, series) => sum + Math.abs(finite(series.values[index])), 0) / 100 || 1 : 1);
  const sums = stacked ? Array.from({ length: count }, (_, index) => [1, -1].map((sign) => bars.reduce((sum, series) => sum + Math.max(0, sign * finite(series.values[index])), 0) * sign / total(index))).flat() : [];
  const valuesOf = (list: ChartSeries[]) => list.flatMap((series) => series.values.map(finite));
  const secondary = all.filter((series) => series.secondaryAxis);
  const unit = percent ? 100 : 1;
  const [low, high] = bounded(range([...sums, ...valuesOf(all.filter((series) => !series.secondaryAxis && !(stacked && bars.includes(series))))], true), valueAxis, unit);
  const [low2, high2] = range(valuesOf(secondary), true);
  const [left, right] = bounded(range(all.flatMap((series) => series.xValues ?? series.values.map((_, index) => index + 1)), false), scatter ? el.chartXAxis : undefined);
  const along = (value: number, from: number, to: number) => from + (to - from) * value;
  const at = (value: number, other?: boolean) => {
    const part = other ? (value - low2) / (high2 - low2) : (value - low) / (high - low);
    return horizontal ? along(part, plot.left, plot.right) : along(part, plot.bottom, plot.top);
  };
  const slot = (horizontal ? plot.bottom - plot.top : plot.right - plot.left) / count;
  const grid = axisTicks([low, high], (valueAxis?.majorUnit ?? 0) * unit, [0, 0.25, 0.5, 0.75, 1]).map((value) => {
    const position = at(value);
    const line = valueAxis?.gridLines !== false;
    return horizontal
      ? `${line ? `<line x1="${position}" x2="${position}" y1="${plot.top}" y2="${plot.bottom}" stroke="#E2E8F0"/>` : ''}${label(position, plot.bottom + 12, rounded(value))}`
      : `${line ? `<line x1="${plot.left}" x2="${plot.right}" y1="${position}" y2="${position}" stroke="#E2E8F0"/>` : ''}${label(plot.left - 4, position + 3, rounded(value), 'end')}`;
  });
  const names = scatter
    ? axisTicks([left, right], el.chartXAxis?.majorUnit ?? 0, [0, 0.5, 1]).map((value) => label(along((value - left) / (right - left), plot.left, plot.right), plot.bottom + 12, rounded(value)))
    : categories.map((name, index) => (horizontal ? label(plot.left - 4, plot.top + slot * (index + 0.5) + 3, name, 'end') : label(plot.left + slot * (index + 0.5), plot.bottom + 12, name)));
  const ends = Array.from({ length: count }, () => [0, 0]);
  const largest = Math.max(1, ...all.flatMap((series) => series.bubbleSizes ?? []));
  const marks = all.map((series) => {
    const color = cssValue(series.color || '#0284C7');
    if (bars.includes(series)) {
      const size = (slot * 0.7) / (stacked ? 1 : bars.length);
      const offset = stacked ? 0 : bars.indexOf(series) * size;
      return series.values.map((raw, index) => {
        const value = finite(raw) / (stacked ? total(index) : 1);
        const side = value < 0 ? 1 : 0;
        const base = stacked ? ends[index][side] : 0;
        ends[index][side] += value;
        const [a, b] = [at(base, series.secondaryAxis), at(base + value, series.secondaryAxis)];
        const start = (horizontal ? plot.top : plot.left) + slot * (index + 0.15) + offset;
        const [x, y, w, h] = horizontal ? [Math.min(a, b), start, Math.abs(b - a), size] : [start, Math.min(a, b), size, Math.abs(b - a)];
        return `<rect x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${w.toFixed(2)}" height="${h.toFixed(2)}" fill="${color}"><title>${escapeHtml(`${series.name} ${categories[index] ?? ''}: ${raw}`)}</title></rect>`;
      }).join('');
    }
    const points = series.values.map((value, index) => {
      const x = scatter ? along(((series.xValues?.[index] ?? index + 1) - left) / (right - left), plot.left, plot.right) : plot.left + slot * (index + 0.5);
      return [x, at(finite(value), series.secondaryAxis)] as const;
    });
    const line = !scatter || series.showLine ? `<polyline points="${points.map((point) => point.map((value) => value.toFixed(2)).join(',')).join(' ')}" fill="none" stroke="${color}" stroke-width="2"/>` : '';
    return line + points.map(([x, y], index) => {
      const size = series.bubbleSizes ? 3 + 15 * Math.sqrt(Math.max(0, finite(series.bubbleSizes[index])) / largest) : 3;
      return `<circle cx="${x.toFixed(2)}" cy="${y.toFixed(2)}" r="${size.toFixed(2)}" fill="${color}"${series.bubbleSizes ? ' fill-opacity="0.6"' : ''}><title>${escapeHtml(`${series.name}: ${series.values[index]}`)}</title></circle>`;
    }).join('');
  });
  const legend = el.chartLegend === false ? '' : all.map((series, index) => `<rect x="${40 + (index % 4) * 88}" y="${212 + Math.floor(index / 4) * 12}" width="9" height="9" fill="${cssValue(series.color || '#0284C7')}"/>${label(52 + (index % 4) * 88, 220 + Math.floor(index / 4) * 12, series.name, 'start')}`).join('');
  const limited = [valueAxis, scatter ? el.chartXAxis : undefined].some((axis) => axis?.min !== undefined || axis?.max !== undefined);
  const area = `x="${plot.left}" y="${plot.top}" width="${plot.right - plot.left}" height="${plot.bottom - plot.top}"`;
  const drawn = limited ? `<svg ${area} viewBox="${plot.left} ${plot.top} ${plot.right - plot.left} ${plot.bottom - plot.top}" overflow="hidden">${marks.join('')}</svg>` : marks.join('');
  const middle = (plot.top + plot.bottom) / 2;
  const titles = [
    acrossTitle ? label((plot.left + plot.right) / 2, plot.bottom + 26, acrossTitle) : '',
    upTitle ? `<g transform="rotate(-90 12 ${middle})">${label(12, middle, upTitle)}</g>` : '',
  ];
  return [...grid, drawn, ...names, ...titles, legend].join('');
}

export function chartMarkup(el: SlideElement): string {
  const series = el.chartSeries ?? [];
  const round = el.chartType === 'pie' || el.chartType === 'doughnut';
  const title = el.chartTitle ? `<text x="200" y="16" text-anchor="middle" font-size="13" font-weight="700" fill="#1E293B">${escapeHtml(el.chartTitle)}</text>` : '';
  const body = !series.length ? '' : round ? pieMarkup(el, series[0]) : plotMarkup(el, series);
  return `<svg viewBox="0 0 ${WIDTH} ${HEIGHT}" style="width:100%;height:100%" role="img" aria-label="${escapeHtml(el.altText || el.chartTitle || '')}">${title}${body}</svg>`;
}

export function chartNeedsMarkup(el: Pick<SlideElement, 'chartType' | 'chartSeries'>): boolean {
  if (el.chartType !== 'column' && el.chartType !== 'scatter') return true;
  return Boolean(el.chartSeries?.some((series) => series.secondaryAxis || series.bubbleSizes || (series.plotType && series.plotType !== el.chartType)));
}
