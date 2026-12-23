import JSZip from 'jszip';

type Point = [number, number];

const LENGTH_UNITS: Record<string, number> = { cm: 1000, mm: 100, in: 2540, pt: 2540 / 72, pc: 2540 / 6 };
const FUNCTIONS: Record<string, (...args: number[]) => number> = {
  abs: Math.abs, sqrt: Math.sqrt, sin: Math.sin, cos: Math.cos, tan: Math.tan, atan: Math.atan, atan2: Math.atan2, min: Math.min, max: Math.max,
  if: (condition, whenPositive, otherwise) => (condition > 0 ? whenPositive : otherwise),
};

function evaluate(formula: string, lookup: (name: string) => number): number {
  const tokens = formula.match(/\d+(?:\.\d+)?(?:e[+-]?\d+)?|[?$]?[a-z_][\w]*|\$\d+|[-+*/(),]/gi) ?? [];
  if (tokens.join('') !== formula.replace(/\s+/g, '')) throw new Error('Unsupported formula');
  let index = 0;
  const expect = (token: string) => { if (tokens[index++] !== token) throw new Error('Unsupported formula'); };
  const primary = (): number => {
    const token = tokens[index++];
    if (token === undefined) throw new Error('Unsupported formula');
    if (token === '-') return -primary();
    if (token === '+') return primary();
    if (token === '(') { const value = sum(); expect(')'); return value; }
    if (/^\d/.test(token)) return Number(token);
    if (tokens[index] !== '(') return lookup(token);
    const run = FUNCTIONS[token];
    if (!run) throw new Error('Unsupported formula');
    index += 1;
    const args = [sum()];
    while (tokens[index] === ',') { index += 1; args.push(sum()); }
    expect(')');
    return run(...args);
  };
  const product = (): number => {
    let value = primary();
    while (tokens[index] === '*' || tokens[index] === '/') value = tokens[index++] === '*' ? value * primary() : value / primary();
    return value;
  };
  const sum = (): number => {
    let value = product();
    while (tokens[index] === '+' || tokens[index] === '-') value = tokens[index++] === '+' ? value + product() : value - product();
    return value;
  };
  const result = sum();
  if (index !== tokens.length || !Number.isFinite(result)) throw new Error('Unsupported formula');
  return result;
}

function arcCurves([x, y]: Point, radiusX: number, radiusY: number, startDegrees: number, sweepDegrees: number): Point[] {
  const sweepTotal = Math.max(-360, Math.min(360, sweepDegrees));
  const parametric = (degrees: number) => {
    const turns = Math.round(degrees / 360) * 360;
    const angle = (degrees - turns) * Math.PI / 180;
    return Math.atan2(radiusX * Math.sin(angle), radiusY * Math.cos(angle)) + turns * Math.PI / 180;
  };
  const start = parametric(startDegrees);
  let sweep = Math.abs(sweepTotal) === 360 ? sweepTotal * Math.PI / 180 : parametric(startDegrees + sweepTotal) - start;
  if (sweepTotal > 0 && sweep < 0) sweep += 2 * Math.PI;
  if (sweepTotal < 0 && sweep > 0) sweep -= 2 * Math.PI;
  const count = Math.max(1, Math.ceil(Math.abs(sweep) / (Math.PI / 2) - 1e-6));
  const step = sweep / count;
  const reach = 4 / 3 * Math.tan(step / 4);
  const centerX = x - radiusX * Math.cos(start);
  const centerY = y - radiusY * Math.sin(start);
  const at = (cos: number, sin: number): Point => [centerX + radiusX * cos, centerY + radiusY * sin];
  return Array.from({ length: count }, (_, segment) => {
    const from = start + segment * step;
    const to = from + step;
    return [
      at(Math.cos(from) - reach * Math.sin(from), Math.sin(from) + reach * Math.cos(from)),
      at(Math.cos(to) + reach * Math.sin(to), Math.sin(to) - reach * Math.cos(to)),
      at(Math.cos(to), Math.sin(to)),
    ];
  }).flat();
}

function flattenPath(path: string, resolve: (token: string) => number, scaleOf: (subpath: number) => Point): string {
  const output: string[] = [];
  let current: Point = [0, 0];
  let subpathStart: Point = [0, 0];
  let subpath = 0;
  const write = (command: string, points: Point[]) => {
    output.push(command, ...points.flat().map((value) => String(Math.round(value))));
    current = points[points.length - 1];
  };
  for (const [, command, rest] of path.matchAll(/([A-Za-z])([^A-Za-z?$]*(?:[?$]\w+[^A-Za-z?$]*)*)/g)) {
    const values = (rest.match(/[?$]\w+|-?\d+(?:\.\d+)?/g) ?? []).map(resolve);
    const scale = scaleOf(subpath);
    values.forEach((value, index) => { if (command !== 'G' || index % 4 < 2) values[index] = value * scale[index % 2]; });
    const take = (size: number) => {
      if (!values.length || values.length % size) throw new Error('Unsupported path');
      return Array.from({ length: values.length / size }, (_, index) => values.slice(index * size, index * size + size));
    };
    if (command === 'M' || command === 'L') {
      const points = take(2) as Point[];
      if (command === 'M') subpathStart = points[0];
      write(command, points);
    } else if (command === 'C') {
      take(6).forEach(([a, b, c, d, e, f]) => write('C', [[a, b], [c, d], [e, f]]));
    } else if (command === 'Q') {
      take(4).forEach(([cx, cy, x, y]) => write('C', [
        [current[0] + 2 / 3 * (cx - current[0]), current[1] + 2 / 3 * (cy - current[1])],
        [x + 2 / 3 * (cx - x), y + 2 / 3 * (cy - y)], [x, y],
      ]));
    } else if (command === 'G') {
      take(4).forEach(([radiusX, radiusY, start, sweep]) => {
        const points = arcCurves(current, radiusX, radiusY, start, sweep);
        for (let index = 0; index < points.length; index += 3) write('C', points.slice(index, index + 3));
      });
    } else if (command === 'Z') {
      output.push('Z');
      current = subpathStart;
    } else if ('NFS'.includes(command)) {
      output.push(command);
      if (command === 'N') subpath += 1;
    } else if (!'HIJK'.includes(command)) throw new Error('Unsupported path');
  }
  if (!output.length) throw new Error('Unsupported path');
  return output.join(' ');
}

const attribute = (tag: string, name: string) => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];

function lengthOf(value: string | undefined): number {
  const match = /^(\d+(?:\.\d+)?)(cm|mm|in|pt|pc)$/.exec(value ?? '');
  return match ? Number(match[1]) * LENGTH_UNITS[match[2]] : 0;
}

function repairGeometry(geometry: string, width: number, height: number): string {
  const opening = /^<draw:enhanced-geometry\b[^>]*>/.exec(geometry)?.[0] ?? '';
  const path = attribute(opening, 'drawooo:enhanced-path') ?? attribute(opening, 'draw:enhanced-path');
  if (attribute(opening, 'svg:viewBox') !== '0 0 0 0' && !attribute(opening, 'drawooo:sub-view-size') || !path) return geometry;
  const modifiers = (attribute(opening, 'draw:modifiers') ?? '').trim().split(/\s+/).map(Number);
  const formulas = new Map([...geometry.matchAll(/<draw:equation\b[^>]*>/g)].map(([tag]) => [`?${attribute(tag, 'draw:name')}`, attribute(tag, 'draw:formula') ?? '']));
  const known = new Map<string, number>([['logwidth', width], ['logheight', height], ['width', width], ['height', height], ['left', 0], ['top', 0], ['right', width], ['bottom', height], ['pi', Math.PI]]);
  const pending = new Set<string>();
  const lookup = (name: string): number => {
    const cached = known.get(name);
    if (cached !== undefined) return cached;
    const value = name.startsWith('$') ? modifiers[Number(name.slice(1))] : undefined;
    if (value !== undefined && Number.isFinite(value)) return value;
    const formula = formulas.get(name);
    if (formula === undefined || pending.has(name)) throw new Error('Unsupported formula');
    pending.add(name);
    const result = evaluate(formula, lookup);
    pending.delete(name);
    known.set(name, result);
    return result;
  };
  const resolve = (token: string) => (/^[?$]/.test(token) ? lookup(token) : Number(token));
  const subviews = (attribute(opening, 'drawooo:sub-view-size') ?? '').trim().split(/\s+/).map(Number);
  const scaleOf = (subpath: number): Point => {
    const [viewWidth, viewHeight] = subviews.slice(subpath * 2, subpath * 2 + 2);
    return [viewWidth ? width / viewWidth : 1, viewHeight ? height / viewHeight : 1];
  };
  const plain = (value: string) => value.replace(/(?<![?$\w])(?:logwidth|logheight|width|height|left|top|right|bottom)\b/g, (name) => ` ${lookup(name)} `);
  const list = (value: string) => plain(value).trim().split(/\s+/).map((token) => String(Math.round(resolve(token)))).join(' ');
  let tag = opening.replace(/\sdrawooo:(?:enhanced-path|sub-view-size)="[^"]*"/g, '')
    .replace(/(\sdraw:enhanced-path=")[^"]*"/, (_, start: string) => `${start}${flattenPath(plain(path), resolve, scaleOf)}"`)
    .replace(/(\ssvg:viewBox=")[^"]*"/, (_, start: string) => `${start}0 0 ${Math.round(width)} ${Math.round(height)}"`)
    .replace(/(\sdraw:(?:text-areas|glue-points)=")([^"]*)"/g, (_, start: string, value: string) => `${start}${list(value)}"`);
  if (!tag.endsWith('/>')) tag = `${tag.slice(0, -1)}/>`;
  return tag;
}

function repairCellStyle(style: string): string {
  if (style.includes('<style:table-cell-properties')) return style;
  const graphic = /<loext:graphic-properties\b[^>]*>/.exec(style)?.[0];
  if (!graphic) return style;
  const paragraph = /<style:paragraph-properties\b[^>]*>/.exec(style)?.[0] ?? '';
  const fill = attribute(graphic, 'draw:fill') === 'solid' ? attribute(graphic, 'draw:fill-color') : undefined;
  const align = attribute(graphic, 'draw:textarea-vertical-align');
  const properties = [
    fill && `fo:background-color="${fill}"`,
    align && ['top', 'middle', 'bottom'].includes(align) && `style:vertical-align="${align}"`,
    ...['top', 'bottom', 'left', 'right'].flatMap((side) => {
      const padding = attribute(graphic, `fo:padding-${side}`);
      const border = attribute(paragraph, `fo:border-${side}`) ?? attribute(paragraph, 'fo:border');
      return [padding && `fo:padding-${side}="${padding}"`, border && `fo:border-${side}="${border}"`];
    }),
  ].filter(Boolean);
  return properties.length ? style.replace(/^<style:style\b[^>]*>/, (opening) => `${opening}<style:table-cell-properties ${properties.join(' ')}/>`) : style;
}

function repairTables(xml: string): string {
  return xml
    .replace(/<style:style\b(?=[^>]*\sstyle:family="table-cell")[^>]*[^/]>[\s\S]*?<\/style:style>/g, repairCellStyle)
    .replace(/<table:table-row\b[^>]*\stable:default-cell-style-name="([^"]+)"[^>]*(?<!\/)>[\s\S]*?<\/table:table-row>/g, (row, name: string) => row
      .replace(/<table:table-cell\b(?![^>]*\stable:style-name=)/g, `<table:table-cell table:style-name="${name}"`));
}

export function repairOdfXml(xml: string, presentation: boolean): string {
  const shapes = repairOdfShapes(xml);
  return presentation ? repairTables(shapes) : shapes;
}

export function repairOdfShapes(xml: string): string {
  return xml.replace(/<draw:custom-shape\b[^>]*>[\s\S]*?<\/draw:custom-shape>/g, (shape) => {
    const opening = /^<draw:custom-shape\b[^>]*>/.exec(shape)?.[0] ?? '';
    const width = lengthOf(attribute(opening, 'svg:width'));
    const height = lengthOf(attribute(opening, 'svg:height'));
    if (!width || !height) return shape;
    return shape.replace(/<draw:enhanced-geometry\b[^>]*(?:\/>|>[\s\S]*?<\/draw:enhanced-geometry>)/, (geometry) => {
      try {
        return repairGeometry(geometry, width, height);
      } catch {
        return geometry;
      }
    });
  });
}

const THEME_COLOR = /<loext:[\w-]*complex-color\b[^>]*?(?:\/>|>[\s\S]*?<\/loext:[\w-]*complex-color>)/g;

export const withoutThemeColors = (xml: string): string => xml.replace(THEME_COLOR, '');

export async function keepWrittenOdfColors(bytes: Uint8Array, format: string): Promise<Uint8Array> {
  if (format.startsWith('f')) return new TextEncoder().encode(withoutThemeColors(new TextDecoder().decode(bytes)));
  const zip = await JSZip.loadAsync(bytes);
  let changed = false;
  for (const name of ['content.xml', 'styles.xml']) {
    const xml = await zip.file(name)?.async('string');
    const plain = xml && withoutThemeColors(xml);
    if (!plain || plain === xml) continue;
    zip.file(name, plain);
    changed = true;
  }
  return changed ? zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }) : bytes;
}

export async function repairEngineOdf(bytes: Uint8Array<ArrayBuffer>, format: string): Promise<Uint8Array<ArrayBuffer>> {
  const presentation = format.endsWith('odp');
  if (format.startsWith('f')) return new TextEncoder().encode(repairOdfXml(new TextDecoder().decode(bytes), presentation));
  const source = await JSZip.loadAsync(bytes);
  const result = new JSZip();
  let changed = false;
  const mimetype = await source.file('mimetype')?.async('string');
  if (mimetype) result.file('mimetype', mimetype, { compression: 'STORE' });
  for (const entry of Object.values(source.files)) {
    if (entry.dir || entry.name === 'mimetype') continue;
    if (entry.name !== 'content.xml' && entry.name !== 'styles.xml') {
      result.file(entry.name, await entry.async('uint8array'), { createFolders: false });
      continue;
    }
    const xml = await entry.async('string');
    const repaired = repairOdfXml(xml, presentation);
    changed ||= repaired !== xml;
    result.file(entry.name, repaired, { createFolders: false });
  }
  return changed ? result.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }) as Promise<Uint8Array<ArrayBuffer>> : bytes;
}
